//go:build integration

package it

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"testing"

	"notecom/generator/internal/ai"
)

// lastText is the last text part of a request's first message: the ask.
func lastText(req ai.Request) string {
	parts := req.Turns[0].Parts
	for i := len(parts) - 1; i >= 0; i-- {
		if parts[i].Kind == ai.TextPart {
			return parts[i].Text
		}
	}
	return ""
}

func (e *env) lesson(key, title string, seq int, html string) {
	e.exec(`insert into public.notes_documents (id, folder_id, kind, doc_key, slug, title, seq, html, created_at, updated_at)
	        values (gen_random_uuid(), $1, 'lesson', $2, $2, $3, $4, $5, now(), now())`, folderF, key, title, seq, html)
}

func (e *env) doc(kind, key string) (html string, meta map[string]any, version int) {
	e.t.Helper()
	e.mu.Lock()
	defer e.mu.Unlock()
	var raw []byte
	must(e.t, e.admin.QueryRow(context.Background(),
		`select html, meta, version from public.notes_documents where folder_id = $1 and kind = $2 and doc_key = $3`, folderF, kind, key).
		Scan(&html, &raw, &version))
	_ = json.Unmarshal(raw, &meta)
	return
}

func ended(j jobRow) bool { return j.Status == "done" || j.Status == "error" }

// A picture as far as its header: all the extraction reads.
func fakePNG(w, h int) []byte {
	b := make([]byte, 7000)
	for i := range b {
		b[i] = byte(i*31 + 7)
	}
	copy(b, []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 'I', 'H', 'D', 'R'})
	binary.BigEndian.PutUint32(b[16:], uint32(w))
	binary.BigEndian.PutUint32(b[20:], uint32(h))
	return b
}

func deck(t *testing.T, files map[string][]byte) []byte {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, name := range []string{"ppt/slides/slide1.xml", "ppt/slides/_rels/slide1.xml.rels", "ppt/media/image1.png"} {
		f, err := zw.Create(name)
		must(t, err)
		_, _ = f.Write(files[name])
	}
	must(t, zw.Close())
	return buf.Bytes()
}

const pictureLesson = `<h1>Routing</h1>
<h2>Overview</h2>
<p>A router forwards packets between networks using its table.</p>
<p>The routing table maps each prefix to a next hop.</p>`

