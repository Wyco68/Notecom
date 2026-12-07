package worker

// Cheatsheet steps: write (one chapter per step), edit (the whole sheet once)
// and review (one chapter per step) — a port of lib/jobs/kinds/sheet.ts, with
// the prompts, checks and meta changes of internal/sheet. Each step reads its
// sources afresh, and each save writes the sheet at the version it read
// together with the job's state, so a step whose worker dies after saving is
// not done twice.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"

	"notecom/generator/internal/ai"
	"notecom/generator/internal/contract"
	"notecom/generator/internal/sheet"
	"notecom/generator/internal/store"
)

func isoTime(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

// loadSources reads a step's sources: the chapters in the sheet's range, the
// documents it adds (one deleted since is skipped), and the uploads' names.
func (r *run) loadSources(spec sheet.Spec, withUploads bool) (*sheet.Sources, error) {
	ctx, cancel := context.WithTimeout(r.call, time.Minute)
	defer cancel()
	rows, err := r.w.Store.Chapters(ctx, r.job, spec.From, spec.To)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, &failure{msg: "the sheet's lessons are no longer in the folder"}
	}
	src := &sheet.Sources{}
	for _, l := range rows {
		// The run can't look at the pictures; the lines name them, so it can
		// place one by the lesson's own src.
		var pictures []string
		for _, p := range sheet.LessonPictures(l.HTML) {
			if contract.MediaSrc.MatchString(p) {
				pictures = append(pictures, p+" = pictures/"+path.Base(p))
			}
		}
		raw := sheet.ChapterFile(l.Seq, l.Title, l.HTML, pictures)
		src.Chapters = append(src.Chapters, sheet.Chapter{Seq: l.Seq, Name: fmt.Sprintf("ch%02d.html", l.Seq), Raw: raw, Text: sheet.PlainText(raw)})
	}
	for i, ref := range spec.Extra {
		if (ref.Kind != "lesson" && ref.Kind != "quiz") || !docIDRE.MatchString(ref.ID) {
			continue
		}
		d, err := r.w.Store.Doc(ctx, r.job, ref.Kind, ref.ID)
		if err != nil {
			return nil, err
		}
		if d == nil {
			continue
		}
		raw := sheet.AddedFile(ref.Kind, d.Title, d.HTML)
		src.Docs = append(src.Docs, sheet.Doc{
			Ref:  sheet.Ref{Kind: ref.Kind, ID: ref.ID, Title: d.Title},
			Name: fmt.Sprintf("added-%d.html", i+1), Raw: raw, Text: sheet.PlainText(raw),
		})
	}
	if withUploads {
		for _, u := range r.params.Uploads {
			src.Uploads = append(src.Uploads, u.Name)
		}
	}
	return src, nil
}

// sourceBlocks is the files a step attaches: chapters, added documents, uploads.
func (r *run) sourceBlocks(src *sheet.Sources, chapters []sheet.Chapter) ([]ai.Part, error) {
	var parts []ai.Part
	for _, c := range chapters {
		parts = append(parts, fileBlock(c.Name, c.Raw))
	}
	for _, d := range src.Docs {
		parts = append(parts, fileBlock(d.Name, d.Raw))
	}
	if len(src.Uploads) > 0 {
		up, err := r.uploadParts()
		if err != nil {
			return nil, err
		}
		parts = append(parts, up...)
	}
	return parts, nil
}

func sheetCheck(check func(html string) []string) func(string) (string, []string) {
	return func(reply string) (string, []string) {
		html, ok := contract.ExtractSheet(reply)
		if !ok {
			return "", []string{"no cheatsheet came back — reply with one NOTE: line and the fragment, starting at the first <h2>"}
		}
		return html, check(html)
	}
}

type sheetPart struct {
	html, note string
	open       []string
}

