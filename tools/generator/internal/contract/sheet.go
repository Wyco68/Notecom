package contract

// The cheatsheet half of lib/generate/validate.ts: rules from
// docs/cheatsheet-guidelines.md. A sheet is a flat fragment the app wraps in
// its own page, so beyond the wording rules the check is about what may not
// reach that page: no script, no style, no link, no handler.

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"notecom/generator/internal/jsstr"
)

var sheetTags = set("h2", "h3", "p", "ul", "ol", "li",
	"table", "thead", "tbody", "tr", "th", "td",
	"pre", "code", "b", "strong", "i", "em", "sup", "sub", "span", "br",
	"div", "hr",
	"svg", "g", "rect", "line", "path", "polyline", "polygon", "circle", "ellipse", "text", "tspan",
	"img")

var sheetAttrs = set("class", "colspan", "rowspan", "start", "src", "alt",
	"viewbox", "x", "y", "x1", "y1", "x2", "y2", "dx", "dy", "width", "height",
	"cx", "cy", "r", "rx", "ry", "d", "points", "transform", "text-anchor", "xmlns")

var sheetClasses = set("ex", "warn", "key", "f", "c", "d", "box-b", "box-g", "box-y", "box-r", "box-w",
	"box", "cmp", "bt", "box-warn", "box-key", "box-ex", "box-pink", "box-yellow", "box-q")

// In the TypeScript's order, which its message lists them in.
var boxClasses = []string{"box", "cmp", "box-warn", "box-key", "box-ex", "box-pink", "box-yellow", "box-q"}

type banned struct {
	re     *regexp.Regexp
	what   string
	source bool // gives way when the chapters themselves use the word
}

var sheetBanned = []banned{
	{regexp.MustCompile(`[–—]`), "em or en dash", false},
	{regexp.MustCompile(`(?i)\bexams?\b`), `"exam"`, false},
	{regexp.MustCompile(`(?i)\bquiz(zes)?\b`), `"quiz"`, false},
	{regexp.MustCompile(`(?i)\bassignments?\b`), `"assignment"`, true},
	{regexp.MustCompile(`(?i)\btraps?\b`), `"trap"`, true},
	{regexp.MustCompile(`(?i)\btip:`), `"tip:"`, false},
	{regexp.MustCompile(`(?i)\bQ&(amp;)?A\b`), `"Q&A"`, false},
	{regexp.MustCompile(`(?i)\bnote that\b`), `"note that"`, false},
	{regexp.MustCompile(`(?i)\b(key idea|summary|takeaway|ask|mistake|pro tip):`), "a label such as Key idea:, Summary:, Ask:, Mistake:", false},
	{regexp.MustCompile(`(?i)\b(this section|in summary|worth noting|let's)\b`), "assistant phrasing", false},
	{regexp.MustCompile(`(?i)\b(crucial|key role|vital role|delve|leverage|robust|seamless(ly)?)\b`), "assistant phrasing", true},
	{regexp.MustCompile(`(?i)\bredrawn\b`), `"redrawn"`, false},
}

var (
	h2StartRE   = regexp.MustCompile(`<h2[` + jsstr.Space + `>]`)
	h2InnerRE   = regexp.MustCompile(`(?s)<h2[^>]*>(.*?)</h2>`)
	chapterNoRE = regexp.MustCompile(`^(\d+)\.`)
)

// ExtractSheet is the fragment out of a reply: from the first <h2> to the
// last closing tag.
func ExtractSheet(reply string) (string, bool) {
	loc := h2StartRE.FindStringIndex(reply)
	if loc == nil {
		return "", false
	}
	tail := reply[loc[0]:]
	end := strings.LastIndex(tail, "</")
	if end < 0 {
		return "", false
	}
	closeAt := strings.Index(tail[end:], ">")
	if closeAt < 0 {
		return "", false
	}
	return jsstr.Trim(tail[:end+closeAt+1]), true
}

// Attr is one attribute of a scanned tag.
type Attr struct{ Name, Value string }

