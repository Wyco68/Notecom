package media

import (
	"crypto/sha256"
	"encoding/hex"
	"testing"

	"notecom/generator/internal/parity"
)

func TestParityWithTypeScript(t *testing.T) {
	for _, u := range parity.Load().Uploads {
		t.Run(u.Name, func(t *testing.T) {
			got := Extract(u.Name, u.Data)
			if len(got) != len(u.Images) {
				t.Fatalf("%d pictures, want %d: %+v", len(got), len(u.Images), names(got))
			}
			for i, img := range got {
				want := u.Images[i]
				sum := sha256.Sum256(img.Data)
				if img.Name != want.Name || img.Slide != want.Slide || img.Width != want.Width || img.Height != want.Height ||
					img.Mime != want.Mime || hex.EncodeToString(sum[:]) != want.SHA256 {
					t.Errorf("picture %d: %s slide %d %dx%d %s, want %+v", i, img.Name, img.Slide, img.Width, img.Height, img.Mime, want)
				}
				if img.File() != want.SHA256+"."+Exts[want.Mime] {
					t.Errorf("File %s", img.File())
				}
			}
		})
	}
}

func names(list []Image) []string {
	out := make([]string, len(list))
	for i, img := range list {
		out[i] = img.Name
	}
	return out
}