func TestPicturesEndToEnd(t *testing.T) {
	e := setup(t)
	e.lesson("01-routing", "Routing", 1, pictureLesson)
	picture := fakePNG(640, 480)
	sum := sha256.Sum256(picture)
	file := hex.EncodeToString(sum[:]) + ".png"
	slides := deck(t, map[string][]byte{
		"ppt/slides/slide1.xml":            []byte(`<p:sld><a:p><a:r><a:t>Routers forward packets</a:t></a:r></a:p></p:sld>`),
		"ppt/slides/_rels/slide1.xml.rels": []byte(`<Relationships><Relationship Id="rId2" Target="../media/image1.png"/></Relationships>`),
		"ppt/media/image1.png":             picture,
	})

	var mu sync.Mutex
	var calls []ai.Request
	g := e.start(func(ctx context.Context, req ai.Request) (*ai.Result, error) {
		mu.Lock()
		calls = append(calls, req)
		n := len(calls)
		mu.Unlock()
		if n == 1 {
			return &ai.Result{Text: `[{"picture":"slide-01-1.png","after":"a sentence the lesson does not have","alt":"Topology","caption":"The topology"}]`}, nil
		}
		return &ai.Result{Text: `[{"picture":"slide-01-1.png","after":"A router forwards packets between networks using its table.","alt":"Two networks & a router","caption":"Packets cross the <router>"}]`}, nil
	})
	defer func() { g.stop() }()

	id := e.fileJob(ownerA, "pictures", map[string]any{
		"docKey":  "01-routing",
		"uploads": []map[string]string{e.upload(ownerA, "deck.pptx", slides)},
		"media":   []map[string]string{{"file": file, "token": tokenFor("media:" + folderF + "/" + file)}},
	})
	j := e.waitFor(id, "ended", ended)
	if j.Status != "done" {
		t.Fatalf("job ended %s: %q", j.Status, j.Log)
	}
	logText := strings.Join(j.Log, "\n")
	for _, want := range []string{"Found 1 slide picture(s) the lesson can use.", "Placements need fixing — asking Claude API again (1 of 2).",
		`Placed 1 picture(s) in "Routing".`, "Finished."} {
		if !strings.Contains(logText, want) {
			t.Errorf("log lacks %q:\n%s", want, logText)
		}
	}
	if j.Result["id"] != "01-routing" || j.AICalls != 2 {
		t.Errorf("result %+v, %d AI calls", j.Result, j.AICalls)
	}
	mu.Lock()
	first := calls[0]
	mu.Unlock()
	var image, line bool
	for _, p := range first.Turns[0].Parts {
		image = image || (p.Kind == ai.ImagePart && p.Mime == "image/png")
		line = line || p.Text == "Picture slide-01-1.png (slide 1, 640×480)"
	}
	if !image || !line || !strings.Contains(first.System, "# /lect command") || !strings.Contains(lastText(first), "Picture mode") {
		t.Errorf("picture-mode request: image %v, line %v", image, line)
	}

	html, _, version := e.doc("lesson", "01-routing")
	src := fmt.Sprintf(`/api/media/%s/%s`, folderF, file)
	wantFigure := fmt.Sprintf(`<p>A router forwards packets between networks using its table.</p>
<figure><img src="%s" width="640" height="480" alt="Two networks &amp; a router"><figcaption>Packets cross the &lt;router&gt;</figcaption></figure>`, src)
	if !strings.Contains(html, wantFigure) || version != 2 {
		t.Fatalf("lesson v%d:\n%s", version, html)
	}
	e.bucketMu.Lock()
	stored := e.media[folderF+"/"+file]
	e.bucketMu.Unlock()
	if !bytes.Equal(stored, picture) {
		t.Errorf("the picture wasn't stored at its path")
	}
	var chunks, stale int
	must(t, e.admin.QueryRow(context.Background(),
		`select count(*), count(*) filter (where doc_version <> 2) from public.notes_doc_chunks c join public.notes_documents d on d.id = c.document_id where d.doc_key = '01-routing'`).
		Scan(&chunks, &stale))
	if chunks == 0 || stale != 0 {
		t.Errorf("%d chunks, %d of an old version", chunks, stale)
	}

	// A token not signed for the picture's path stores nothing, and says so.
	e.lesson("02-switching", "Switching", 2, `<h1>Switching</h1><h2>Overview</h2><p>A switch learns where each address lives.</p>`)
	other := fakePNG(800, 600)
	sum = sha256.Sum256(other)
	otherFile := hex.EncodeToString(sum[:]) + ".png"
	g.stop()
	g = e.start(func(ctx context.Context, req ai.Request) (*ai.Result, error) {
		return &ai.Result{Text: `[{"picture":"slide-01-1.png","after":"A switch learns where each address lives.","alt":"x","caption":"y"}]`}, nil
	})
	id = e.fileJob(ownerA, "pictures", map[string]any{
		"docKey":  "02-switching",
		"uploads": []map[string]string{e.upload(ownerA, "deck.pptx", deck(t, map[string][]byte{"ppt/slides/_rels/slide1.xml.rels": []byte(`Target="../media/image1.png"`), "ppt/media/image1.png": other}))},
		"media":   []map[string]string{{"file": otherFile, "token": tokenFor("media:" + folderF + "/" + file)}},
	})
	j = e.waitFor(id, "ended", ended)
	if j.Status != "error" || !strings.Contains(strings.Join(j.Log, "\n"), "the pictures couldn't be stored") {
		t.Fatalf("bad token: %s %q", j.Status, j.Log)
	}
	if html, _, _ := e.doc("lesson", "02-switching"); strings.Contains(html, "<figure>") {
		t.Errorf("lesson changed without its picture")
	}
}

