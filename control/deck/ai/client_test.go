package ai

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestConfig(t *testing.T) {
	for _, name := range []string{"AI_BASE_URL", "AI_API", "AI_MODEL", "AI_KEY_FILE"} {
		t.Setenv(name, "")
	}
	if p, err := FromEnv(); err != nil || p != nil {
		t.Fatal("enabled by default")
	}
	for _, base := range []string{"https://api.anthropic.com", "https://api.openai.com", "/", "ftp://host", "https://host/?query", "http://user@host"} {
		t.Setenv("AI_BASE_URL", base)
		if p, err := FromEnv(); p != nil || err == nil {
			t.Fatal(base)
		}
	}
	t.Setenv("AI_BASE_URL", "http://localhost:31302")
	p, err := FromEnv()
	if err != nil || p.(*client).model != "claude-haiku-5-5" || p.(*client).api != "anthropic" {
		t.Fatal("wrong local defaults")
	}
	t.Setenv("AI_API", "other")
	if _, err := FromEnv(); err == nil {
		t.Fatal("unknown API")
	}
	t.Setenv("AI_API", "openai")
	t.Setenv("AI_KEY_FILE", filepath.Join(t.TempDir(), "missing"))
	if _, err := FromEnv(); err == nil {
		t.Fatal("missing key")
	}
}

func TestProviders(t *testing.T) {
	for _, api := range []string{"anthropic", "openai"} {
		t.Run(api, func(t *testing.T) {
			fixture, err := os.ReadFile("testdata/" + api + ".json")
			if err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(t.TempDir(), "fixture")
			if err := os.WriteFile(file, []byte("fixture\n"), 0600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("AI_KEY_FILE", file)
			t.Setenv("AI_API", api)
			t.Setenv("AI_BASE_URL", "http://localhost:31302/proxy/")
			t.Setenv("AI_MODEL", "fixture-model")
			provider, err := FromEnv()
			if err != nil {
				t.Fatal(err)
			}
			c := provider.(*client)
			text := strings.Repeat("界", MaxChars)
			input := Input{Text: text + "excluded"}
			response := string(fixture)
			status := 200
			calls := 0
			c.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
				calls++
				var body struct {
					Model    string
					Messages []struct{ Role, Content string }
					Tools    []struct {
						Name   string
						Schema object `json:"input_schema"`
					}
					Choice struct{ Type, Name string } `json:"tool_choice"`
					Format struct {
						Type string
						JSON struct {
							Strict bool
							Schema object
						} `json:"json_schema"`
					} `json:"response_format"`
				}
				if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
					t.Fatal(err)
				}
				if req.Method != "POST" || req.URL.Host != "localhost:31302" || body.Model != "fixture-model" {
					t.Fatal("bad request")
				}
				msg := body.Messages[len(body.Messages)-1]
				if msg.Role != "user" || msg.Content != text {
					t.Fatal("wrong user content")
				}
				if api == "anthropic" {
					if req.URL.Path != "/proxy/v1/messages" || req.Header.Get("x-api-key") != "fixture" ||
						req.Header.Get("anthropic-version") == "" || len(body.Tools) != 1 || body.Tools[0].Name != "summarize" ||
						body.Tools[0].Schema["additionalProperties"] != false || body.Choice.Type != "tool" || body.Choice.Name != "summarize" {
						t.Fatal("missing forced tool")
					}
				} else if req.URL.Path != "/proxy/v1/chat/completions" || req.Header.Get("Authorization") != "Bearer fixture" ||
					body.Format.Type != "json_schema" || !body.Format.JSON.Strict || body.Format.JSON.Schema["additionalProperties"] != false ||
					!strings.Contains(body.Messages[0].Content, "additionalProperties") || len(body.Tools) != 0 {
					t.Fatal("missing strict schema")
				}
				return &http.Response{StatusCode: status, Header: http.Header{"Location": {"http://other.invalid"}}, Body: io.NopCloser(strings.NewReader(response))}, nil
			})
			got, usage, err := provider.Enrich(t.Context(), input)
			if err != nil || got.Credibility != "trade" || got.Risk != "medium" || len(got.Topics) != 3 || *got.Warning || usage != (Usage{InputTokens: 73, OutputTokens: 42}) {
				t.Fatalf("%+v %+v %v", got, usage, err)
			}
			invalid := func(name string) {
				t.Helper()
				if result, _, err := provider.Enrich(t.Context(), input); err == nil || result.Summary != "" {
					t.Errorf("accepted %s", name)
				}
			}
			for from, to := range map[string]string{
				"trade": "not-a-label", "medium": "tiny", "false": "null",
				"content_warning": "Content_Warning", "bridge closed.": "bridge closed",
				"A bridge closed.": strings.Repeat("x", 1501) + ".", "Buses changed routes.": ".",
				"repairs": " ", "buses": strings.Repeat("z", 49), "topics": "extra",
			} {
				response = strings.ReplaceAll(string(fixture), from, to)
				invalid(from)
			}
			response = string(fixture) + "{}"
			invalid("trailing JSON")
			response = strings.Repeat(" ", maxResponse) + string(fixture)
			invalid("oversized")
			response = "{"
			invalid("malformed")
			if api == "anthropic" {
				response = strings.ReplaceAll(string(fixture), "summarize", "browse")
				invalid("wrong tool")
				response = strings.ReplaceAll(string(fixture), "tool_use", "refusal")
			} else {
				response = strings.ReplaceAll(string(fixture), "null", `"refused"`)
				invalid("refusal")
				response = strings.ReplaceAll(string(fixture), `"stop"`, `"length"`)
			}
			invalid("incomplete")
			status = 429
			response = string(fixture)
			if _, bill, err := provider.Enrich(t.Context(), input); err == nil || bill != usage {
				t.Fatal("lost usage on provider error")
			}
			response = strings.Replace(string(fixture), ":42}", ":null}", 1)
			if _, bill, _ := provider.Enrich(t.Context(), input); !bill.Incomplete || bill.InputTokens != 73 {
				t.Fatal("missing output count was treated as free")
			}
			status = 307
			before := calls
			invalid("redirect")
			if calls != before+1 {
				t.Fatal("followed redirect")
			}
		})
	}
}