// settle is what of a reply may be saved: one that never passed every check
// still may — if its markup is safe.
func (r *run) settle(out conversed) *sheetPart {
	switch out.kind {
	case "accepted":
		return &sheetPart{html: out.value, note: sheet.Note(out.reply)}
	case "exhausted":
		html, ok := contract.ExtractSheet(out.reply)
		if !ok || len(contract.SheetMarkupIssues(html)) > 0 {
			r.fail("The markup still breaks the allowlist after two fixes, so nothing of this part is saved.")
			return nil
		}
		r.say(fmt.Sprintf("Saving it with %d open check(s) — they are listed with the sheet.", len(out.problems)))
		return &sheetPart{html: html, note: sheet.Note(out.reply), open: out.problems}
	case "cut":
		r.fail("The reply hit the model's output limit and was cut off. Try a model with a larger output limit.")
	}
	return nil
}

// saveSheet saves one version of the job's sheet (key "" starts one) with
// the job's state after it. build gets the stored fragment and meta and
// returns the new ones (a nil fragment keeps the stored one); it runs again
// on what is stored when the reader changed the sheet in between, so no
// change of theirs is lost (lib/generate/save.ts saveSheetVersion).
func (r *run) saveSheet(key string, build func(current string, m sheet.Meta) (*string, sheet.Meta), after func(st *jobState, key string)) (*store.Result, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	stateFor := func(key string) (jobState, json.RawMessage) {
		r.mu.Lock()
		st := r.state
		r.mu.Unlock()
		st.Notes = append([]string(nil), st.Notes...)
		if after != nil {
			after(&st, key)
		}
		raw, _ := json.Marshal(st)
		return st, raw
	}
	commit := func(st jobState, res *store.Result) {
		r.mu.Lock()
		r.state = st
		r.result = res
		r.mu.Unlock()
	}

	if key == "" {
		spec := r.params.spec
		title := fmt.Sprintf("Cheatsheet: chapters %d-%d", spec.From, spec.To)
		slug := contract.Slug(title)
		docs, err := r.w.Store.Docs(ctx, r.job, "sheet")
		if err != nil {
			return nil, err
		}
		seq := 0
		taken := map[string]bool{}
		for _, d := range docs {
			taken[d.Key] = true
			if !d.Deleted && d.Seq > seq {
				seq = d.Seq
			}
		}
		seq++
		html, meta := build("", sheet.MetaOf(nil, r.params.specRaw))
		base := fmt.Sprintf("%02d-%s", seq, slug)
		for n := 1; n <= 50; n++ {
			k := base
			if n > 1 {
				k = fmt.Sprintf("%s-%d", base, n)
			}
			if taken[k] {
				continue
			}
			var res *store.Result
			err := r.holding(func() error {
				st, raw := stateFor(k)
				var err error
				if res, err = r.w.Store.SaveSheet(ctx, r.job, store.Sheet{Key: k, Slug: slug, Title: title, Seq: seq, HTML: html, Meta: meta, State: raw}); err == nil && res != nil {
					commit(st, res)
				}
				return err
			})
			if err != nil {
				return nil, err
			}
			if res != nil {
				return res, nil
			}
			taken[k] = true
		}
		return nil, &failure{msg: "no free name for this cheatsheet in the folder"}
	}

	for attempt := 0; attempt < 3; attempt++ {
		doc, err := r.w.Store.Doc(ctx, r.job, "sheet", key)
		if err != nil {
			return nil, err
		}
		if doc == nil {
			return nil, &failure{msg: "the cheatsheet is no longer in the folder"}
		}
		var stored sheet.Meta
		_ = json.Unmarshal(doc.Meta, &stored)
		html, meta := build(doc.HTML, sheet.MetaOf(stored, r.params.specRaw))
		version := doc.Version
		var res *store.Result
		err = r.holding(func() error {
			st, raw := stateFor(key)
			var err error
			if res, err = r.w.Store.SaveSheet(ctx, r.job, store.Sheet{Key: key, HTML: html, Meta: meta, Version: &version, State: raw}); err == nil {
				commit(st, res)
			}
			return err
		})
		if errors.Is(err, store.ErrChanged) {
			continue
		}
		if err != nil {
			return nil, err
		}
		return res, nil
	}
	return nil, &failure{msg: "the cheatsheet kept changing while this was saved"}
}

