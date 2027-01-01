// Package parity loads testdata/parity.json, written by
// testdata/parity.mjs from the app's own TypeScript, for the Go tests that
// must agree with it.
package parity

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
)

type Chunk struct {
	Idx          int    `json:"idx"`
	Topic        string `json:"topic"`
	Heading      string `json:"heading"`
	HeadingIndex int    `json:"heading_index"`
	Summary      string `json:"summary"`
	Keywords     string `json:"keywords"`
	Body         string `json:"body"`
	HTML         string `json:"html"`
}

type Case struct {
	Name        string   `json:"name"`
	Input       string   `json:"input"`
	CheckLesson []string `json:"checkLesson"`
	CheckNew    []string `json:"checkNewLesson"`
	CheckQuiz   []string `json:"checkQuiz"`
	ExtractHTML *string  `json:"extractHtml"`
	TitleOf     string   `json:"titleOf"`
	ChunkTitle  string   `json:"chunkTitle"`
	Chunks      []Chunk  `json:"chunks"`
}

// SheetContract is one fragment run through the sheet contract.
type SheetContract struct {
	Name   string   `json:"name"`
	Input  string   `json:"input"`
	From   int      `json:"from"`
	To     int      `json:"to"`
	Source string   `json:"source"`
	Check  []string `json:"check"`
	Markup []string `json:"markup"`
	Tags   []struct {
		Name  string `json:"name"`
		Attrs []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"attrs"`
	} `json:"tags"`
}

// Sheet is the cheatsheet half: the fixtures as JSON, each test decodes the
// part it replays.
type Sheet struct {
	Contract []SheetContract `json:"contract"`
	Replies  []struct {
		Name    string  `json:"name"`
		Reply   string  `json:"reply"`
		Extract *string `json:"extract"`
		Note    string  `json:"note"`
	} `json:"replies"`
	Plain    json.RawMessage `json:"plain"`
	Sources  json.RawMessage `json:"sources"`
	Sections json.RawMessage `json:"sections"`
	Checks   json.RawMessage `json:"checks"`
	Chapters json.RawMessage `json:"chapters"`
	Prompts  json.RawMessage `json:"prompts"`
	Issues   json.RawMessage `json:"issues"`
	Meta     json.RawMessage `json:"meta"`
}

// Place is picture mode: placements, the lesson they go in, the checks.
type Place struct {
	Lesson  string   `json:"lesson"`
	Offered []string `json:"offered"`
	Cases   []struct {
		Name   string          `json:"name"`
		Reply  string          `json:"reply"`
		Parsed json.RawMessage `json:"parsed"`
		HTML   *string         `json:"html"`
		Errors []string        `json:"errors"`
		Check  []string        `json:"check"`
	} `json:"cases"`
	Checks []struct {
		HTML    string   `json:"html"`
		Offered []string `json:"offered"`
		None    []string `json:"none"`
		With    []string `json:"with"`
	} `json:"checks"`
	Line string `json:"line"`
	Ask  string `json:"ask"`
	Fix  string `json:"fix"`
}

// Upload is one upload and the pictures the app pulls out of it.
type Upload struct {
	Name   string `json:"name"`
	Data   []byte `json:"data"`
	Images []struct {
		Name   string `json:"name"`
		Slide  int    `json:"slide"`
		Width  int    `json:"width"`
		Height int    `json:"height"`
		Mime   string `json:"mime"`
		SHA256 string `json:"sha256"`
	} `json:"images"`
}

type Data struct {
	Media   string            `json:"media"`
	Sheet   Sheet             `json:"sheet"`
	Place   Place             `json:"place"`
	Uploads []Upload          `json:"uploads"`
	Prompts map[string]string `json:"prompts"`
	Cases   []Case            `json:"cases"`
	Slugs   []struct {
		Title string `json:"title"`
		Slug  string `json:"slug"`
	} `json:"slugs"`
	Vault struct {
		Secret  string `json:"secret"`
		Owner   string `json:"owner"`
		Service string `json:"service"`
		Stored  string `json:"stored"`
		Plain   string `json:"plain"`
	} `json:"vault"`
}

// Load reads the fixtures; it panics, since a test without them proves nothing.
func Load() Data {
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "testdata", "parity.json"))
	if err != nil {
		panic(err)
	}
	var d Data
	if err := json.Unmarshal(raw, &d); err != nil {
		panic(err)
	}
	return d
}