// Tag is an opening tag with its attributes.
type Tag struct {
	Name  string
	Attrs []Attr
}

func asciiLetter(r rune) bool { return r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' }

// ScanTags is every opening tag in html with its attributes, split the way a
// browser's tokenizer splits them — "/" separates attributes as whitespace
// does, so <iframe/src=...> is an iframe with a src. Comments, doctypes and
// processing instructions are refused outright (false), as is an
// unterminated tag.
func ScanTags(html string) ([]Tag, bool) {
	if strings.ContainsRune(html, 0) {
		return nil, false
	}
	s := []rune(html)
	n := len(s)
	at := func(i int) rune {
		if i < n {
			return s[i]
		}
		return -1
	}
	var tags []Tag
	i := 0
	for {
		for i < n && s[i] != '<' {
			i++
		}
		if i >= n {
			return tags, true
		}
		next := at(i + 1)
		if next == '!' || next == '?' {
			return nil, false
		}
		closing := next == '/'
		nameStart := i + 1
		if closing {
			nameStart = i + 2
		}
		if !asciiLetter(at(nameStart)) {
			// A bare "<" in text: the tokenizer reads it as text too.
			i++
			continue
		}
		j := nameStart
		for j < n && !jsstr.IsSpace(s[j]) && s[j] != '/' && s[j] != '>' {
			j++
		}
		tag := Tag{Name: strings.ToLower(string(s[nameStart:j]))}
		for {
			for j < n && (jsstr.IsSpace(s[j]) || s[j] == '/') {
				j++
			}
			if j >= n {
				return nil, false
			}
			if s[j] == '>' {
				break
			}
			k := j
			for k < n && !jsstr.IsSpace(s[k]) && s[k] != '/' && s[k] != '>' && s[k] != '=' {
				k++
			}
			// The tokenizer takes a leading "=" into the name; so do we.
			if k == j {
				k++
			}
			name := strings.ToLower(string(s[j:k]))
			value := ""
			j = k
			for j < n && jsstr.IsSpace(s[j]) {
				j++
			}
			if at(j) == '=' {
				j++
				for j < n && jsstr.IsSpace(s[j]) {
					j++
				}
				if q := at(j); q == '"' || q == '\'' {
					end := -1
					for m := j + 1; m < n; m++ {
						if s[m] == q {
							end = m
							break
						}
					}
					if end < 0 {
						return nil, false
					}
					value = string(s[j+1 : end])
					j = end + 1
				} else {
					k = j
					for k < n && !jsstr.IsSpace(s[k]) && s[k] != '>' {
						k++
					}
					value = string(s[j:k])
					j = k
				}
			}
			if !closing {
				tag.Attrs = append(tag.Attrs, Attr{name, value})
			}
		}
		if !closing {
			tags = append(tags, tag)
		}
		i = j + 1
	}
}

// ordered is an insertion-ordered set, as a JavaScript Set iterates.
type ordered struct {
	list []string
	seen map[string]bool
}

func (o *ordered) add(s string) {
	if o.seen == nil {
		o.seen = map[string]bool{}
	}
	if !o.seen[s] {
		o.seen[s] = true
		o.list = append(o.list, s)
	}
}

func markupIssues(html string, tags []Tag, ok bool, contract string) []string {
	if !ok {
		return []string{"markup the tokenizer refuses: a comment, doctype or unterminated tag"}
	}
	var badTags, badAttrs, badClasses ordered
	for _, t := range tags {
		if !sheetTags[t.Name] {
			badTags.add(t.Name)
		}
		for _, a := range t.Attrs {
			if !sheetAttrs[a.Name] {
				badAttrs.add(a.Name)
			}
			if a.Name == "class" {
				for _, c := range jsstr.Spaces.Split(a.Value, -1) {
					if c != "" && !sheetClasses[c] {
						badClasses.add(c)
					}
				}
			}
		}
	}
	var errs []string
	for _, t := range badTags.list {
		errs = append(errs, fmt.Sprintf("disallowed tag <%s> — not in the %s allowlist", t, contract))
	}
	// A picture loads only from the app's own picture path, and src/alt mean
	// nothing anywhere else.
	for _, t := range tags {
		var src *Attr
		hasSrc, hasAlt := false, false
		for i := range t.Attrs {
			switch t.Attrs[i].Name {
			case "src":
				if src == nil {
					src = &t.Attrs[i]
				}
				hasSrc = true
			case "alt":
				hasAlt = true
			}
		}
		if t.Name == "img" && (src == nil || !MediaSrc.MatchString(src.Value)) {
			value := ""
			if src != nil {
				value = src.Value
			}
			errs = append(errs, fmt.Sprintf(`<img src="%s"> — a picture's src is the /api/media/... path its lesson uses, copied exactly`, jsstr.Cut(value, 60)))
		} else if t.Name != "img" && (hasSrc || hasAlt) {
			if hasSrc {
				badAttrs.add("src")
			} else {
				badAttrs.add("alt")
			}
		}
	}
	if len(badAttrs.list) > 0 {
		errs = append(errs, "disallowed attribute(s): "+strings.Join(badAttrs.list, ", "))
	}
	if len(badClasses.list) > 0 {
		errs = append(errs, "unknown class(es): "+strings.Join(badClasses.list, ", "))
	}
	return errs
}

// SheetMarkupIssues is the part of the sheet contract that guards the page
// rather than the wording: allowlisted tags, attributes and classes, and a
// <div> only as one of the boxes. A reply that fails this is never saved.
func SheetMarkupIssues(html string) []string {
	tags, ok := ScanTags(html)
	errs := markupIssues(html, tags, ok, "cheatsheet-guidelines")
	for _, t := range tags {
		if t.Name != "div" {
			continue
		}
		boxed := false
		for _, a := range t.Attrs {
			if a.Name != "class" {
				continue
			}
			for _, c := range jsstr.Spaces.Split(a.Value, -1) {
				for _, b := range boxClasses {
					if c == b {
						boxed = true
					}
				}
			}
		}
		if !boxed {
			errs = append(errs, "a <div> without a box class — a div is only ever one of: "+strings.Join(boxClasses, ", "))
			break
		}
	}
	return errs
}

// CheckSheet is the whole sheet contract for chapters from..to. sourceText
// is the chapters' plain text, for the wording rules a source term may
// override.
func CheckSheet(html string, from, to int, sourceText string) []string {
	errs := SheetMarkupIssues(html)

	var heads []string
	for _, m := range h2InnerRE.FindAllStringSubmatch(html, -1) {
		heads = append(heads, jsstr.Trim(anyTagRE.ReplaceAllString(m[1], "")))
	}
	if len(heads) == 0 {
		errs = append(errs, "no <h2> — every chapter opens with a numbered <h2>")
	}
	for _, h := range heads {
		n := 0.0
		if m := chapterNoRE.FindStringSubmatch(h); m != nil {
			n, _ = strconv.ParseFloat(m[1], 64)
		}
		switch {
		case n == 0:
			errs = append(errs, fmt.Sprintf(`<h2> "%s" does not start with its chapter number, like "3. Title"`, jsstr.Cut(h, 60)))
		case n < float64(from) || n > float64(to):
			errs = append(errs, fmt.Sprintf(`<h2> "%s" is outside chapters %d-%d`, jsstr.Cut(h, 60), from, to))
		}
	}

	text := anyTagRE.ReplaceAllString(html, " ")
	for _, b := range sheetBanned {
		loc := b.re.FindStringIndex(text)
		if loc == nil || (b.source && b.re.MatchString(sourceText)) {
			continue
		}
		start, end := jsstr.Units(text, loc[0]), jsstr.Units(text, loc[1])
		at := jsstr.Trim(jsstr.Spaces.ReplaceAllString(jsstr.Slice(text, max(0, start-30), end+30), " "))
		errs = append(errs, fmt.Sprintf(`banned wording (%s): "...%s..."`, b.what, at))
	}
	return errs
}