// --- write ---------------------------------------------------------------------

func (r *run) sheetWriteStep() error {
	p := r.params
	spec, order := p.spec, p.Order
	r.mu.Lock()
	i, docKey := r.state.I, r.state.DocKey
	announced := r.state.Announced
	r.mu.Unlock()
	if docKey == "" && p.DocKey != nil {
		docKey = *p.DocKey
	}
	// The last chapter's save recorded this step; only finishing is left.
	if i >= len(order) {
		r.finishWrite(docKey, "")
		return nil
	}
	seq := order[i]

	src, err := r.loadSources(spec, true)
	if err != nil {
		return err
	}
	var ch *sheet.Chapter
	texts := make([]string, len(src.Chapters))
	for n := range src.Chapters {
		texts[n] = src.Chapters[n].Text
		if src.Chapters[n].Seq == seq {
			ch = &src.Chapters[n]
		}
	}
	if ch == nil {
		r.say(fmt.Sprintf("Chapter %d is no longer in the folder — skipped.", seq))
		r.mu.Lock()
		r.state.I = i + 1
		r.mu.Unlock()
		if i+1 >= len(order) {
			r.finishWrite(docKey, "")
		}
		return nil
	}
	if announced == nil || *announced != i {
		r.mu.Lock()
		r.state.Announced = &i
		r.log = append(r.log, fmt.Sprintf("Writing chapter %d (%d of %d).", seq, i+1, len(order)))
		r.mu.Unlock()
	}
	budget := sheet.ChapterBudget(spec, ch.Text, texts)
	docTexts := make([]string, len(src.Docs))
	for n, d := range src.Docs {
		docTexts[n] = d.Text
	}

	system, err := r.w.Prompts.System("sheet")
	if err != nil {
		return err
	}
	out, err := r.converse(&r.state.Write, system,
		func() ([]ai.Part, error) {
			parts, err := r.sourceBlocks(src, []sheet.Chapter{*ch})
			if err != nil {
				return nil, err
			}
			return append(parts, ai.Text(sheet.ChapterAsk(spec, seq, ch.Name, src, budget))), nil
		},
		sheetCheck(func(html string) []string {
			return sheet.ChapterChecks(html, seq, ch.Text, docTexts, len(src.Uploads) > 0, budget)
		}),
		sheet.FixAsk,
	)
	if err != nil {
		return err
	}
	if out.kind == "retry" {
		r.say(fmt.Sprintf("Checks failed — asking %s to fix it (round %d of 3).", r.label, out.round+1))
		return nil
	}
	part := r.settle(out)
	if part == nil {
		if i > 0 || docKey != "" {
			r.say(fmt.Sprintf("Stopped at chapter %d. What was written before it is saved — use Continue writing on the sheet.", seq))
		} else {
			r.say(fmt.Sprintf("Stopped at chapter %d; nothing was saved yet.", seq))
		}
		return nil
	}

	rest := order[i+1:]
	r.mu.Lock()
	notes := append([]string(nil), r.state.Notes...)
	r.mu.Unlock()
	if part.note != "" {
		notes = append(notes, fmt.Sprintf("Chapter %d: %s", seq, part.note))
	}
	at := isoTime(time.Now())
	saved, err := r.saveSheet(docKey,
		func(current string, m sheet.Meta) (*string, sheet.Meta) {
			html := sheet.WithSection(current, seq, part.html)
			checks := sheet.Checks(spec, src, html, rest)
			return &html, sheet.MetaAfterWrite(m, p.specRaw, seq, rest, checks, notes, at)
		},
		func(st *jobState, key string) {
			st.DocKey = key
			st.Notes = notes
			st.I = i + 1
		},
	)
	if err != nil {
		return err
	}
	if len(rest) > 0 {
		r.say(fmt.Sprintf("Saved chapter %d; %d to go.", seq, len(rest)))
		return nil
	}
	r.say(fmt.Sprintf("Saved chapter %d.", seq))
	r.finishWrite(saved.ID, saved.Title)
	return nil
}

