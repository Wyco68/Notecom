// Package media pulls the slide pictures out of an upload: a port of
// lib/generate/media.ts, held to it by testdata/parity.json. A .pptx or .docx
// is a zip with its pictures under ppt/media or word/media; a slide's
// relationships say which slide each is on. Logos, bullets and template
// decoration are skipped.
//
// The image has no LibreOffice or poppler, as the hosted app hasn't either:
// diagrams stored as Windows vector pictures (.emf/.wmf) and the pictures
// inside a PDF are not offered here.
package media

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Image is one picture the run may be offered.
type Image struct {
	// Name is what the run calls it, e.g. slide-07-1.png.
	Name string
	// Slide it sits on; 0 when the format has no slides.
	Slide         int
	Width, Height int
	Mime          string
	Data          []byte
}

// Ext is the file extension its format is stored under.
func (i Image) Ext() string { return Exts[i.Mime] }

// File is the content-named file it is stored as: <sha256>.<ext>.
func (i Image) File() string {
	sum := sha256.Sum256(i.Data)
	return hex.EncodeToString(sum[:]) + "." + i.Ext()
}

// Exts is the extension each format is stored under.
var Exts = map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}

const (
	minSide       = 120
	minBytes      = 6 * 1024
	maxRepeat     = 3
	maxImages     = 120
	maxImageBytes = 5 * 1024 * 1024

	maxEntries      = 2000
	maxEntryBytes   = 32 * 1024 * 1024
	maxArchiveBytes = 100 * 1024 * 1024
)

var imageExt = regexp.MustCompile(`^\.(png|jpe?g|gif|webp)$`)

type found struct {
	slide int
	data  []byte
}

// Extract is the pictures of the upload named name. Never an error: a
// format with no pictures, or a broken file, gives none, and the lesson
// stays as it is.
func Extract(name string, data []byte) []Image {
	ext := strings.ToLower(path.Ext(name))
	var list []found
	var err error
	switch {
	case ext == ".pptx":
		list, err = officeImages(data, "ppt")
	case ext == ".docx":
		list, err = officeImages(data, "word")
	case imageExt.MatchString(ext):
		list = []found{{slide: 1, data: data}}
	}
	if err != nil {
		return nil
	}

	var images []Image
	perSlide := map[int]int{}
	for _, f := range list {
		if len(images) >= maxImages {
			break
		}
		if len(f.data) < minBytes || len(f.data) > maxImageBytes {
			continue
		}
		mime, w, h, ok := Info(f.data)
		if !ok || min(w, h) < minSide {
			continue
		}
		perSlide[f.slide]++
		images = append(images, Image{
			Name:  fmt.Sprintf("slide-%02d-%d.%s", f.slide, perSlide[f.slide], Exts[mime]),
			Slide: f.slide, Width: w, Height: h, Mime: mime, Data: f.data,
		})
	}
	return images
}

// Info is a picture's format and size from its header; false for anything
// a browser can't show.
func Info(b []byte) (mime string, width, height int, ok bool) {
	if len(b) < 32 {
		return "", 0, 0, false
	}
	be16 := func(i int) int { return int(binary.BigEndian.Uint16(b[i:])) }
	le16 := func(i int) int { return int(binary.LittleEndian.Uint16(b[i:])) }
	le24 := func(i int) int { return int(b[i]) | int(b[i+1])<<8 | int(b[i+2])<<16 }
	switch {
	case binary.BigEndian.Uint32(b) == 0x89504e47:
		return "image/png", int(binary.BigEndian.Uint32(b[16:])), int(binary.BigEndian.Uint32(b[20:])), true
	case string(b[:3]) == "GIF":
		return "image/gif", le16(6), le16(8), true
	case string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		switch string(b[12:16]) {
		case "VP8 ":
			return "image/webp", le16(26) & 0x3fff, le16(28) & 0x3fff, true
		case "VP8L":
			bits := binary.LittleEndian.Uint32(b[21:])
			return "image/webp", int(bits&0x3fff) + 1, int((bits>>14)&0x3fff) + 1, true
		case "VP8X":
			return "image/webp", le24(24) + 1, le24(27) + 1, true
		}
		return "", 0, 0, false
	case b[0] == 0xff && b[1] == 0xd8:
		// Walk the segments to the frame header (SOF0..SOF15 bar DHT/JPG/DAC).
		for i := 2; i+9 < len(b); {
			if b[i] != 0xff {
				return "", 0, 0, false
			}
			marker := b[i+1]
			if marker >= 0xc0 && marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc {
				return "image/jpeg", be16(i + 7), be16(i + 5), true
			}
			i += 2 + be16(i+2)
		}
	}
	return "", 0, 0, false
}

