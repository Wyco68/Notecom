package worker

// Slide pictures added to a saved lesson: /lect's Picture mode, a port of
// lib/jobs/kinds/pictures.ts. The pictures are pulled out of the uploaded
// deck here, shown to the model as images, and placed by the model's JSON
// placements — the lesson's wording is never rewritten. The ones it places
// are stored with the upload tokens the app signed as the reader when it
// filed the job, each for the content-named path the picture is stored at.

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"notecom/generator/internal/ai"
	"notecom/generator/internal/contract"
	"notecom/generator/internal/media"
	"notecom/generator/internal/place"
	"notecom/generator/internal/search"
	"notecom/generator/internal/sheet"
	"notecom/generator/internal/source"
	"notecom/generator/internal/store"
)

// Pictures shown to the model per run: enough for a long deck's diagrams,
// bounded so a picture-heavy deck can't run up the bill.
const maxOffered = 24

var shownRE = regexp.MustCompile(`/api/media/[0-9a-f-]{36}/([0-9a-f]{64})\.`)

// fileBlock is a labelled file attached to a message, in place of a path the
// CLI would read (lib/jobs/converse.ts).
func fileBlock(name, content string) ai.Part {
	return ai.Text("FILE " + name + "\n" + content + "\nEND FILE " + name)
}

// offered is the pictures the run may place: the deck's, less those the
// lesson already shows, and only those the app signed an upload for.
func (r *run) offered(lessonHTML string) ([]media.Image, error) {
	data, err := r.readUpload()
	if err != nil {
		return nil, err
	}
	shown := map[string]bool{}
	for _, m := range shownRE.FindAllStringSubmatch(lessonHTML, -1) {
		shown[m[1]] = true
	}
	signed := map[string]bool{}
	for _, m := range r.params.Media {
		signed[m.File] = true
	}
	var candidates []media.Image
	for _, img := range media.Extract(r.params.Uploads[0].Name, data) {
		sum := sha256.Sum256(img.Data)
		if shown[hex.EncodeToString(sum[:])] {
			continue
		}
		candidates = append(candidates, img)
		if len(candidates) >= maxOffered {
			break
		}
	}
	var out []media.Image
	for _, img := range candidates {
		if signed[img.File()] {
			out = append(out, img)
		}
	}
	return out, nil
}

