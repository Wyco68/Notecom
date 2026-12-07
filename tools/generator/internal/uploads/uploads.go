// Package uploads reads a job's upload from the private notes-job-uploads
// bucket, and stores the slide pictures a pictures job places in the private
// notes-media bucket. The generator has no storage credential: when the app
// files a VPS job it signs, as the reader, each upload's read URL and — for
// a pictures job — an upload URL for each picture the run may place (storage
// RLS decides both), and the job carries the tokens. Every URL is rebuilt
// here from the configured project URL and a path checked here — never
// taken from the job row — so a token can only ever reach the reader's own
// file, or the content-named picture it was signed for, on Supabase.
package uploads

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const (
	bucket      = "notes-job-uploads"
	mediaBucket = "notes-media"
)

// MaxBytes matches the bucket's file size limit.
const MaxBytes = 20 * 1024 * 1024

var (
	pathRE      = regexp.MustCompile(`^[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$`)
	tokenRE     = regexp.MustCompile(`^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`)
	folderRE    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	MediaFileRE = regexp.MustCompile(`^[0-9a-f]{64}\.(png|jpg|gif|webp)$`)
)

// Upload is one entry of a job's params.uploads.
type Upload struct {
	Path  string `json:"path"`
	Name  string `json:"name"`
	Token string `json:"token"`
}

// Gone is what the reader is told when the file can't be read.
type Gone struct{ Name string }

func (g *Gone) Error() string { return fmt.Sprintf("the upload %q is gone — start again", g.Name) }

// MediaToken is one entry of a pictures job's params.media: an upload token
// for the picture named File in the job's folder.
type MediaToken struct {
	File  string `json:"file"`
	Token string `json:"token"`
}

// Refused is what the reader is told when a picture can't be stored.
type Refused struct{}

func (Refused) Error() string {
	return "the pictures couldn't be stored — their upload links last two hours; start again"
}

// OwnPath reports whether path is one file in owner's own folder.
func OwnPath(owner, path string) bool {
	return strings.HasPrefix(path, owner+"/") && pathRE.MatchString(path)
}

// ValidToken reports whether token looks like a signed-URL token.
func ValidToken(token string) bool { return len(token) <= 4096 && tokenRE.MatchString(token) }

type Reader struct {
	base   string // https://<ref>.supabase.co
	client *http.Client
}

func NewReader(supabaseURL string) (*Reader, error) {
	return NewReaderWithClient(supabaseURL, &http.Client{Timeout: 2 * time.Minute})
}

// NewReaderWithClient is NewReader with its own HTTP client (tests).
func NewReaderWithClient(supabaseURL string, client *http.Client) (*Reader, error) {
	u, err := url.Parse(strings.TrimRight(supabaseURL, "/"))
	if err != nil || u.Scheme != "https" || u.Host == "" || u.Path != "" {
		return nil, errors.New("SUPABASE_URL must be the project's https origin")
	}
	return &Reader{base: u.String(), client: client}, nil
}

// Read downloads owner's upload u.
func (r *Reader) Read(ctx context.Context, owner string, u Upload) ([]byte, error) {
	if !OwnPath(owner, u.Path) || !ValidToken(u.Token) {
		return nil, &Gone{Name: u.Name}
	}
	endpoint := r.base + "/storage/v1/object/sign/" + bucket + "/" + u.Path + "?token=" + url.QueryEscape(u.Token)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	res, err := r.client.Do(req)
	if err != nil {
		// Never log the URL: its token reads the reader's file for hours.
		var uerr *url.Error
		if errors.As(err, &uerr) {
			err = uerr.Err
		}
		return nil, fmt.Errorf("reading upload %q: %v", u.Name, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		// Expired, removed, or never the reader's: the same answer.
		return nil, &Gone{Name: u.Name}
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, MaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > MaxBytes {
		return nil, fmt.Errorf("upload %q is over the bucket limit", u.Name)
	}
	return data, nil
}

// PutMedia stores a picture as folder/file with the upload token the app
// signed for exactly that path. A picture already there is the same picture
// (the name is its hash), so "already exists" is success.
func (r *Reader) PutMedia(ctx context.Context, folder, file, token string, data []byte, mime string) error {
	if !folderRE.MatchString(folder) || !MediaFileRE.MatchString(file) || !ValidToken(token) {
		return Refused{}
	}
	endpoint := r.base + "/storage/v1/object/upload/sign/" + mediaBucket + "/" + folder + "/" + file + "?token=" + url.QueryEscape(token)
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, endpoint, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", mime)
	req.Header.Set("Cache-Control", "max-age=3600")
	req.Header.Set("x-upsert", "false")
	res, err := r.client.Do(req)
	if err != nil {
		var uerr *url.Error
		if errors.As(err, &uerr) {
			err = uerr.Err
		}
		return fmt.Errorf("storing picture %s: %v", file, err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	switch {
	case res.StatusCode == http.StatusOK:
		return nil
	case res.StatusCode == http.StatusConflict,
		res.StatusCode == http.StatusBadRequest && (bytes.Contains(body, []byte("Duplicate")) || bytes.Contains(body, []byte("already exists"))):
		return nil
	case res.StatusCode >= 500:
		return fmt.Errorf("storing picture %s: status %d", file, res.StatusCode)
	}
	// Expired, or never signed for this path: the same answer.
	return Refused{}
}