var (
	slideRelsRE = regexp.MustCompile(`^ppt/slides/_rels/slide(\d+)\.xml\.rels$`)
	targetRE    = regexp.MustCompile(`Target="\.\./media/([^"]+)"`)
)

// archive reads a zip's entries on demand, bounded like the app's readZip:
// a capped number of entries, each inflated to at most its declared size,
// and one budget for everything read out of it.
type archive struct {
	names  []string // central directory order, first of a repeated name
	files  map[string]*zip.File
	budget int64
}

func openArchive(data []byte) (*archive, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	if len(zr.File) > maxEntries {
		return nil, errors.New("too many entries")
	}
	a := &archive{files: map[string]*zip.File{}, budget: maxArchiveBytes}
	for _, f := range zr.File {
		if _, ok := a.files[f.Name]; !ok {
			a.names = append(a.names, f.Name)
		}
		a.files[f.Name] = f
	}
	return a, nil
}

func (a *archive) read(name string) ([]byte, error) {
	f := a.files[name]
	limit := min(int64(f.UncompressedSize64), maxEntryBytes, a.budget)
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, limit+1))
	if err != nil && !errors.Is(err, zip.ErrChecksum) {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, errors.New("entry too large")
	}
	a.budget -= int64(len(b))
	return b, nil
}

func officeImages(data []byte, root string) ([]found, error) {
	a, err := openArchive(data)
	if err != nil {
		return nil, err
	}
	media := map[string][]byte{}
	var mediaNames []string
	for _, name := range a.names {
		if !strings.HasPrefix(name, root+"/media/") {
			continue
		}
		ext := strings.ToLower(strings.TrimPrefix(path.Ext(name), "."))
		if ext == "emf" || ext == "wmf" {
			continue
		}
		b, err := a.read(name)
		if err != nil {
			return nil, err
		}
		media[name] = b
		mediaNames = append(mediaNames, name)
	}

	if root == "word" {
		sort.SliceStable(mediaNames, func(i, j int) bool { return naturalLess(mediaNames[i], mediaNames[j]) })
		out := make([]found, len(mediaNames))
		for i, n := range mediaNames {
			out[i] = found{slide: 0, data: media[n]}
		}
		return out, nil
	}

	var keys []string
	onSlides := map[string][]int{}
	for _, name := range a.names {
		m := slideRelsRE.FindStringSubmatch(name)
		if m == nil {
			continue
		}
		slide, _ := strconv.Atoi(m[1])
		rels, err := a.read(name)
		if err != nil {
			return nil, err
		}
		for _, t := range targetRE.FindAllStringSubmatch(string(rels), -1) {
			key := "ppt/media/" + t[1]
			if _, ok := onSlides[key]; !ok {
				keys = append(keys, key)
			}
			onSlides[key] = append(onSlides[key], slide)
		}
	}
	var out []found
	for _, key := range keys {
		data, ok := media[key]
		slides := onSlides[key]
		if !ok || len(slides) > maxRepeat {
			continue
		}
		first := slides[0]
		for _, n := range slides[1:] {
			first = min(first, n)
		}
		out = append(out, found{slide: first, data: data})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].slide < out[j].slide })
	return out, nil
}

// naturalLess orders names as localeCompare with numeric: true does for
// Office media: digit runs by value, the rest without case.
func naturalLess(a, b string) bool {
	ca, cb := chunks(strings.ToLower(a)), chunks(strings.ToLower(b))
	for i := 0; i < len(ca) && i < len(cb); i++ {
		x, y := ca[i], cb[i]
		if x == y {
			continue
		}
		nx, ex := strconv.ParseUint(x, 10, 64)
		ny, ey := strconv.ParseUint(y, 10, 64)
		if ex == nil && ey == nil && nx != ny {
			return nx < ny
		}
		return x < y
	}
	return len(ca) < len(cb)
}

var chunkRE = regexp.MustCompile(`\d+|\D+`)

func chunks(s string) []string { return chunkRE.FindAllString(s, -1) }
