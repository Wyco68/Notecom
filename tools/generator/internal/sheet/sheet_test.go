package sheet

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"notecom/generator/internal/parity"
)

func decode(t *testing.T, raw json.RawMessage, v any) {
	t.Helper()
	if err := json.Unmarshal(raw, v); err != nil {
		t.Fatal(err)
	}
}

func nonNil(s []string) []string {
	if len(s) == 0 {
		return nil
	}
	return s
}

// sameJSON compares two values as the JSON they encode to, decoded again,
// so map key order and number types don't matter.
func sameJSON(t *testing.T, what string, got, want any) {
	t.Helper()
	var a, b any
	ga, _ := json.Marshal(got)
	wb, _ := json.Marshal(want)
	_ = json.Unmarshal(ga, &a)
	_ = json.Unmarshal(wb, &b)
	if fmt.Sprint(a) != fmt.Sprint(b) {
		t.Errorf("%s\n got %s\nwant %s", what, ga, wb)
	}
}

type fixtureSources struct {
	Chapters []struct {
		Seq  int    `json:"seq"`
		Name string `json:"name"`
		Text string `json:"text"`
	} `json:"chapters"`
	Docs []struct {
		Ref  Ref    `json:"ref"`
		Name string `json:"name"`
		Text string `json:"text"`
	} `json:"docs"`
	Uploads []string `json:"uploads"`
}

func (f fixtureSources) sources() *Sources {
	s := &Sources{Uploads: f.Uploads}
	for _, c := range f.Chapters {
		s.Chapters = append(s.Chapters, Chapter{Seq: c.Seq, Name: c.Name, Text: c.Text})
	}
	for _, d := range f.Docs {
		s.Docs = append(s.Docs, Doc{Ref: d.Ref, Name: d.Name, Text: d.Text})
	}
	return s
}

func TestRepliesAndText(t *testing.T) {
	d := parity.Load().Sheet
	for _, r := range d.Replies {
		if got := Note(r.Reply); got != r.Note {
			t.Errorf("%s: Note %q, want %q", r.Name, got, r.Note)
		}
	}
	var plain []struct {
		Input   string   `json:"input"`
		Plain   string   `json:"plain"`
		Numbers []string `json:"numbers"`
	}
	decode(t, d.Plain, &plain)
	for _, p := range plain {
		if got := PlainText(p.Input); got != p.Plain {
			t.Errorf("PlainText\n got %q\nwant %q", got, p.Plain)
		}
		if got := NumberTokens(p.Input + " 1,000,000 12,345x 1,234.5"); !slices.Equal(got, p.Numbers) {
			t.Errorf("NumberTokens\n got %q\nwant %q", got, p.Numbers)
		}
	}
	var sources []struct {
		Name     string          `json:"name"`
		HTML     string          `json:"html"`
		Chapters []ChapterSource `json:"chapters"`
		Extras   bool            `json:"hasExtras"`
		Texts    []string        `json:"extraTexts"`
		Result   struct {
			Hard       []string `json:"hard"`
			Unverified []string `json:"unverified"`
		} `json:"result"`
	}
	decode(t, d.Sources, &sources)
	for _, s := range sources {
		hard, unverified := SourceIssues(s.HTML, s.Chapters, s.Extras, s.Texts)
		if !slices.Equal(hard, nonNil(s.Result.Hard)) || !slices.Equal(unverified, nonNil(s.Result.Unverified)) {
			t.Errorf("%s: SourceIssues\n got %q %q\nwant %q %q", s.Name, hard, unverified, s.Result.Hard, s.Result.Unverified)
		}
	}
}