func (r *run) finishWrite(docKey, title string) {
	if docKey == "" {
		r.fail("No chapter could be written; nothing was saved.")
		return
	}
	if title == "" {
		title = "Cheatsheet"
		if r.result != nil && r.result.Title != "" {
			title = r.result.Title
		}
	}
	r.done(&store.Result{ID: docKey, Title: title}, fmt.Sprintf(`Cheatsheet written in "%s".`, r.params.Folder))
}

// --- edit ------------------------------------------------------------------------

func (r *run) sheetEditStep() error {
	p := r.params
	docKey := *p.DocKey
	// One save is the whole step, recorded with its result.
	if r.result != nil {
		r.done(r.result, "Saved the change.")
		return nil
	}
	ctx, cancel := context.WithTimeout(r.call, 30*time.Second)
	stored, err := r.w.Store.Doc(ctx, r.job, "sheet", docKey)
	cancel()
	if err != nil {
		return err
	}
	if stored == nil {
		return &failure{msg: "the cheatsheet is no longer in the folder"}
	}
	spec := p.spec
	spec.Extra = append([]sheet.Ref(nil), spec.Extra...)
	for _, ref := range p.AddRefs {
		found := false
		for _, e := range p.spec.Extra {
			if e.Kind == ref.Kind && e.ID == ref.ID {
				found = true
			}
		}
		if !found {
			spec.Extra = append(spec.Extra, ref)
		}
	}
	r.mu.Lock()
	if r.state.Before == nil {
		before := stored.HTML
		r.state.Before = &before
	}
	before := *r.state.Before
	r.mu.Unlock()

	src, err := r.loadSources(spec, true)
	if err != nil {
		return err
	}
	r.mu.Lock()
	if !r.state.Started {
		r.state.Started = true
		r.log = append(r.log, "Editing the cheatsheet…")
	}
	r.mu.Unlock()

	system, err := r.w.Prompts.System("sheet")
	if err != nil {
		return err
	}
	request := *p.Request
	out, err := r.converse(&r.state.Edit, system,
		func() ([]ai.Part, error) {
			parts := []ai.Part{
				fileBlock("current-sheet.html", sheet.BlockPerLine(before)),
				fileBlock("request.txt", request),
				fileBlock("conversation.txt", sheet.ConversationText(p.History)),
			}
			blocks, err := r.sourceBlocks(src, src.Chapters)
			if err != nil {
				return nil, err
			}
			parts = append(parts, blocks...)
			return append(parts, ai.Text(sheet.EditAsk(spec, src))), nil
		},
		sheetCheck(func(html string) []string { return sheet.Checks(spec, src, html, nil) }),
		sheet.FixAsk,
	)
	if err != nil {
		return err
	}
	if out.kind == "retry" {
		r.say(fmt.Sprintf("Checks failed — asking %s to fix it (round %d of 3).", r.label, out.round+1))
		return nil
	}
	result := r.settle(out)
	if result == nil {
		return nil
	}

	changed := sheet.ChangedSections(before, result.html)
	requestAt, at := isoTime(r.job.CreatedAt), isoTime(time.Now())
	saved, err := r.saveSheet(docKey,
		func(_ string, m sheet.Meta) (*string, sheet.Meta) {
			html := result.html
			return &html, sheet.MetaAfterEdit(m, p.AddRefs, result.open, changed, request, requestAt, result.note, at)
		},
		nil,
	)
	if err != nil {
		return err
	}
	what := "no section changed"
	if len(changed) > 0 {
		nums := make([]string, len(changed))
		for n, c := range changed {
			nums[n] = fmt.Sprint(c)
		}
		what = "chapter(s) " + strings.Join(nums, ", ")
	}
	r.done(saved, fmt.Sprintf("Saved the change (%s).", what))
	return nil
}

