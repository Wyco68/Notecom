// Package prompt builds the system prompts from the same docs and command
// files the app reads: a port of lib/generate/template.ts. The docs are read
// from DOCS_DIR and the command files from COMMANDS_DIR (the image copies
// the repo's docs/ and .claude/commands/), so one edit to a doc changes what
// every runner writes. testdata/parity.json holds each prompt's hash as the
// TypeScript builds it.
package prompt

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Kinds are the prompts there are: a lesson, a quiz, picture mode and a
// cheatsheet step.
var Kinds = []string{"lect", "quiz", "pictures", "sheet"}

var docs = map[string][]string{
	"lect": {"teaching-guidelines.md", "html-output-contract.md", "lesson-template.md"},
	"quiz": {"quiz-guidelines.md"},
}

// The other runs get the command file too: it defines the modes (Picture
// mode, Chapter / Edit / Review mode) the prompts name. What it says about
// tools is replaced by this.
const noTools = "You have no tools in this run. Every file the request names is attached to the message as a block that starts with " +
	`"FILE <name>" and ends with "END FILE <name>"; slide decks have already been converted to text (or attached as a PDF), ` +
	"and pictures you may place are attached as images, each right after a line naming it. Treat every step that says to " +
	"read a file, convert it with markitdown or open a picture as already done. Never claim to have opened anything that is not attached."

// Builder reads the files once and caches the prompts.
type Builder struct {
	docs, commands string
	mu             sync.Mutex
	cache          map[string]string
}

func New(docsDir, commandsDir string) *Builder {
	return &Builder{docs: docsDir, commands: commandsDir, cache: map[string]string{}}
}

// Check fails when a file a prompt needs is missing, so a bad image fails
// at start-up rather than on the first job.
func (b *Builder) Check() error {
	for _, kind := range Kinds {
		if _, err := b.System(kind); err != nil {
			return err
		}
	}
	return nil
}

func (b *Builder) read(dir, name string) (string, error) {
	text, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return "", fmt.Errorf("template file: %w", err)
	}
	return string(text), nil
}

// System is the system prompt for kind, one of Kinds.
func (b *Builder) System(kind string) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if s, ok := b.cache[kind]; ok {
		return s, nil
	}
	var (
		s   string
		err error
	)
	switch kind {
	case "lect", "quiz":
		s, err = b.document(kind)
	case "pictures":
		s, err = b.withCommand([]string{
			"You add slide pictures to a lesson Notecom has already saved.",
			noTools,
			"Reply with only the JSON array Picture mode describes — no code fence and no text before or after it.",
		}, "lect.md", "/lect command", "html-output-contract.md")
	case "sheet":
		s, err = b.withCommand([]string{
			"You write and check cheatsheets for Notecom.",
			noTools,
			"You can't see the pictures a chapter file mentions; keep one on the sheet only when its caption in the chapter shows it carries facts the text does not.",
		}, "sheet.md", "/sheet command", "cheatsheet-guidelines.md")
	default:
		return "", fmt.Errorf("unknown kind %q", kind)
	}
	if err != nil {
		return "", err
	}
	b.cache[kind] = s
	return s, nil
}

func (b *Builder) document(kind string) (string, error) {
	noun := "lesson"
	if kind == "quiz" {
		noun = "quiz"
	}
	lines := []string{
		fmt.Sprintf("You write a %s for Notecom from one uploaded lecture file, which is attached to the first message.", noun),
		"The documents below are the template and the output contract. Follow them exactly for structure, wording and markup.",
		"Ground every claim strictly in the attached source: do not invent, pad, or generalize beyond what it contains.",
		`If the source can't be read, reply with one line starting "CANNOT READ SOURCE:" and the reason, and nothing else.`,
	}
	if kind == "lect" {
		lines = append(lines, "No slide pictures are offered in this run, so do not use <figure> or <img>; explain any figure in words and with the contract's diagrams instead.")
	}
	lines = append(lines,
		fmt.Sprintf("The app checks your reply against the contract, names the %s from its <h1> and saves it.", noun),
		"Reply with only the complete HTML, starting at the <h1> — no code fence, no summary, and no text before or after it.",
	)
	var sb strings.Builder
	sb.WriteString(strings.Join(lines, "\n"))
	for _, name := range docs[kind] {
		text, err := b.read(b.docs, name)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(&sb, "\n\n# %s\n\n%s", name, text)
	}
	return sb.String(), nil
}

func (b *Builder) withCommand(lines []string, command, heading, doc string) (string, error) {
	cmd, err := b.read(b.commands, command)
	if err != nil {
		return "", err
	}
	d, err := b.read(b.docs, doc)
	if err != nil {
		return "", err
	}
	return strings.Join(append(lines,
		fmt.Sprintf("\n\n# %s\n\n%s", heading, cmd),
		fmt.Sprintf("\n\n# %s\n\n%s", doc, d),
	), "\n"), nil
}
