package contract

import (
	"slices"
	"testing"

	"notecom/generator/internal/parity"
)

func TestSheetParityWithTypeScript(t *testing.T) {
	d := parity.Load()
	for _, c := range d.Sheet.Contract {
		t.Run(c.Name, func(t *testing.T) {
			if got := CheckSheet(c.Input, c.From, c.To, c.Source); !slices.Equal(got, nonNil(c.Check)) {
				t.Errorf("CheckSheet\n got %q\nwant %q", got, c.Check)
			}
			if got := SheetMarkupIssues(c.Input); !slices.Equal(got, nonNil(c.Markup)) {
				t.Errorf("SheetMarkupIssues\n got %q\nwant %q", got, c.Markup)
			}
			tags, ok := ScanTags(c.Input)
			if ok != (c.Tags != nil) || len(tags) != len(c.Tags) {
				t.Fatalf("ScanTags: %d tags (%v), want %d", len(tags), ok, len(c.Tags))
			}
			for i, tag := range tags {
				want := c.Tags[i]
				if tag.Name != want.Name || len(tag.Attrs) != len(want.Attrs) {
					t.Fatalf("tag %d: %+v, want %+v", i, tag, want)
				}
				for j, a := range tag.Attrs {
					if a.Name != want.Attrs[j].Name || a.Value != want.Attrs[j].Value {
						t.Errorf("tag %d attr %d: %+v, want %+v", i, j, a, want.Attrs[j])
					}
				}
			}
		})
	}
	for _, r := range d.Sheet.Replies {
		got, ok := ExtractSheet(r.Reply)
		if ok != (r.Extract != nil) || (ok && got != *r.Extract) {
			t.Errorf("%s: ExtractSheet %q (%v), want %v", r.Name, got, ok, r.Extract)
		}
	}
	for _, c := range d.Place.Checks {
		if got := CheckLesson(c.HTML); !slices.Equal(got, nonNil(c.None)) {
			t.Errorf("CheckLesson\n got %q\nwant %q", got, c.None)
		}
		if got := CheckLessonWith(c.HTML, c.Offered); !slices.Equal(got, nonNil(c.With)) {
			t.Errorf("CheckLessonWith\n got %q\nwant %q", got, c.With)
		}
	}
}
