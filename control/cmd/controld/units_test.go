package main

import (
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// TestUnitsAgree checks the addresses the production units (deploy/tv) share. The services
// start with a wrong one and only log, so it goes unnoticed.
func TestUnitsAgree(t *testing.T) {
	find := func(file, pattern string) string {
		text, err := os.ReadFile("../../../deploy/tv/" + file)
		if err != nil {
			t.Fatal(err)
		}
		match := regexp.MustCompile("(?m)" + pattern).FindSubmatch(text)
		if match == nil {
			t.Errorf("%s has no line that matches %s", file, pattern)
			return ""
		}
		return string(match[1])
	}
	want := "nats://" + find("nats.conf", `^listen: (\S+)$`)
	for unit, name := range map[string]string{
		"switch-tv-control.service":      "NATS_URL",
		"switch-tv-chat.service":         "NATS_URL",
		"switch-tv-chat-gateway.service": "CENTRIFUGO_BROKER_NATS_URL",
	} {
		if got := find(unit, "^Environment="+name+`=(\S+)$`); got != want {
			t.Errorf("%s: %s = %q, want %q", unit, name, got, want)
		}
	}

	internal := "http://" + find("switch-tv-control.service", `^Environment=INTERNAL_ADDR=(\S+)$`)
	if got := find("switch-tv-forward.service", `^Environment=CONTROL_INTERNAL_URL=(\S+)$`); got != internal {
		t.Errorf("switch-tv-forward.service: CONTROL_INTERNAL_URL = %q, want %q", got, internal)
	}

	// The mixer's page connects to the chat gateway from its own address.
	mixer := find("switch-tv-mixer.service", `^Environment=MIXER_PAGE_URL=(https?://[^/]+)/`)
	origins := find("switch-tv-chat-gateway.service", `^Environment="CENTRIFUGO_CLIENT_ALLOWED_ORIGINS=([^"]+)"$`)
	if !slices.Contains(strings.Fields(origins), mixer) {
		t.Errorf("the gateway allows %q, not the mixer's page on %q", origins, mixer)
	}

	// The gateways beside the first differ only in their ports.
	settings := func(file string) (lines []string) {
		text, err := os.ReadFile("../../../deploy/tv/" + file)
		if err != nil {
			t.Fatal(err)
		}
		for line := range strings.Lines(string(text)) {
			if !strings.HasPrefix(line, "#") && !regexp.MustCompile(`^Description=|_HTTP_SERVER_(INTERNAL_)?(PORT|ADDRESS)=`).MatchString(line) {
				lines = append(lines, line)
			}
		}
		return lines
	}
	if first, more := settings("switch-tv-chat-gateway.service"), settings("switch-tv-chat-gateway@.service"); !slices.Equal(first, more) {
		t.Errorf("switch-tv-chat-gateway@.service has %q, want what the first gateway has: %q", more, first)
	}
}

// TestRender checks that deploy/render.sh fills in every setting the deploy files name, from the
// names in site.env.example, and refuses a file whose setting is missing.
func TestRender(t *testing.T) {
	const deploy = "../../../deploy/"
	render := func(file, env string) (string, error) {
		cmd := exec.Command(deploy+"render.sh", file)
		cmd.Env = append(os.Environ(), "SITE_ENV="+env)
		out, err := cmd.Output()
		return string(out), err
	}
	setting := regexp.MustCompile(`@[A-Z][A-Z_]*@`)
	templates := 0
	err := filepath.WalkDir(deploy, func(file string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || filepath.Ext(file) == ".md" || filepath.Ext(file) == ".sh" {
			return err
		}
		text, err := os.ReadFile(file)
		if err != nil || !setting.Match(text) {
			return err
		}
		templates++
		if out, err := render(file, deploy+"site.env.example"); err != nil || setting.MatchString(out) {
			t.Errorf("%s: %v, left %q", file, err, setting.FindString(out))
		}
		if out, err := render(file, os.DevNull); err == nil || out != "" {
			t.Errorf("%s rendered without its settings", file)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if templates == 0 {
		t.Error("no deploy file names a setting")
	}
}