// --- review ------------------------------------------------------------------------

func (r *run) sheetReviewStep() error {
	p := r.params
	docKey, spec, order := *p.DocKey, p.spec, p.Order
	r.mu.Lock()
	i, total, retried := r.state.I, r.state.Total, r.state.Retried
	r.mu.Unlock()
	const finished = "Review finished — findings are with the sheet."
	if i >= len(order) {
		res := r.result
		if res == nil {
			res = &store.Result{ID: docKey, Title: "Cheatsheet"}
		}
		r.done(res, finished)
		return nil
	}
	seq := order[i]

	ctx, cancel := context.WithTimeout(r.call, 30*time.Second)
	stored, err := r.w.Store.Doc(ctx, r.job, "sheet", docKey)
	cancel()
	if err != nil {
		return err
	}
	if stored == nil {
		return &failure{msg: "the cheatsheet is no longer in the folder"}
	}
	section, hasSection := sheet.SectionsOf(stored.HTML).Get(seq)
	src, err := r.loadSources(spec, false)
	if err != nil {
		return err
	}
	var ch *sheet.Chapter
	for n := range src.Chapters {
		if src.Chapters[n].Seq == seq {
			ch = &src.Chapters[n]
		}
	}

	var issues []string
	switch {
	case ch == nil:
		issues = []string{fmt.Sprintf("missing: chapter %d's lesson is no longer in the folder, so it can't be checked", seq)}
	case !hasSection:
		issues = []string{fmt.Sprintf("missing: the sheet has no section for chapter %d", seq)}
	default:
		r.say(fmt.Sprintf("Reviewing chapter %d (%d of %d).", seq, i+1, len(order)))
		texts := []string{ch.Text}
		var names []string
		parts := []ai.Part{fileBlock(fmt.Sprintf("review-ch%d.html", seq), sheet.BlockPerLine(section)), fileBlock(ch.Name, ch.Raw)}
		for _, d := range src.Docs {
			texts = append(texts, d.Text)
			names = append(names, d.Name)
			parts = append(parts, fileBlock(d.Name, d.Raw))
		}
		_, unverified := sheet.SourceIssues(section, nil, true, texts)
		parts = append(parts, ai.Text(sheet.ReviewAsk(seq, ch.Name, names, unverified)))
		system, err := r.w.Prompts.System("sheet")
		if err != nil {
			return err
		}
		res, err := r.ask(system, []ai.Turn{{Role: "user", Parts: parts}}, nil)
		if err != nil {
			return err
		}
		parsed, ok := sheet.ParseIssues(res.Text)
		if !ok {
			if !retried {
				r.mu.Lock()
				r.state.Retried = true
				r.mu.Unlock()
				r.say("The review answered in a shape that can't be read — asking again.")
				return nil
			}
			more := ""
			if i > 0 {
				more = " The chapters before it are saved — run the review again to continue."
			}
			r.fail(fmt.Sprintf("The review stopped at chapter %d.%s", seq, more))
			return nil
		}
		issues = parsed
	}

	total += len(issues)
	last := i == len(order)-1
	if len(issues) > 0 {
		r.say(fmt.Sprintf("Chapter %d: %d finding(s): %s.", seq, len(issues), strings.Join(issues, "; ")))
	} else {
		r.say(fmt.Sprintf("Chapter %d: nothing to fix.", seq))
	}
	at := isoTime(time.Now())
	saved, err := r.saveSheet(docKey,
		func(_ string, m sheet.Meta) (*string, sheet.Meta) {
			return nil, sheet.MetaAfterReview(m, seq, issues, len(order), total, last, at)
		},
		func(st *jobState, _ string) {
			st.I = i + 1
			st.Total = total
			st.Retried = false
		},
	)
	if err != nil {
		return err
	}
	if last {
		r.done(saved, finished)
	}
	return nil
}
