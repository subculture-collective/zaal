// Package testbucket provides in-memory object storage for control tests.
package testbucket

import (
	"bytes"
	"context"
	"io"
	"net/http"

	"github.com/subculture-collective/zaal/control/internal/s3"
)

type Bucket map[string][]byte

func (m Bucket) Lookup(key string) ([]byte, error) {
	data, ok := m[key]
	if !ok {
		return nil, s3.ErrNotFound
	}
	return data, nil
}

func (m Bucket) Get(_ context.Context, key string, _ http.Header) (*http.Response, error) {
	data, err := m.Lookup(key)
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: http.StatusOK, ContentLength: int64(len(data)), Body: io.NopCloser(bytes.NewReader(data))}, nil
}

func (m Bucket) Put(_ context.Context, key string, body []byte, _ string) error {
	m[key] = bytes.Clone(body)
	return nil
}

func (m Bucket) Delete(_ context.Context, key string) error {
	delete(m, key)
	return nil
}
