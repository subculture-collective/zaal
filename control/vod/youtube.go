package vod

// Google's side of sending recordings to a streamer's YouTube channel (#897): linking an account
// with OAuth 2.0, and the resumable uploads of the YouTube Data API v3. No error from here holds
// a token or an upload's address, so all of them can be logged.

import (
	"bytes"
	"cmp"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	uploadScope = "https://www.googleapis.com/auth/youtube.upload"
	// readScope is for the channel's name, and for whether YouTube could process a video.
	readScope = "https://www.googleapis.com/auth/youtube.readonly"
	// youTubeTimeout is for a request that carries no video.
	youTubeTimeout = 30 * time.Second
)

// linkedPath is where Google sends a streamer back to, on this site.
const linkedPath = "/api/channel/youtube/callback"

type youTube struct {
	id, secret string
	// site is Zaal's own address, without a slash at the end.
	site string
	// accounts, tokens and api are where Google's three services answer.
	accounts, tokens, api string
	client                *http.Client
	// chunk is how much of a file goes in one request.
	chunk int64
	// look is how often the part being sent looks whether its streamer still wants it.
	look time.Duration
	// key seals refresh tokens and the addresses of unfinished uploads.
	key cipher.AEAD
}

// newYouTube is for the OAuth client that the operator made in Google's console, whose redirect
// address is site's linkedPath. key has 32 bytes.
func newYouTube(id, secret, site string, key []byte) (*youTube, error) {
	if id == "" || secret == "" {
		return nil, errors.New("need both the client ID and its secret")
	}
	if len(key) != 32 {
		return nil, errors.New("need a key of 32 bytes to seal the streamers' links")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCMWithRandomNonce(block)
	return &youTube{
		id: id, secret: secret, site: strings.TrimSuffix(site, "/"), key: gcm,
		accounts: "https://accounts.google.com", tokens: "https://oauth2.googleapis.com", api: "https://www.googleapis.com",
		chunk: uploadChunk, look: 2 * time.Second,
		client: &http.Client{
			// 308 is how an upload says that it wants more.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, err
}

// The additional data binds what is sealed to what it is for, so that it opens nowhere else.
func (y *youTube) seal(secret, what string) []byte {
	return y.key.Seal(nil, nil, []byte(secret), []byte("zaal youtube v1 "+what))
}

func (y *youTube) open(sealed []byte, what string) (string, error) {
	secret, err := y.key.Open(nil, nil, sealed, []byte("zaal youtube v1 "+what))
	return string(secret), err
}

// youTubeError is an answer that refuses a request.
type youTubeError struct {
	status int
	// reason is Google's own code for it, such as quotaExceeded, if it gave one.
	reason string
}

func (e *youTubeError) Error() string {
	return fmt.Sprintf("youtube: HTTP %d %s", e.status, cmp.Or(e.reason, "without a reason"))
}

func refusal(resp *http.Response) error {
	refused := &youTubeError{status: resp.StatusCode}
	// The token service says {"error": "code"}, and the API {"error": {"errors": [{"reason": "code"}]}}.
	var body struct {
		Error json.RawMessage `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&body)
	var detail struct {
		Errors []struct {
			Reason string `json:"reason"`
		} `json:"errors"`
	}
	if json.Unmarshal(body.Error, &refused.reason) != nil && json.Unmarshal(body.Error, &detail) == nil && len(detail.Errors) > 0 {
		refused.reason = detail.Errors[0].Reason
	}
	return refused
}

func (y *youTube) do(req *http.Request) (*http.Response, error) {
	resp, err := y.client.Do(req)
	if err != nil {
		// Its text would hold the address, which is a secret of its own for an upload.
		var known *url.Error
		if errors.As(err, &known) {
			err = known.Err
		}
		return nil, fmt.Errorf("youtube: %w", err)
	}
	return resp, nil
}

// ask sends a request that carries no video and reads its JSON answer into answer, if not nil.
func (y *youTube) ask(ctx context.Context, method, address, access string, form url.Values, answer any) error {
	ctx, cancel := context.WithTimeout(ctx, youTubeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, address, strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if access != "" {
		req.Header.Set("Authorization", "Bearer "+access)
	}
	resp, err := y.do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return refusal(resp)
	}
	if answer == nil {
		return nil
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(answer); err != nil {
		return fmt.Errorf("youtube: %w", err)
	}
	return nil
}

// consent is the page where the streamer allows the uploads. Asking for consent again each time
// is what makes Google give a refresh token to someone who has linked before.
func (y *youTube) consent(state string) string {
	return y.accounts + "/o/oauth2/v2/auth?" + url.Values{
		"client_id": {y.id}, "redirect_uri": {y.site + linkedPath}, "response_type": {"code"},
		"scope": {uploadScope + " " + readScope}, "access_type": {"offline"}, "prompt": {"consent"}, "state": {state},
	}.Encode()
}

// youTubeGrant is what the streamer allowed.
type youTubeGrant struct {
	Access  string `json:"access_token"`
	Refresh string `json:"refresh_token"`
	Scope   string `json:"scope"`
}

// whole reports whether they allowed both, which the consent page lets them choose.
func (g youTubeGrant) whole() bool {
	given := strings.Fields(g.Scope)
	return g.Refresh != "" && slices.Contains(given, uploadScope) && slices.Contains(given, readScope)
}

func (y *youTube) exchange(ctx context.Context, code string) (g youTubeGrant, err error) {
	return g, y.ask(ctx, http.MethodPost, y.tokens+"/token", "", url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {y.site + linkedPath},
		"client_id": {y.id}, "client_secret": {y.secret},
	}, &g)
}

// access returns a token for the API, which is good for about an hour.
func (y *youTube) access(ctx context.Context, refresh string) (string, error) {
	var g youTubeGrant
	err := y.ask(ctx, http.MethodPost, y.tokens+"/token", "", url.Values{
		"grant_type": {"refresh_token"}, "refresh_token": {refresh}, "client_id": {y.id}, "client_secret": {y.secret},
	}, &g)
	return g.Access, err
}

func (y *youTube) revoke(ctx context.Context, token string) error {
	return y.ask(ctx, http.MethodPost, y.tokens+"/revoke", "", url.Values{"token": {token}}, nil)
}

// channel returns the channel that the uploads go to, or "" for an account without one.
func (y *youTube) channel(ctx context.Context, access string) (id, title string, err error) {
	var list struct {
		Items []struct {
			ID      string `json:"id"`
			Snippet struct {
				Title string `json:"title"`
			} `json:"snippet"`
		} `json:"items"`
	}
	err = y.ask(ctx, http.MethodGet, y.api+"/youtube/v3/channels?part=snippet&mine=true", access, nil, &list)
	if err != nil || len(list.Items) == 0 {
		return "", "", err
	}
	return list.Items[0].ID, list.Items[0].Snippet.Title, nil
}

// progress returns what YouTube has made of an uploaded video: uploaded, processed, failed or
// rejected, and why for the last two, or "" for a video that is no longer there.
func (y *youTube) progress(ctx context.Context, access, video string) (state, reason string, err error) {
	var list struct {
		Items []struct {
			Status struct {
				UploadStatus    string `json:"uploadStatus"`
				FailureReason   string `json:"failureReason"`
				RejectionReason string `json:"rejectionReason"`
			} `json:"status"`
		} `json:"items"`
	}
	err = y.ask(ctx, http.MethodGet, y.api+"/youtube/v3/videos?part=status&id="+url.QueryEscape(video), access, nil, &list)
	if err != nil || len(list.Items) == 0 {
		return "", "", err
	}
	status := list.Items[0].Status
	return status.UploadStatus, cmp.Or(status.RejectionReason, status.FailureReason), nil
}

// begin starts an upload of this many bytes and returns the address that takes them, which is
// all that sending to it needs.
func (y *youTube) begin(ctx context.Context, access, title, description, privacy string, size int64) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, youTubeTimeout)
	defer cancel()
	body, err := json.Marshal(map[string]any{
		"snippet": map[string]string{"title": title, "description": description},
		"status":  map[string]string{"privacyStatus": privacy},
	})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		y.api+"/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+access)
	req.Header.Set("Content-Type", "application/json; charset=UTF-8")
	req.Header.Set("X-Upload-Content-Length", strconv.FormatInt(size, 10))
	req.Header.Set("X-Upload-Content-Type", "video/mp4")
	resp, err := y.do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", refusal(resp)
	}
	session := resp.Header.Get("Location")
	if session == "" {
		return "", errors.New("youtube: an upload without an address")
	}
	return session, nil
}

// errUploadGone is the answer about an upload that YouTube no longer knows.
var errUploadGone = errors.New("youtube: the upload has expired")

// put sends the n bytes of the file from at, or with n 0 asks how many of its size bytes YouTube
// has. It returns that number, and once YouTube has them all the video's ID.
func (y *youTube) put(ctx context.Context, access, session string, body io.Reader, at, n, size int64) (has int64, video string, err error) {
	if n == 0 {
		body = http.NoBody
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, session, body)
	if err != nil {
		return 0, "", errors.New("youtube: an upload's address that is none")
	}
	req.ContentLength = n
	req.Header.Set("Authorization", "Bearer "+access)
	if n == 0 {
		req.Header.Set("Content-Range", fmt.Sprintf("bytes */%d", size))
	} else {
		req.Header.Set("Content-Type", "video/mp4")
		req.Header.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", at, at+n-1, size))
	}
	resp, err := y.do(req)
	if err != nil {
		return 0, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	switch resp.StatusCode {
	case http.StatusOK, http.StatusCreated:
		var made struct {
			ID string `json:"id"`
		}
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&made); err != nil || made.ID == "" {
			return 0, "", errors.New("youtube: a finished upload without a video ID")
		}
		return size, made.ID, nil
	case http.StatusPermanentRedirect:
		// "bytes=0-524287", or no header for nothing yet.
		header := resp.Header.Get("Range")
		if header == "" {
			return 0, "", nil
		}
		_, last, _ := strings.Cut(header, "-")
		end, err := strconv.ParseInt(last, 10, 64)
		if err != nil || end < 0 || end >= size {
			return 0, "", fmt.Errorf("youtube: an upload that has %q of %d bytes", header, size)
		}
		return end + 1, "", nil
	case http.StatusNotFound, http.StatusGone:
		return 0, "", errUploadGone
	}
	return 0, "", refusal(resp)
}