func (r *run) picturesStep() error {
	docKey := *r.params.DocKey
	// Saved in the same transaction that recorded the result.
	if r.result != nil {
		r.done(r.result, fmt.Sprintf(`Placed the pictures in "%s".`, r.result.Title))
		return nil
	}

	ctx, cancel := context.WithTimeout(r.call, 30*time.Second)
	lesson, err := r.w.Store.Doc(ctx, r.job, "lesson", docKey)
	cancel()
	if err != nil {
		return err
	}
	if lesson == nil {
		return &failure{msg: "the lesson is no longer in the folder"}
	}
	images, err := r.offered(lesson.HTML)
	if err != nil {
		return err
	}
	names := make([]string, len(images))
	for i, img := range images {
		names[i] = img.Name
	}

	r.mu.Lock()
	if !r.state.Started {
		r.state.Started = true
		switch {
		case len(images) > 0:
			r.log = append(r.log, fmt.Sprintf("Found %d slide picture(s) the lesson can use.", len(images)))
		case strings.HasSuffix(strings.ToLower(r.params.Uploads[0].Name), ".pdf"):
			r.log = append(r.log, "Found no pictures to add. If the PDF has some, upload the deck as .pptx instead — not every server can read pictures out of a PDF.")
		default:
			r.log = append(r.log, "The slides have no pictures to add.")
		}
	}
	r.mu.Unlock()
	if len(images) == 0 {
		r.done(&store.Result{ID: docKey, Title: lesson.Title}, "Nothing to add — the lesson stays as it was.")
		return nil
	}

	system, err := r.w.Prompts.System("pictures")
	if err != nil {
		return err
	}
	out, err := r.converse(&r.state.Place, system,
		func() ([]ai.Part, error) {
			parts := []ai.Part{fileBlock("lesson.html", sheet.BlockPerLine(lesson.HTML))}
			data, err := r.readUpload()
			if err != nil {
				return nil, err
			}
			if slides, err := source.Parts(r.params.Uploads[0].Name, data); err == nil {
				for _, p := range slides {
					if p.Kind != ai.ImagePart {
						parts = append(parts, p)
					}
				}
			}
			for _, img := range images {
				parts = append(parts,
					ai.Text(place.Line(place.Image{Name: img.Name, Slide: img.Slide, Width: img.Width, Height: img.Height})),
					ai.Part{Kind: ai.ImagePart, Data: base64.StdEncoding.EncodeToString(img.Data), Mime: img.Mime})
			}
			return append(parts, ai.Text(place.Ask)), nil
		},
		func(reply string) (string, []string) {
			placements, ok := place.Parse(reply)
			if !ok {
				return "", []string{"reply with only the JSON array of placements"}
			}
			html, errs := place.Pictures(lesson.HTML, placements, names)
			if len(errs) > 0 {
				return "", errs
			}
			if problems := contract.CheckLessonWith(html, names); len(problems) > 0 {
				return "", problems
			}
			return html, nil
		},
		place.Fix,
	)
	if err != nil {
		return err
	}
	switch out.kind {
	case "retry":
		r.say(fmt.Sprintf("Placements need fixing — asking %s again (%d of %d).", r.label, out.round, maxFixes))
		return nil
	case "cut":
		r.fail("The reply was cut off at the model's output limit. The lesson stays as it was.")
		return nil
	case "exhausted":
		p := out.problems[:min(3, len(out.problems))]
		r.fail(fmt.Sprintf("The placements still don't fit after two fixes: %s. The lesson stays as it was.", strings.Join(p, "; ")))
		return nil
	}

	html := out.value
	var used []media.Image
	for _, img := range images {
		if strings.Contains(html, `src="`+img.Name+`"`) {
			used = append(used, img)
		}
	}
	if len(used) == 0 {
		r.done(&store.Result{ID: docKey, Title: lesson.Title}, "No picture was worth adding — the lesson stays as it was.")
		return nil
	}

	// Each picture is stored, then the lesson points at its stored copy with
	// its size, so a page reserves the space before it loads.
	tokens := map[string]string{}
	for _, m := range r.params.Media {
		tokens[m.File] = m.Token
	}
	for _, img := range used {
		file := img.File()
		ctx, cancel := context.WithTimeout(r.call, 2*time.Minute)
		err := r.w.Uploads.PutMedia(ctx, r.job.FolderID, file, tokens[file], img.Data, img.Mime)
		cancel()
		if err != nil {
			return err
		}
		src := fmt.Sprintf(`src="/api/media/%s/%s" width="%d" height="%d"`, r.job.FolderID, file, img.Width, img.Height)
		html = strings.ReplaceAll(html, `src="`+img.Name+`"`, src)
	}

	_, chunks := search.ChunkHTML(html)
	if chunks == nil {
		chunks = []search.Chunk{}
	}
	ctx, cancel = context.WithTimeout(context.Background(), 60*time.Second)
	var saved *store.Result
	err = r.holding(func() error {
		var err error
		if saved, err = r.w.Store.SavePictures(ctx, r.job, html, chunks, lesson.Version); err == nil {
			r.mu.Lock()
			r.result = saved
			r.mu.Unlock()
		}
		return err
	})
	cancel()
	if errors.Is(err, store.ErrChanged) {
		r.fail("The lesson was changed while its pictures were being placed, so it stays as it was. Run it again.")
		return nil
	}
	if err != nil {
		return err
	}
	r.done(saved, fmt.Sprintf(`Placed %d picture(s) in "%s".`, len(used), saved.Title))
	return nil
}
