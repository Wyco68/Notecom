// Package place puts slide pictures into a lesson that is already saved: a
// port of lib/generate/place.ts, held to it by testdata/parity.json.
//
// The run replies with placements only — which picture goes where, with its
// alt text and caption — and this puts them into the stored HTML. An anchor
// is a sentence copied from the lesson; the picture goes right after the
// block (paragraph, list, table, ...) that holds it. A placement may instead
// name the sentence it makes obsolete, which is taken out.
package place

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"notecom/generator/internal/jsstr"
)

// Placement is one picture's place.
type Placement struct {
	Picture  string  `json:"picture"`
	After    *string `json:"after,omitempty"`
	Replaces *string `json:"replaces,omitempty"`
	Alt      string  `json:"alt"`
	Caption  string  `json:"caption"`
}

// Parse is the JSON array out of the reply; false when there is none.
func Parse(reply string) ([]Placement, bool) {
	start := strings.Index(reply, "[")
	end := strings.LastIndex(reply, "]")
	if start < 0 || end < start {
		return nil, false
	}
	var parsed any
	if json.Unmarshal([]byte(reply[start:end+1]), &parsed) != nil {
		return nil, false
	}
	list, ok := parsed.([]any)
	if !ok {
		return nil, false
	}
	out := make([]Placement, len(list))
	for i, item := range list {
		m, _ := item.(map[string]any)
		str := func(k string) string {
			if v, ok := m[k]; ok && v != nil {
				return jsstr.String(v)
			}
			return ""
		}
		opt := func(k string) *string {
			if v, ok := m[k].(string); ok {
				return &v
			}
			return nil
		}
		out[i] = Placement{Picture: str("picture"), After: opt("after"), Replaces: opt("replaces"), Alt: str("alt"), Caption: str("caption")}
	}
	return out, true
}

type block struct {
	start, end int
	tag        string
}

var (
	tagRE   = regexp.MustCompile(`<(/?)([a-zA-Z][a-zA-Z0-9]*)[^>]*>`)
	anyTag  = regexp.MustCompile(`<[^>]+>`)
	voidTag = map[string]bool{"img": true, "br": true, "hr": true}
)

// blocks is the fragment's top-level elements, in order.
func blocks(html string) []block {
	var out []block
	depth := 0
	var open *block
	for _, m := range tagRE.FindAllStringSubmatchIndex(html, -1) {
		tag := strings.ToLower(html[m[4]:m[5]])
		if voidTag[tag] {
			continue
		}
		if m[3] == m[2] {
			if depth == 0 {
				open = &block{start: m[0], end: -1, tag: tag}
			}
			depth++
		} else {
			depth--
			if depth == 0 && open != nil {
				open.end = m[1]
				out = append(out, *open)
				open = nil
			}
		}
	}
	return out
}

func plain(html string) string {
	s := anyTag.ReplaceAllString(html, " ")
	for _, e := range [][2]string{{"&nbsp;", " "}, {"&amp;", "&"}, {"&lt;", "<"}, {"&gt;", ">"}, {"&quot;", `"`}, {"&#39;", "'"}} {
		s = strings.ReplaceAll(s, e[0], e[1])
	}
	return strings.ToLower(jsstr.Trim(jsstr.Spaces.ReplaceAllString(s, " ")))
}

var (
	escText = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")
	escAttr = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;")
)

type edit struct {
	at, to int
	text   string
	n      int
}

