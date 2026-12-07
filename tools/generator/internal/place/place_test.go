package place

import (
	"encoding/json"
	"slices"
	"testing"

	"notecom/generator/internal/parity"
)

func TestParityWithTypeScript(t *testing.T) {
	d := parity.Load().Place
	for _, c := range d.Cases {
		t.Run(c.Name, func(t *testing.T) {
			parsed, ok := Parse(c.Reply)
			if ok != (string(c.Parsed) != "null") {
				t.Fatalf("Parse ok=%v, want %s", ok, c.Parsed)
			}
			if !ok {
				return
			}
			var want, got any
			_ = json.Unmarshal(c.Parsed, &want)
			raw, _ := json.Marshal(parsed)
			_ = json.Unmarshal(raw, &got)
			if !jsonEqual(got, want) {
				t.Errorf("Parse\n got %s\nwant %s", raw, c.Parsed)
			}
			html, errs := Pictures(d.Lesson, parsed, d.Offered)
			if !slices.Equal(errs, nonNil(c.Errors)) {
				t.Errorf("errors\n got %q\nwant %q", errs, c.Errors)
			}
			if c.HTML != nil && html != *c.HTML {
				t.Errorf("html\n got %q\nwant %q", html, *c.HTML)
			}
		})
	}
	if got := Line(Image{Name: "slide-07-1.png", Slide: 7, Width: 640, Height: 480}); got != d.Line {
		t.Errorf("Line %q, want %q", got, d.Line)
	}
	if Ask != d.Ask {
		t.Errorf("Ask %q, want %q", Ask, d.Ask)
	}
	problems := []string{"p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"}
	long := ""
	for i := 0; i < 250; i++ {
		long += "q"
	}
	if got := Fix(append(problems, long)); got != d.Fix {
		t.Errorf("Fix\n got %q\nwant %q", got, d.Fix)
	}
}

func jsonEqual(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

func nonNil(s []string) []string {
	if len(s) == 0 {
		return nil
	}
	return s
}