func TestSections(t *testing.T) {
	var s struct {
		HTML            string   `json:"html"`
		Lesson          string   `json:"lesson"`
		Picture         string   `json:"picture"`
		Entries         [][2]any `json:"entries"`
		With3           string   `json:"with3"`
		With1           string   `json:"with1"`
		After           string   `json:"after"`
		Changed         []int    `json:"changed"`
		Blocks          string   `json:"blocks"`
		VisibleInputs   []string `json:"visibleInputs"`
		Visible         []int    `json:"visible"`
		Pictures        []string `json:"pictures"`
		ChapterFile     string   `json:"chapterFile"`
		ChapterFileBare string   `json:"chapterFileBare"`
		AddedFile       string   `json:"addedFile"`
	}
	decode(t, parity.Load().Sheet.Sections, &s)
	got := SectionsOf(s.HTML)
	if len(got.Keys()) != len(s.Entries) {
		t.Fatalf("SectionsOf keys %v, want %v", got.Keys(), s.Entries)
	}
	for i, k := range got.Keys() {
		part, _ := got.Get(k)
		if float64(k) != s.Entries[i][0].(float64) || part != s.Entries[i][1].(string) {
			t.Errorf("section %d: %d %q, want %v", i, k, part, s.Entries[i])
		}
	}
	if g := WithSection(s.HTML, 3, "  <h2>3. Three</h2><p>new</p> "); g != s.With3 {
		t.Errorf("WithSection 3\n got %q\nwant %q", g, s.With3)
	}
	if g := WithSection(s.HTML, 1, "<h2>1. Replaced</h2>"); g != s.With1 {
		t.Errorf("WithSection 1\n got %q\nwant %q", g, s.With1)
	}
	if g := ChangedSections(s.HTML, s.After); !slices.Equal(g, s.Changed) {
		t.Errorf("ChangedSections %v, want %v", g, s.Changed)
	}
	if g := BlockPerLine(s.Lesson); g != s.Blocks {
		t.Errorf("BlockPerLine\n got %q\nwant %q", g, s.Blocks)
	}
	for i, in := range s.VisibleInputs {
		if g := VisibleChars(in); g != s.Visible[i] {
			t.Errorf("VisibleChars(%d) = %d, want %d", i, g, s.Visible[i])
		}
	}
	if g := LessonPictures(s.Lesson); !slices.Equal(g, s.Pictures) {
		t.Errorf("LessonPictures %q, want %q", g, s.Pictures)
	}
	if g := ChapterFile(7, `A & B <C> "D"`, s.Lesson, []string{s.Picture + " = pictures/x.png"}); g != s.ChapterFile {
		t.Errorf("ChapterFile\n got %q\nwant %q", g, s.ChapterFile)
	}
	if g := ChapterFile(12, "Plain", "<p>x</p>", nil); g != s.ChapterFileBare {
		t.Errorf("ChapterFile bare\n got %q\nwant %q", g, s.ChapterFileBare)
	}
	if g := AddedFile("quiz", "Quiz <1> & more", "<h2>Q1. a</h2>"); g != s.AddedFile {
		t.Errorf("AddedFile\n got %q\nwant %q", g, s.AddedFile)
	}
}

func TestChecksAndPrompts(t *testing.T) {
	d := parity.Load().Sheet
	var checks []struct {
		Name      string         `json:"name"`
		Spec      Spec           `json:"spec"`
		Src       fixtureSources `json:"src"`
		HTML      string         `json:"html"`
		Unwritten []int          `json:"unwritten"`
		Result    []string       `json:"result"`
	}
	decode(t, d.Checks, &checks)
	for _, c := range checks {
		if g := Checks(c.Spec, c.Src.sources(), c.HTML, c.Unwritten); !slices.Equal(g, nonNil(c.Result)) {
			t.Errorf("%s: Checks\n got %q\nwant %q", c.Name, g, c.Result)
		}
	}

	var prompts struct {
		Src   fixtureSources `json:"src"`
		Paper []struct {
			Spec   Spec   `json:"spec"`
			Budget int    `json:"budget"`
			Line   string `json:"line"`
		} `json:"paper"`
		SourcesLine  []string  `json:"sourcesLine"`
		Edit         []string  `json:"edit"`
		Review       []string  `json:"review"`
		Fix          string    `json:"fix"`
		Conversation []string  `json:"conversation"`
		History      []Message `json:"history"`
	}
	decode(t, d.Prompts, &prompts)
	src := prompts.Src.sources()
	noExtra := &Sources{Chapters: src.Chapters}
	spec := func(pages int) Spec { return Spec{From: 1, To: 3, Pages: pages, Layout: "roomy", Title: "t"} }

	for _, p := range prompts.Paper {
		if g := PaperLine(p.Spec, p.Budget); g != p.Line {
			t.Errorf("PaperLine\n got %q\nwant %q", g, p.Line)
		}
	}
	for i, g := range []string{SourcesLine(src, 0), SourcesLine(src, 2), SourcesLine(noExtra, 2)} {
		if g != prompts.SourcesLine[i] {
			t.Errorf("SourcesLine %d\n got %q\nwant %q", i, g, prompts.SourcesLine[i])
		}
	}
	for i, g := range []string{EditAsk(spec(2), src), EditAsk(spec(0), noExtra)} {
		if g != prompts.Edit[i] {
			t.Errorf("EditAsk %d\n got %q\nwant %q", i, g, prompts.Edit[i])
		}
	}
	var unverified []string
	for i := 0; i < 35; i++ {
		unverified = append(unverified, fmt.Sprint(i))
	}
	for i, g := range []string{
		ReviewAsk(2, "ch02.html", []string{"added-1.html", "added-3.html"}, unverified),
		ReviewAsk(1, "ch01.html", nil, nil),
	} {
		if g != prompts.Review[i] {
			t.Errorf("ReviewAsk %d\n got %q\nwant %q", i, g, prompts.Review[i])
		}
	}
	var problems []string
	for i := 0; i < 14; i++ {
		problems = append(problems, fmt.Sprintf("problem %d", i))
	}
	if g := FixAsk(append(problems, strings.Repeat("z", 300))); g != prompts.Fix {
		t.Errorf("FixAsk\n got %q\nwant %q", g, prompts.Fix)
	}
	if g := ConversationText(prompts.History); g != prompts.Conversation[0] {
		t.Errorf("ConversationText\n got %q\nwant %q", g, prompts.Conversation[0])
	}
	if g := ConversationText(nil); g != prompts.Conversation[1] {
		t.Errorf("ConversationText empty %q", g)
	}

	var chapters []struct {
		Name       string   `json:"name"`
		Spec       Spec     `json:"spec"`
		Seq        int      `json:"seq"`
		HTML       string   `json:"html"`
		HasUploads bool     `json:"hasUploads"`
		Budget     int      `json:"budget"`
		Result     []string `json:"result"`
		Ask        string   `json:"ask"`
	}
	decode(t, d.Chapters, &chapters)
	var texts, docTexts []string
	for _, c := range src.Chapters {
		texts = append(texts, c.Text)
	}
	for _, d := range src.Docs {
		docTexts = append(docTexts, d.Text)
	}
	for _, c := range chapters {
		var ch Chapter
		for _, x := range src.Chapters {
			if x.Seq == c.Seq {
				ch = x
			}
		}
		budget := ChapterBudget(c.Spec, ch.Text, texts)
		if budget != c.Budget {
			t.Errorf("%s: ChapterBudget %d, want %d", c.Name, budget, c.Budget)
		}
		if g := ChapterChecks(c.HTML, c.Seq, ch.Text, docTexts, c.HasUploads, budget); !slices.Equal(g, nonNil(c.Result)) {
			t.Errorf("%s: ChapterChecks\n got %q\nwant %q", c.Name, g, c.Result)
		}
		if g := ChapterAsk(c.Spec, c.Seq, ch.Name, src, budget); g != c.Ask {
			t.Errorf("%s: ChapterAsk\n got %q\nwant %q", c.Name, g, c.Ask)
		}
	}

	var issues []struct {
		Reply  string   `json:"reply"`
		Issues []string `json:"issues"`
	}
	decode(t, d.Issues, &issues)
	for _, c := range issues {
		g, ok := ParseIssues(c.Reply)
		if ok != (c.Issues != nil) || !slices.Equal(g, c.Issues) && len(g)+len(c.Issues) > 0 {
			t.Errorf("ParseIssues(%q)\n got %q (%v)\nwant %q", c.Reply, g, ok, c.Issues)
		}
	}
}