// Pictures applies the placements to html. Every problem is reported rather
// than skipped, so the run can fix its list; the HTML is only meaningful
// when there are none.
func Pictures(html string, placements []Placement, offered []string) (string, []string) {
	isOffered := map[string]bool{}
	for _, o := range offered {
		isOffered[o] = true
	}
	var errs []string
	var edits []edit
	cutBlocks := map[int]bool{}
	list := blocks(html)
	texts := make([]string, len(list))
	for i, b := range list {
		texts[i] = plain(html[b.start:b.end])
	}
	find := func(sentence string) int {
		want := plain(sentence)
		if jsstr.Len(want) < 12 {
			return -1
		}
		for i, t := range texts {
			if strings.Contains(t, want) {
				return i
			}
		}
		return -1
	}

	for _, p := range placements {
		label := `"` + p.Picture + `"`
		if !isOffered[p.Picture] {
			errs = append(errs, label+" is not one of the offered pictures")
		}
		if jsstr.Trim(p.Alt) == "" {
			errs = append(errs, label+" has no alt text")
		}
		if jsstr.Trim(p.Caption) == "" {
			errs = append(errs, label+" has no caption")
		}
		var anchor *string
		if p.Replaces != nil {
			anchor = p.Replaces
		} else {
			anchor = p.After
		}
		if anchor == nil || *anchor == "" {
			errs = append(errs, label+` has neither "after" nor "replaces"`)
			continue
		}
		i := find(*anchor)
		if i == -1 {
			errs = append(errs, fmt.Sprintf(`%s: the sentence "%s" is not in the lesson — copy it exactly`, label, jsstr.Cut(*anchor, 80)))
			continue
		}
		b := list[i]
		figure := fmt.Sprintf("\n<figure><img src=\"%s\" alt=\"%s\"><figcaption>%s</figcaption></figure>",
			escAttr.Replace(p.Picture), escAttr.Replace(jsstr.Trim(p.Alt)), escText.Replace(jsstr.Trim(p.Caption)))

		if p.Replaces != nil && *p.Replaces != "" {
			cut, ok := cutSentence(html[b.start:b.end], *p.Replaces)
			if !ok {
				errs = append(errs, fmt.Sprintf(`%s: could not take out "%s" — it must be one whole sentence of a paragraph or list item`, label, jsstr.Cut(*p.Replaces, 80)))
				continue
			}
			// Two cuts in one block would overlap; the run gets to pick.
			if cutBlocks[i] {
				errs = append(errs, label+`: another placement already takes a sentence out of the same block — use "after" for this one`)
				continue
			}
			cutBlocks[i] = true
			edits = append(edits, edit{at: b.start, to: b.end, text: cut + figure, n: len(edits)})
		} else {
			edits = append(edits, edit{at: b.end, to: b.end, text: figure, n: len(edits)})
		}
	}
	if len(errs) > 0 {
		return html, errs
	}

	// From the end backwards; pictures after the same block keep the run's order.
	sort.SliceStable(edits, func(i, j int) bool {
		a, b := edits[i], edits[j]
		if a.to != b.to {
			return a.to > b.to
		}
		if a.at != b.at {
			return a.at > b.at
		}
		return a.n > b.n
	})
	out := html
	for _, e := range edits {
		out = out[:e.at] + e.text + out[e.to:]
	}
	return out, nil
}

var (
	cuttable     = regexp.MustCompile(`^<(p|ul|ol)[` + jsstr.Space + `>]`)
	emptyItemRE  = regexp.MustCompile(`<li>[` + jsstr.Space + `]*</li>[` + jsstr.Space + `]*`)
	blankLinesRE = regexp.MustCompile(`\n[` + jsstr.Space + `]*\n`)
	pOpenRE      = regexp.MustCompile(`<p>[` + jsstr.Space + `]+`)
	pCloseRE     = regexp.MustCompile(`[` + jsstr.Space + `]+</p>`)
)

// cutSentence is block without the sentence; "" when nothing else was in it
// (the whole block goes), false when the sentence is not a clean piece of a
// <p> or a list.
func cutSentence(block, sentence string) (string, bool) {
	want := jsstr.Trim(sentence)
	if !cuttable.MatchString(block) {
		return "", false
	}
	at := strings.Index(block, want)
	if at < 0 {
		return "", false
	}
	out := block[:at] + block[at+len(want):]
	// Drop a list item, or the whole block, that is now empty.
	out = emptyItemRE.ReplaceAllString(out, "")
	if plain(out) == "" {
		return "", true
	}
	out = blankLinesRE.ReplaceAllString(out, "\n")
	out = jsstr.ReplaceFirst(pOpenRE, out, "<p>\n")
	out = jsstr.ReplaceFirst(pCloseRE, out, "\n</p>")
	return out, true
}

// --- what a run is asked ---------------------------------------------------

// Image describes a picture offered to the run.
type Image struct {
	Name          string
	Slide         int
	Width, Height int
}

// Line names a picture, right before the picture itself.
func Line(p Image) string {
	return fmt.Sprintf("Picture %s (slide %d, %d×%d)", p.Name, p.Slide, p.Width, p.Height)
}

const Ask = "Picture mode: add the slide pictures that teach to the saved lesson in lesson.html — do not rewrite it. " +
	"Follow the /lect command's Picture mode and its slide-picture rules exactly. Reply with only the JSON array of placements."

// Fix asks the run to correct its placements.
func Fix(problems []string) string {
	short := make([]string, 0, 10)
	for _, p := range problems[:min(10, len(problems))] {
		short = append(short, jsstr.Cut(p, 200))
	}
	return "The app couldn't apply those placements: " + strings.Join(short, "; ") + ". " +
		"Fix exactly these and reply with only the complete corrected JSON array of placements."
}
