package sheet

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"notecom/generator/internal/contract"
	"notecom/generator/internal/jsstr"
)

// Ref is a document a sheet draws on beyond its chapters.
type Ref struct {
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Spec is what a sheet was asked for (lib/sheet/layout.ts SheetSpec).
type Spec struct {
	From    int    `json:"from"`
	To      int    `json:"to"`
	Pages   int    `json:"pages"`
	Layout  string `json:"layout"`
	Columns *int   `json:"columns,omitempty"`
	Title   string `json:"title"`
	Extra   []Ref  `json:"extra,omitempty"`
}

// Message is one turn of a sheet's edit conversation.
type Message struct {
	Role string `json:"role"`
	Text string `json:"text"`
	At   string `json:"at"`
}

// Layout is the part of a paper layout a step tells the model about.
type Layout struct {
	Columns int
	Font    float64
	// Budget is the visible characters one page holds at the default font.
	Budget int
	Label  string
}

var Layouts = map[string]Layout{
	"dense": {Columns: 6, Font: 5, Budget: 25000, Label: "A4 landscape"},
	"roomy": {Columns: 5, Font: 5.5, Budget: 12000, Label: "A4 portrait"},
}

const (
	MaxPages   = 30
	MinColumns = 2
	MaxColumns = 8
)

func columnsOf(layout string, columns *int) int {
	if columns != nil && *columns >= MinColumns && *columns <= MaxColumns {
		return *columns
	}
	return Layouts[layout].Columns
}

// LayoutLabel is "A4 portrait, 5 columns", or "…, columns fitted to the
// pages" for a page-limited sheet.
func LayoutLabel(s Spec) string {
	l := Layouts[s.Layout]
	if s.Pages > 0 {
		return l.Label + ", columns fitted to the pages"
	}
	return fmt.Sprintf("%s, %d columns", l.Label, columnsOf(s.Layout, s.Columns))
}

// PageLimitText is "2 pages", "1 page", or "no page limit".
func PageLimitText(pages int) string {
	switch {
	case pages == 0:
		return "no page limit"
	case pages == 1:
		return "1 page"
	}
	return fmt.Sprintf("%d pages", pages)
}

var entityRE = regexp.MustCompile(`(?i)&[a-z#0-9]+;`)
var spaceRE = regexp.MustCompile(`[` + jsstr.Space + `]`)

// VisibleChars is the visible characters of html, whitespace excluded — the
// unit a layout's budget is in.
func VisibleChars(html string) int {
	s := tagRE.ReplaceAllString(html, "")
	s = entityRE.ReplaceAllString(s, "x")
	return jsstr.Len(spaceRE.ReplaceAllString(s, ""))
}

var blockRE = regexp.MustCompile(`(<(?:h[1-6]|p|li|tr|table|ul|ol|pre|blockquote|div|figure)[` + jsstr.Space + `>])`)

// BlockPerLine starts every block on a line of its own.
func BlockPerLine(html string) string { return blockRE.ReplaceAllString(html, "\n${1}") }

// --- sections -------------------------------------------------------------

// Sections is a sheet's chapter sections by chapter number, in the order a
// JavaScript Map keeps them: first appearance first.
type Sections struct {
	order []int
	parts map[int]string
}

func (s *Sections) Get(seq int) (string, bool) { p, ok := s.parts[seq]; return p, ok }
func (s *Sections) Keys() []int                { return s.order }

func (s *Sections) set(seq int, part string) {
	if s.parts == nil {
		s.parts = map[int]string{}
	}
	if _, ok := s.parts[seq]; !ok {
		s.order = append(s.order, seq)
	}
	s.parts[seq] = part
}

var (
	h2StartRE = regexp.MustCompile(`<h2[` + jsstr.Space + `>]`)
	sectionNo = regexp.MustCompile(`^<h2[^>]*>[` + jsstr.Space + `]*(?:<[^>]+>[` + jsstr.Space + `]*)*(\d+)\.`)
)

// SectionsOf is each chapter's section, from its <h2> on.
func SectionsOf(html string) *Sections {
	out := &Sections{}
	starts := h2StartRE.FindAllStringIndex(html, -1)
	for i, loc := range starts {
		end := len(html)
		if i+1 < len(starts) {
			end = starts[i+1][0]
		}
		part := jsstr.Trim(html[loc[0]:end])
		if m := sectionNo.FindStringSubmatch(part); m != nil {
			if seq := atoi(m[1]); seq != 0 {
				out.set(seq, part)
			}
		}
	}
	return out
}

// WithSection is html with chapter seq's section replaced (or added), in
// chapter order.
func WithSection(html string, seq int, section string) string {
	parts := SectionsOf(html)
	parts.set(seq, jsstr.Trim(section))
	keys := append([]int(nil), parts.order...)
	sort.Ints(keys)
	out := make([]string, len(keys))
	for i, k := range keys {
		out[i] = parts.parts[k]
	}
	return strings.Join(out, "\n")
}

var betweenTagsRE = regexp.MustCompile(`>[` + jsstr.Space + `]+<`)

// ChangedSections is the chapters whose section reads differently;
// whitespace between tags doesn't count.
func ChangedSections(before, after string) []int {
	norm := func(s string, ok bool) string {
		if !ok {
			return ""
		}
		return jsstr.Trim(jsstr.Spaces.ReplaceAllString(betweenTagsRE.ReplaceAllString(s, "><"), " "))
	}
	a, b := SectionsOf(before), SectionsOf(after)
	var keys []int
	seen := map[int]bool{}
	for _, k := range append(append([]int(nil), a.order...), b.order...) {
		if !seen[k] {
			seen[k] = true
			keys = append(keys, k)
		}
	}
	var out []int
	for _, k := range keys {
		pa, oka := a.Get(k)
		pb, okb := b.Get(k)
		if norm(pa, oka) != norm(pb, okb) {
			out = append(out, k)
		}
	}
	return out
}

// --- sources and checks ---------------------------------------------------

// Chapter is one chapter's source file.
type Chapter struct {
	Seq  int
	Name string
	Raw  string
	Text string
}

// Doc is a document added beyond the chapters, as a source file.
type Doc struct {
	Ref  Ref
	Name string
	Raw  string
	Text string
}

// Sources is what a step reads: chapter files, added documents, and the
// names of uploaded files.
type Sources struct {
	Chapters []Chapter
	Docs     []Doc
	Uploads  []string
}

func (s *Sources) docTexts() []string {
	out := make([]string, len(s.Docs))
	for i, d := range s.Docs {
		out[i] = d.Text
	}
	return out
}

// Checks is what the app's own checks say about a whole sheet; unwritten
// chapters aren't expected on it yet.
func Checks(spec Spec, src *Sources, html string, unwritten []int) []string {
	var all []string
	for _, c := range src.Chapters {
		all = append(all, c.Text)
	}
	all = append(all, src.docTexts()...)
	skip := map[int]bool{}
	for _, n := range unwritten {
		skip[n] = true
	}
	var written []ChapterSource
	for _, c := range src.Chapters {
		if !skip[c.Seq] {
			written = append(written, ChapterSource{Seq: c.Seq, Text: c.Text})
		}
	}
	issues := contract.CheckSheet(html, spec.From, spec.To, strings.Join(all, " "))
	hard, _ := SourceIssues(html, written, len(src.Uploads) > 0, src.docTexts())
	issues = append(issues, hard...)
	if spec.Pages > 0 {
		room := Layouts[spec.Layout].Budget * spec.Pages
		if chars := VisibleChars(html); float64(chars) > float64(room)*1.25 {
			issues = append(issues, fmt.Sprintf("too long: about %d visible characters for %s, room for about %d", chars, PageLimitText(spec.Pages), room))
		}
	}
	return issues
}

// ChapterBudget is a chapter's share of a page-limited sheet, by how long
// its notes are; 0 without a page limit.
func ChapterBudget(spec Spec, chapterText string, all []string) int {
	if spec.Pages == 0 {
		return 0
	}
	total := 0
	for _, t := range all {
		total += jsstr.Len(t)
	}
	if total == 0 {
		total = 1
	}
	x := float64(Layouts[spec.Layout].Budget*spec.Pages*jsstr.Len(chapterText)) / float64(total)
	return int(math.Floor(x + 0.5))
}

// ChapterChecks is the checks on one chapter's section as it is written.
func ChapterChecks(html string, seq int, chapterText string, docTexts []string, hasUploads bool, budget int) []string {
	issues := contract.CheckSheet(html, seq, seq, strings.Join(append([]string{chapterText}, docTexts...), " "))
	hard, _ := SourceIssues(html, []ChapterSource{{Seq: seq, Text: chapterText}}, hasUploads, docTexts)
	issues = append(issues, hard...)
	if budget > 0 {
		chars := VisibleChars(html)
		if float64(chars) > float64(budget)*1.3 {
			cut := math.Ceil((1 - float64(budget)/float64(chars)) * 100)
			issues = append(issues, fmt.Sprintf("too long for its share: about %d visible characters, room for about %d; cut about %s percent",
				chars, budget, jsstr.Number(cut)))
		}
	}
	return issues
}

// --- source files -----------------------------------------------------------

var (
	escapeText  = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")
	lessonPicRE = regexp.MustCompile(`<img[` + jsstr.Space + `][^>]*\bsrc="(/api/media/[^"]+)"`)
)

// LessonPictures is the slide pictures a lesson shows, by their app path,
// first appearance first.
func LessonPictures(html string) []string {
	var out []string
	seen := map[string]bool{}
	for _, m := range lessonPicRE.FindAllStringSubmatch(html, -1) {
		if !seen[m[1]] {
			seen[m[1]] = true
			out = append(out, m[1])
		}
	}
	return out
}

// ChapterFile is a chapter's source file: its lesson under a numbered <h1>,
// with "src = file" lines naming the slide pictures it shows.
func ChapterFile(seq int, title, html string, pictures []string) string {
	shown := ""
	if len(pictures) > 0 {
		shown = "<!-- slide pictures (src = file to look at):\n" + strings.Join(pictures, "\n") + "\n-->\n"
	}
	return fmt.Sprintf("<!-- chapter %d -->\n%s<h1>%d. %s</h1>\n%s\n", seq, shown, seq, escapeText.Replace(title), BlockPerLine(html))
}

// AddedFile is a document added beyond the chapters, as a source file.
func AddedFile(kind, title, html string) string {
	t := escapeText.Replace(title)
	return fmt.Sprintf("<!-- %s: %s -->\n<h1>%s</h1>\n%s\n", kind, t, t, BlockPerLine(html))
}

// --- prompts ------------------------------------------------------------------

// SourcesLine is what a prompt says about the sources beyond the chapter;
// only > 0 limits them to that chapter.
func SourcesLine(src *Sources, only int) string {
	var more []string
	for _, d := range src.Docs {
		more = append(more, fmt.Sprintf("%s (%s: %s)", d.Name, d.Ref.Kind, d.Ref.Title))
	}
	for _, u := range src.Uploads {
		more = append(more, fmt.Sprintf("the uploaded %q", u))
	}
	line := ""
	if len(more) > 0 {
		line = "Other sources: " + strings.Join(more, ", ")
		if only > 0 {
			line += fmt.Sprintf("; use only what belongs to chapter %d. ", only)
		} else {
			line += ". "
		}
	}
	return line + "Ground every fact strictly in these sources; if one cannot be read, stop and say so instead of guessing. "
}

// PaperLine is what a prompt says about the paper; budget > 0 gives the
// part's share.
func PaperLine(spec Spec, budget int) string {
	l := Layouts[spec.Layout]
	if spec.Pages == 0 {
		return fmt.Sprintf("No page limit, %s: cover every fact in full, as many pages as it takes, still in the compressed note style and without padding. ", LayoutLabel(spec))
	}
	line := fmt.Sprintf("Page limit %s, %s, about %spt", PageLimitText(spec.Pages), LayoutLabel(spec), jsstr.Number(l.Font))
	if budget > 0 {
		return line + fmt.Sprintf("; character budget for this part: about %s visible characters, whitespace excluded, aim for 90 to 100 percent of it. ", jsstr.Grouped(budget))
	}
	return line + ". "
}

func ChapterAsk(spec Spec, seq int, chapterName string, src *Sources, budget int) string {
	return fmt.Sprintf("/sheet Chapter mode. This is one part of a cheatsheet covering chapters %d to %d; the other chapters are written separately. ", spec.From, spec.To) +
		fmt.Sprintf("Write only the section for chapter %d, from its chapter file %s. ", seq, chapterName) +
		SourcesLine(src, seq) +
		PaperLine(spec, budget) +
		fmt.Sprintf(`Reply with one line starting "NOTE:" that tells the reader in plain words what this chapter covers or had to leave out, then the section, starting at <h2>%d. …</h2>, with no other <h2>.`, seq)
}

func EditAsk(spec Spec, src *Sources) string {
	names := make([]string, len(src.Chapters))
	for i, c := range src.Chapters {
		names[i] = c.Name
	}
	budget := 0
	if spec.Pages > 0 {
		budget = Layouts[spec.Layout].Budget * spec.Pages
	}
	return fmt.Sprintf("/sheet Edit mode. The current cheatsheet for chapters %d to %d is current-sheet.html. ", spec.From, spec.To) +
		"The reader's request is request.txt, and the conversation so far is conversation.txt. " +
		fmt.Sprintf("Chapter files, in order: %s. ", strings.Join(names, ", ")) +
		SourcesLine(src, 0) +
		PaperLine(spec, budget) +
		"Change what the request asks and keep everything else; every rule of the cheatsheet guidelines still applies, and nothing may come from outside the sources. " +
		"If the request asks for something the sources do not support, leave that part alone and say so. " +
		`Reply with one line starting "NOTE:" that tells the reader in plain words what you changed, then the complete fragment, starting at the first <h2>.`
}

func ReviewAsk(seq int, chapterName string, docNames, unverified []string) string {
	s := fmt.Sprintf("/sheet Review mode. Review the section for chapter %d in review-ch%d.html. Its sources are the chapter file %s", seq, seq, chapterName)
	if len(docNames) > 0 {
		s += fmt.Sprintf(" and %s (use only what belongs to chapter %d)", strings.Join(docNames, ", "), seq)
	}
	s += ". "
	if len(unverified) > 0 {
		s += fmt.Sprintf("These numbers in the section are not in the sources; check each: %s. ", strings.Join(unverified[:min(30, len(unverified))], ", "))
	}
	return s + `Follow the review section of the /sheet command. Reply with only a JSON object and nothing else, of the form {"issues":[{"kind":"wrong|unsupported|missing|unclear","where":"a short exact quote from the section","fix":"what the sources say"}]}. An empty list means the section is correct and complete.`
}

func FixAsk(problems []string) string {
	short := make([]string, 0, 12)
	for _, p := range problems[:min(12, len(problems))] {
		short = append(short, jsstr.Cut(p, 240))
	}
	return "The app found these problems: " + strings.Join(short, "; ") + ". " +
		"Fix exactly these, change nothing else, and reply with one NOTE: line and the complete corrected fragment, starting at the first <h2>."
}

// ConversationText is the edit conversation so far, as conversation.txt.
func ConversationText(history []Message) string {
	if len(history) > 12 {
		history = history[len(history)-12:]
	}
	lines := make([]string, len(history))
	for i, m := range history {
		who := "You"
		if m.Role == "user" {
			who = "Reader"
		}
		lines[i] = who + ": " + m.Text
	}
	if s := strings.Join(lines, "\n\n"); s != "" {
		return s
	}
	return "(none)"
}

var noteRE = regexp.MustCompile(`(?i)NOTE:[` + jsstr.Space + `]*([^\n]+)`)

// Note is the reply's NOTE: line, before its first <h2>; "" when there is none.
func Note(reply string) string {
	head := ""
	if loc := h2StartRE.FindStringIndex(reply); loc != nil {
		head = reply[:loc[0]]
	}
	m := noteRE.FindStringSubmatch(head)
	if m == nil {
		return ""
	}
	return jsstr.Cut(jsstr.Trim(m[1]), 600)
}

// ParseIssues is a review's findings out of its JSON reply; false when it
// can't be read.
func ParseIssues(reply string) ([]string, bool) {
	a := strings.Index(reply, "{")
	b := strings.LastIndex(reply, "}")
	if a < 0 || b <= a {
		return nil, false
	}
	var parsed any
	if err := json.Unmarshal([]byte(reply[a:b+1]), &parsed); err != nil {
		return nil, false
	}
	obj, _ := parsed.(map[string]any)
	list, ok := obj["issues"].([]any)
	if !ok {
		return nil, false
	}
	out := []string{}
	for _, x := range list {
		var get func(string) any
		switch v := x.(type) {
		case map[string]any:
			get = func(k string) any { return v[k] }
		case []any:
			get = func(string) any { return nil }
		default:
			continue
		}
		kind, where, fix := "issue", "", ""
		if v := get("kind"); v != nil {
			kind = jsstr.String(v)
		}
		if v := get("where"); v != nil {
			where = jsstr.String(v)
		}
		if v := get("fix"); v != nil {
			fix = jsstr.String(v)
		}
		out = append(out, fmt.Sprintf(`%s: "%s" → %s`, kind, jsstr.Cut(where, 160), jsstr.Cut(fix, 300)))
	}
	return out, true
}

// --- the stored meta ----------------------------------------------------------
// A sheet's meta is kept as decoded JSON, so fields this code doesn't know
// (the stored layout, say) pass through untouched, as a spread does.

// Meta is a sheet's notes_documents.meta.
type Meta = map[string]any

// MetaOf is a sheet's meta as a step finds it: the stored one over a fresh
// one, older shapes included. spec is the job's spec, as JSON.
func MetaOf(stored Meta, spec any) Meta {
	m := Meta{
		"spec":     spec,
		"review":   map[string]any{"reviewed": []any{}, "issues": map[string]any{}},
		"checks":   []any{},
		"pending":  []any{},
		"messages": []any{},
	}
	if stored == nil {
		return m
	}
	for k, v := range stored {
		m[k] = v
	}
	if stored["spec"] == nil {
		m["spec"] = spec
	}
	m["review"] = reviewOf(stored)
	return m
}

func reviewOf(m Meta) map[string]any {
	r, _ := m["review"].(map[string]any)
	reviewed, ok := r["reviewed"].([]any)
	if !ok {
		reviewed = []any{}
	}
	issues, ok := r["issues"].(map[string]any)
	if !ok {
		issues = map[string]any{}
	}
	return map[string]any{"reviewed": reviewed, "issues": issues}
}

func copyMeta(m Meta) Meta {
	out := make(Meta, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

func messagesOf(m Meta) []any {
	list, _ := m["messages"].([]any)
	return append([]any(nil), list...)
}

func message(role, text, at string) map[string]any {
	return map[string]any{"role": role, "text": text, "at": at}
}

func isNumber(v any, n int) bool {
	f, ok := v.(float64)
	return ok && f == float64(n)
}

func ints(list []int) []any {
	out := make([]any, len(list))
	for i, n := range list {
		out[i] = float64(n)
	}
	return out
}

func strs(list []string) []any {
	out := make([]any, len(list))
	for i, s := range list {
		out[i] = s
	}
	return out
}

// MetaAfterWrite: a chapter written — its review starts again, and the
// last one says what was done.
func MetaAfterWrite(m Meta, spec any, seq int, rest []int, checks, notes []string, at string) Meta {
	review := reviewOf(m)
	out := copyMeta(m)
	out["spec"] = spec
	out["pending"] = ints(rest)
	out["checks"] = strs(checks)
	var reviewed []any
	for _, n := range review["reviewed"].([]any) {
		if !isNumber(n, seq) {
			reviewed = append(reviewed, n)
		}
	}
	issues := copyMeta(review["issues"].(map[string]any))
	issues[strconv.Itoa(seq)] = []any{}
	out["review"] = map[string]any{"reviewed": orEmpty(reviewed), "issues": issues}
	if len(rest) == 0 {
		text := strings.Join(notes, "\n")
		if len(notes) == 0 {
			sm, _ := spec.(map[string]any)
			text = fmt.Sprintf("Wrote chapters %s to %s.", jsstr.String(sm["from"]), jsstr.String(sm["to"]))
		}
		out["messages"] = append(messagesOf(m), message("assistant", text, at))
	}
	return out
}

// MetaAfterEdit: new sources kept, changed chapters need reviewing again,
// the exchange recorded.
func MetaAfterEdit(m Meta, addRefs []Ref, open []string, changed []int, request, requestAt, note, at string) Meta {
	review := reviewOf(m)
	out := copyMeta(m)
	spec, _ := m["spec"].(map[string]any)
	newSpec := copyMeta(spec)
	extra, _ := spec["extra"].([]any)
	extra = append([]any(nil), extra...)
	for _, r := range addRefs {
		found := false
		for _, e := range extra {
			if em, ok := e.(map[string]any); ok && em["kind"] == r.Kind && em["id"] == r.ID {
				found = true
				break
			}
		}
		if !found {
			extra = append(extra, map[string]any{"kind": r.Kind, "id": r.ID, "title": r.Title})
		}
	}
	newSpec["extra"] = orEmpty(extra)
	out["spec"] = newSpec
	out["checks"] = strs(open)
	isChanged := func(v float64) bool {
		for _, c := range changed {
			if float64(c) == v {
				return true
			}
		}
		return false
	}
	var reviewed []any
	for _, n := range review["reviewed"].([]any) {
		if f, ok := n.(float64); !ok || !isChanged(f) {
			reviewed = append(reviewed, n)
		}
	}
	issues := map[string]any{}
	for k, v := range review["issues"].(map[string]any) {
		if f, ok := jsNumber(k); !ok || !isChanged(f) {
			issues[k] = v
		}
	}
	out["review"] = map[string]any{"reviewed": orEmpty(reviewed), "issues": issues}
	if note == "" {
		note = "Done."
	}
	out["messages"] = append(messagesOf(m), message("user", request, requestAt), message("assistant", note, at))
	return out
}

// MetaAfterReview: one chapter reviewed — its findings, and the last one
// sums up.
func MetaAfterReview(m Meta, seq int, found []string, count, total int, last bool, at string) Meta {
	review := reviewOf(m)
	out := copyMeta(m)
	// [...new Set([...reviewed, seq])]: duplicates go, first one kept.
	var reviewed []any
	seen := map[any]bool{}
	for _, n := range append(append([]any(nil), review["reviewed"].([]any)...), float64(seq)) {
		switch n.(type) {
		case map[string]any, []any:
			reviewed = append(reviewed, n)
			continue
		}
		if !seen[n] {
			seen[n] = true
			reviewed = append(reviewed, n)
		}
	}
	// (a, b) => a - b: a string of digits counts as its number.
	sort.SliceStable(reviewed, func(i, j int) bool {
		a, aok := asNumber(reviewed[i])
		b, bok := asNumber(reviewed[j])
		return aok && bok && a < b
	})
	issues := copyMeta(review["issues"].(map[string]any))
	issues[strconv.Itoa(seq)] = strs(found)
	out["review"] = map[string]any{"reviewed": reviewed, "issues": issues}
	if last {
		text := fmt.Sprintf("Reviewed %d chapter(s) against the sources: nothing to fix.", count)
		if total > 0 {
			text = fmt.Sprintf("Reviewed %d chapter(s) against the sources: %d finding(s), listed with the checks.", count, total)
		}
		out["messages"] = append(messagesOf(m), message("assistant", text, at))
	}
	return out
}

func orEmpty(list []any) []any {
	if list == nil {
		return []any{}
	}
	return list
}

// jsNumber is Number(s) for an object key: blank is 0, junk is NaN (false).
func jsNumber(s string) (float64, bool) {
	t := jsstr.Trim(s)
	if t == "" {
		return 0, true
	}
	f, err := strconv.ParseFloat(t, 64)
	return f, err == nil
}

func asNumber(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, true
	case string:
		return jsNumber(x)
	}
	return 0, false
}