var chapterRE = regexp.MustCompile(`Write only the section for chapter (\d+)`)

func TestSheetEndToEnd(t *testing.T) {
	e := setup(t)
	e.lesson("01-intro", "Intro", 1, `<h1>Intro</h1><p>A LAN joins 10 hosts.</p>`)
	e.lesson("02-routing", "Routing", 2, `<h1>Routing</h1><p>OSPF cost is 10; a table holds 200 routes.</p>`)
	spec := map[string]any{"from": 1, "to": 2, "pages": 0, "layout": "roomy", "title": "Networks-cheatsheet-ch1-2"}

	var mu sync.Mutex
	var asks []string
	tries := map[string]int{}
	var onEdit func()
	g := e.start(func(ctx context.Context, req ai.Request) (*ai.Result, error) {
		ask := lastText(req)
		mu.Lock()
		asks = append(asks, ask)
		tries[ask]++
		n := tries[ask]
		mu.Unlock()
		switch {
		case strings.Contains(ask, "Chapter mode"):
			ch := chapterRE.FindStringSubmatch(ask)[1]
			if ch == "1" && n == 1 {
				return &ai.Result{Text: "NOTE: first try\n<h2>1. Intro</h2><p>LAN — 10 hosts</p>"}, nil
			}
			if ch == "1" {
				return &ai.Result{Text: "NOTE: the LAN basics\n<h2>1. Intro</h2><p>LAN: 10 hosts</p>"}, nil
			}
			return &ai.Result{Text: "NOTE: routing costs\n<h2>2. Routing</h2><p>OSPF cost 10, 200 routes</p>"}, nil
		case strings.Contains(ask, "Review mode"):
			if strings.Contains(ask, "chapter 1 ") {
				return &ai.Result{Text: `{"issues":[{"kind":"missing","where":"LAN: 10 hosts","fix":"say what a LAN is"}]}`}, nil
			}
			return &ai.Result{Text: `{"issues":[]}`}, nil
		case strings.Contains(ask, "Edit mode"):
			mu.Lock()
			f := onEdit
			mu.Unlock()
			if f != nil {
				f()
			}
			return &ai.Result{Text: "NOTE: shortened chapter 2\n<h2>1. Intro</h2><p>LAN: 10 hosts</p>\n<h2>2. Routing</h2><p>OSPF cost 10</p>"}, nil
		}
		return nil, &ai.Error{Kind: ai.KindBadRequest, Message: "unexpected ask"}
	})
	defer g.stop()

	// Write.
	id := e.fileJob(ownerA, "sheet-write", map[string]any{"spec": spec, "order": []int{1, 2}})
	j := e.waitFor(id, "ended", ended)
	if j.Status != "done" {
		t.Fatalf("write ended %s: %q", j.Status, j.Log)
	}
	key := "01-cheatsheet-chapters-1-2"
	if j.Result["id"] != key || j.AICalls != 3 {
		t.Fatalf("write result %+v, %d AI calls", j.Result, j.AICalls)
	}
	logText := strings.Join(j.Log, "\n")
	for _, want := range []string{"Writing chapter 1 (1 of 2).", "Checks failed — asking Claude API to fix it (round 2 of 3).",
		"Saved chapter 1; 1 to go.", "Writing chapter 2 (2 of 2).", "Saved chapter 2.", `Cheatsheet written in "Networks".`, "Finished."} {
		if !strings.Contains(logText, want) {
			t.Errorf("write log lacks %q:\n%s", want, logText)
		}
	}
	html, meta, version := e.doc("sheet", key)
	if html != "<h2>1. Intro</h2><p>LAN: 10 hosts</p>\n<h2>2. Routing</h2><p>OSPF cost 10, 200 routes</p>" || version != 2 {
		t.Fatalf("sheet v%d:\n%s", version, html)
	}
	msgs, _ := meta["messages"].([]any)
	last, _ := msgs[len(msgs)-1].(map[string]any)
	if pending, _ := meta["pending"].([]any); len(pending) != 0 || last["text"] != "Chapter 1: the LAN basics\nChapter 2: routing costs" {
		t.Errorf("meta after writing: %+v", meta)
	}
	mu.Lock()
	firstAsk := asks[0]
	mu.Unlock()
	if !strings.Contains(firstAsk, "from its chapter file ch01.html") || !strings.Contains(firstAsk, "No page limit, A4 portrait, 5 columns") {
		t.Errorf("chapter ask: %s", firstAsk)
	}

	// Review.
	id = e.fileJob(ownerA, "sheet-review", map[string]any{"spec": spec, "order": []int{1, 2}, "docKey": key})
	j = e.waitFor(id, "ended", ended)
	if j.Status != "done" || j.AICalls != 2 {
		t.Fatalf("review ended %s after %d calls: %q", j.Status, j.AICalls, j.Log)
	}
	_, meta, _ = e.doc("sheet", key)
	review, _ := json.Marshal(meta["review"])
	if string(review) != `{"issues":{"1":["missing: \"LAN: 10 hosts\" → say what a LAN is"],"2":[]},"reviewed":[1,2]}` {
		t.Errorf("review: %s", review)
	}

	// Edit, while the reader lays the sheet out: their change survives.
	mu.Lock()
	onEdit = func() {
		e.exec(`update public.notes_documents set meta = meta || '{"layout":{"key":"k","pages":1}}', version = version + 1
		        where folder_id = $1 and kind = 'sheet' and doc_key = $2`, folderF, key)
	}
	mu.Unlock()
	msgsRaw, _ := json.Marshal(meta["messages"])
	var history []map[string]any
	_ = json.Unmarshal(msgsRaw, &history)
	id = e.fileJob(ownerA, "sheet-edit", map[string]any{"spec": spec, "docKey": key, "request": "Shorten chapter 2", "history": history})
	j = e.waitFor(id, "ended", ended)
	if j.Status != "done" || !strings.Contains(strings.Join(j.Log, "\n"), "Saved the change (chapter(s) 2).") {
		t.Fatalf("edit ended %s: %q", j.Status, j.Log)
	}
	html, meta, _ = e.doc("sheet", key)
	review, _ = json.Marshal(meta["review"])
	layout, _ := json.Marshal(meta["layout"])
	msgs, _ = meta["messages"].([]any)
	if !strings.HasSuffix(html, "<p>OSPF cost 10</p>") || string(layout) != `{"key":"k","pages":1}` ||
		string(review) != `{"issues":{"1":["missing: \"LAN: 10 hosts\" → say what a LAN is"]},"reviewed":[1]}` || len(msgs) != len(history)+2 {
		t.Fatalf("after the edit:\n%s\nlayout %s review %s, %d messages", html, layout, review, len(msgs))
	}
}

func TestAICallCeiling(t *testing.T) {
	e := setup(t)
	var once sync.Once
	g := e.start(func(ctx context.Context, req ai.Request) (*ai.Result, error) {
		// The job has spent its calls by the time this one answers.
		once.Do(func() { e.exec(`update public.notes_jobs set ai_calls = 8`) })
		return &ai.Result{Text: goodLesson + "\n<h2>Exam Tips</h2>"}, nil
	})
	defer g.stop()
	id := e.file(ownerA, "lesson", "c.pdf", pdf())
	j := e.waitFor(id, "ended", ended)
	if j.Status != "error" || !strings.Contains(strings.Join(j.Log, "\n"), "this run has used all the AI calls one generation may make") {
		t.Fatalf("ended %s: %q", j.Status, j.Log)
	}
	if j.AICalls != 8 {
		t.Errorf("%d AI calls counted", j.AICalls)
	}
}
