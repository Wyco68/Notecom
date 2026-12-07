package prompt

import (
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"runtime"
	"testing"

	"notecom/generator/internal/parity"
)

func TestPromptsMatchTheApp(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	root := filepath.Join(filepath.Dir(file), "..", "..", "..", "..")
	b := New(filepath.Join(root, "docs"), filepath.Join(root, ".claude", "commands"))
	want := parity.Load().Prompts
	for _, kind := range Kinds {
		s, err := b.System(kind)
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256([]byte(s))
		if got := hex.EncodeToString(sum[:]); got != want[kind] {
			t.Errorf("%s prompt differs from lib/generate/template.ts", kind)
		}
	}
}
