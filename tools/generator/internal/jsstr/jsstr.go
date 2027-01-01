// Package jsstr is the handful of JavaScript string rules the ports of the
// app's TypeScript must follow to give the same answers: lengths and slices
// count UTF-16 code units, \s and trim() know Unicode spaces, and numbers
// print as String() and toLocaleString("en-US") print them.
package jsstr

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Space is JavaScript's \s as a regexp class body (RE2's \s matches less).
const Space = `\t\n\v\f\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`

// Spaces is one or more of them, as /\s+/.
var Spaces = regexp.MustCompile(`[` + Space + `]+`)

const trimSet = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

// Trim is String.prototype.trim.
func Trim(s string) string { return strings.Trim(s, trimSet) }

// IsSpace reports whether r matches JavaScript's \s.
func IsSpace(r rune) bool { return r <= 0xffff && strings.ContainsRune(trimSet, r) }

// Len is s.length.
func Len(s string) int {
	n := 0
	for _, r := range s {
		n++
		if r > 0xffff {
			n++
		}
	}
	return n
}

// Units is the UTF-16 offset of byte offset i of s.
func Units(s string, i int) int { return Len(s[:i]) }

// Slice is s.slice(from, to) for 0 <= from, with to clamped to the length. A
// cut through a surrogate pair, which JavaScript would leave half of, keeps
// neither half.
func Slice(s string, from, to int) string {
	if from < 0 {
		from = 0
	}
	start, end := -1, len(s)
	units := 0
	for i, r := range s {
		w := 1
		if r > 0xffff {
			w = 2
		}
		if start < 0 && units >= from {
			start = i
		}
		if units+w > to {
			end = i
			break
		}
		units += w
	}
	if start < 0 {
		return ""
	}
	if end < start {
		return ""
	}
	return s[start:end]
}

// Cut is s.slice(0, n).
func Cut(s string, n int) string { return Slice(s, 0, n) }

// Number is String(n) for a finite number.
func Number(f float64) string {
	if f == float64(int64(f)) && f < 1e21 && f > -1e21 {
		return strconv.FormatInt(int64(f), 10)
	}
	abs := f
	if abs < 0 {
		abs = -abs
	}
	if abs >= 1e21 || abs < 1e-6 {
		s := strconv.FormatFloat(f, 'e', -1, 64)
		// Go writes 1e+21 as 1e+21 and 1e-07 as 1e-07; JavaScript drops the 0.
		if i := strings.Index(s, "e"); i >= 0 {
			exp := s[i+2:]
			exp = strings.TrimLeft(exp, "0")
			if exp == "" {
				exp = "0"
			}
			s = s[:i+2] + exp
		}
		return s
	}
	return strconv.FormatFloat(f, 'f', -1, 64)
}

// Grouped is n.toLocaleString("en-US") for an integer: 12000 → "12,000".
func Grouped(n int) string {
	s := strconv.Itoa(n)
	neg := strings.HasPrefix(s, "-")
	if neg {
		s = s[1:]
	}
	var b strings.Builder
	for i, c := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(c)
	}
	if neg {
		return "-" + b.String()
	}
	return b.String()
}

// ReplaceFirst is s.replace(re, repl) for a regexp without the g flag:
// only the first match is replaced ($1-style references expand).
func ReplaceFirst(re *regexp.Regexp, s, repl string) string {
	loc := re.FindStringSubmatchIndex(s)
	if loc == nil {
		return s
	}
	var dst []byte
	dst = re.ExpandString(dst, repl, s, loc)
	return s[:loc[0]] + string(dst) + s[loc[1]:]
}

// String is String(v) for a value decoded from JSON.
func String(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case float64:
		return Number(x)
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			if e != nil {
				parts[i] = String(e)
			}
		}
		return strings.Join(parts, ",")
	case map[string]any:
		return "[object Object]"
	}
	return fmt.Sprint(v)
}
