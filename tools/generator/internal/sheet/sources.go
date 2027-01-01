// Package sheet is the pure half of a cheatsheet step, ported from the app's
// TypeScript: lib/sheet/sources.ts (checking a sheet against its sources),
// the parts of lib/sheet/layout.ts a step needs, and lib/sheet/sections.ts
// (sections, checks, source files, prompts and meta changes). Held to the
// TypeScript by testdata/parity.json.
package sheet

import (
	"fmt"
	"regexp"
	"strings"

	"notecom/generator/internal/jsstr"
)

// ChapterSource is one chapter file's text, tags removed.
type ChapterSource struct {
	Seq  int
	Text string
}

var (
	scriptStyleRE = regexp.MustCompile(`(?is)<script\b.*?</script>|<style\b.*?</style>`)
	imgAltRE      = regexp.MustCompile(`(?i)<img\b[^>]*\balt="([^"]*)"[^>]*>`)
	tagRE         = regexp.MustCompile(`<[^>]+>`)
	numberRE      = regexp.MustCompile(`\d+(?:[.:/]\d+)*`)
	headInnerRE   = regexp.MustCompile(`(?s)<h2[^>]*>(.*?)</h2>`)
	headNumberRE  = regexp.MustCompile(`<h2[^>]*>[` + jsstr.Space + `]*\d+\.`)
	leadNumberRE  = regexp.MustCompile(`^(\d+)\.`)
)

// PlainText is a source file's text: tags gone, a picture's alt kept (a fact
// read off a picture is as sourced as one in the text), entities decoded,
// whitespace collapsed.
func PlainText(html string) string {
	s := scriptStyleRE.ReplaceAllString(html, " ")
	s = imgAltRE.ReplaceAllString(s, " $1 ")
	s = tagRE.ReplaceAllString(s, " ")
	// One pass per entity, in the TypeScript's order: "&amp;lt;" stays "&lt;".
	for _, e := range [][2]string{{"&nbsp;", " "}, {"&amp;", "&"}, {"&lt;", "<"}, {"&gt;", ">"}, {"&quot;", `"`}, {"&#39;", "'"}} {
		s = strings.ReplaceAll(s, e[0], e[1])
	}
	return jsstr.Spaces.ReplaceAllString(s, " ")
}

// NumberTokens is every digit run with its separators: 300, 802.1,
// 0200.3333.3333, 10:30, 2/3 — in first-seen order.
func NumberTokens(text string) []string {
	// Thousands separators are a writing choice, not a different number.
	t := replaceThousands(text)
	var out []string
	seen := map[string]bool{}
	for _, m := range numberRE.FindAllString(t, -1) {
		if !seen[m] {
			seen[m] = true
			out = append(out, m)
		}
	}
	return out
}

// replaceThousands is one left-to-right pass of /(\d),(?=\d{3}\b)/g.
func replaceThousands(t string) string {
	var b strings.Builder
	last := 0
	for i := 0; i+1 < len(t); i++ {
		if t[i] != ',' || i == 0 || !isDigit(t[i-1]) {
			continue
		}
		j := i + 1
		if j+3 > len(t) || !isDigit(t[j]) || !isDigit(t[j+1]) || !isDigit(t[j+2]) {
			continue
		}
		if j+3 < len(t) && isWord(t[j+3]) {
			continue
		}
		b.WriteString(t[last:i])
		last = i + 1
	}
	if last == 0 {
		return t
	}
	b.WriteString(t[last:])
	return b.String()
}

func isDigit(c byte) bool { return c >= '0' && c <= '9' }
func isWord(c byte) bool {
	return isDigit(c) || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '_'
}

// SourceIssues checks a sheet against its chapters: every chapter has a
// section, and every number on it is in the notes. Without other sources a
// stray number is a hard failure; with them only a hint for the review.
func SourceIssues(sheetHTML string, chapters []ChapterSource, hasExtras bool, extraTexts []string) (hard, unverified []string) {
	covered := map[int]bool{}
	for _, m := range headInnerRE.FindAllStringSubmatch(sheetHTML, -1) {
		h := jsstr.Trim(PlainText(m[1]))
		if n := leadNumberRE.FindStringSubmatch(h); n != nil {
			covered[atoi(n[1])] = true
		}
	}
	var missing []string
	for _, c := range chapters {
		if !covered[c.Seq] {
			missing = append(missing, fmt.Sprint(c.Seq))
		}
	}
	if len(missing) > 0 {
		hard = append(hard, fmt.Sprintf("chapter(s) %s have no <h2> on the sheet — every chapter in the range needs its own section", strings.Join(missing, ", ")))
	}

	known := map[string]bool{}
	for _, c := range chapters {
		for _, n := range NumberTokens(c.Text) {
			known[n] = true
		}
	}
	for _, t := range extraTexts {
		for _, n := range NumberTokens(t) {
			known[n] = true
		}
	}
	// The chapter number that opens each heading is the app's numbering, not a fact.
	body := headNumberRE.ReplaceAllString(sheetHTML, "<h2>")
	var strays []string
	for _, n := range NumberTokens(PlainText(body)) {
		if !known[n] {
			strays = append(strays, n)
		}
	}
	if len(strays) == 0 {
		return hard, nil
	}
	if hasExtras {
		return hard, strays
	}
	hard = append(hard, fmt.Sprintf("numbers not found anywhere in the chapter notes: %s — check each against the notes and correct or remove it",
		strings.Join(strays[:min(30, len(strays))], ", ")))
	return hard, nil
}

func atoi(s string) int {
	n := 0
	for _, c := range []byte(s) {
		if n > 1e9 {
			return n
		}
		n = n*10 + int(c-'0')
	}
	return n
}