func TestMeta(t *testing.T) {
	var m struct {
		Stored           Meta `json:"stored"`
		Spec             any  `json:"spec"`
		Fresh            Meta `json:"fresh"`
		Of               Meta `json:"of"`
		OfNoSpec         Meta `json:"ofNoSpec"`
		Write            Meta `json:"write"`
		WriteLast        Meta `json:"writeLast"`
		WriteLastNoNotes Meta `json:"writeLastNoNotes"`
		Edit             Meta `json:"edit"`
		Review           Meta `json:"review"`
		ReviewMid        Meta `json:"reviewMid"`
		ReviewLastClean  Meta `json:"reviewLastClean"`
	}
	decode(t, parity.Load().Sheet.Meta, &m)
	const at = "2026-12-07T06:30:07.639Z"
	// Each step starts from its own copy, as the TypeScript's do.
	of := func() Meta {
		raw, _ := json.Marshal(m.Stored)
		var stored Meta
		_ = json.Unmarshal(raw, &stored)
		return MetaOf(stored, m.Spec)
	}
	sameJSON(t, "fresh", MetaOf(nil, m.Spec), m.Fresh)
	sameJSON(t, "of", of(), m.Of)
	sameJSON(t, "ofNoSpec", MetaOf(Meta{"messages": []any{}, "review": nil}, m.Spec), m.OfNoSpec)
	sameJSON(t, "write", MetaAfterWrite(of(), m.Spec, 3, []int{4, 5}, []string{"c1"}, nil, at), m.Write)
	sameJSON(t, "writeLast", MetaAfterWrite(of(), m.Spec, 1, nil, nil, []string{"Chapter 1: n1", "Chapter 2: n2"}, at), m.WriteLast)
	sameJSON(t, "writeLastNoNotes", MetaAfterWrite(MetaOf(nil, m.Spec), m.Spec, 2, nil, nil, nil, at), m.WriteLastNoNotes)
	sameJSON(t, "edit", MetaAfterEdit(of(), []Ref{{Kind: "lesson", ID: "07-x", Title: "X again"}, {Kind: "quiz", ID: "02-q", Title: "Q"}},
		[]string{"o1"}, []int{3, 2}, "make it shorter", "2026-12-07T06:00:00.000Z", "", at), m.Edit)
	sameJSON(t, "review", MetaAfterReview(of(), 2, []string{"wrong: x"}, 3, 2, true, at), m.Review)
	sameJSON(t, "reviewMid", MetaAfterReview(of(), 1, nil, 3, 0, false, at), m.ReviewMid)
	sameJSON(t, "reviewLastClean", MetaAfterReview(MetaOf(nil, m.Spec), 1, nil, 1, 0, true, at), m.ReviewLastClean)
}
