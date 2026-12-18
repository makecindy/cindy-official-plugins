//go:build darwin

package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func fakeEgoBundle(t *testing.T) (exe, helper string) {
	t.Helper()
	app := filepath.Join(t.TempDir(), "ego lite.app")
	contents := filepath.Join(app, "Contents")
	exe = filepath.Join(contents, "MacOS", "ego lite")
	helper = filepath.Join(contents, "Frameworks", "ego Framework.framework", "Versions", "Current", "Helpers", "ego-browser")
	if err := os.MkdirAll(filepath.Dir(helper), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(helper, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return exe, helper
}

func signedEgoLite(exe string) ([]byte, error) {
	return []byte("Executable=" + exe + "\nIdentifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n"), nil
}

func requestPayload(t *testing.T, script string) map[string]any {
	t.Helper()
	lines := strings.SplitN(script, "\n", 2)
	if len(lines) != 2 || !strings.HasPrefix(lines[0], "const __cindyRequest = ") || !strings.HasSuffix(lines[0], ";") {
		t.Fatalf("script request line missing: %q", script)
	}
	raw := strings.TrimSuffix(strings.TrimPrefix(lines[0], "const __cindyRequest = "), ";")
	var payload map[string]any
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		t.Fatalf("request payload is not JSON: %v: %q", err, raw)
	}
	if !strings.Contains(lines[1], "task.finish({ keep: [] })") || !strings.Contains(lines[1], "EGO_PAGE_BUDGET_REACHED") {
		t.Fatal("embedded ego_taskspace.js is missing from the script")
	}
	return payload
}

func TestEgoLiteHelperPathFromBundleAndErrors(t *testing.T) {
	exe, helper := fakeEgoBundle(t)
	if got, err := egoLiteHelperPath(exe); err != nil || got != helper {
		t.Fatalf("got %q, %v; want %q", got, err, helper)
	}
	if _, err := egoLiteHelperPath("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"); err == nil {
		t.Fatal("non-bundle path was accepted")
	}
	if _, err := egoLiteHelperPath("/tmp/ego lite"); err == nil {
		t.Fatal("path outside a macOS app bundle was accepted")
	}
}

func TestEgoLiteParentHelperRejectsOtherBrowser(t *testing.T) {
	old := codesign
	t.Cleanup(func() { codesign = old })
	codesign = func(args ...string) ([]byte, error) {
		return []byte("Executable=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome\nIdentifier=com.google.Chrome\nTeamIdentifier=EQHXZ8M8AV\n"), nil
	}
	if _, err := egoLiteParentHelper(); err == nil || err.Error() != "NOT_EGO_LITE" {
		t.Fatalf("err=%v", err)
	}
	codesign = func(args ...string) ([]byte, error) {
		return []byte("Executable=/Applications/ego lite.app/Contents/MacOS/ego lite\nIdentifier=com.citrolabs.ego.lite\nTeamIdentifier=EQHXZ8M8AV\n"), nil
	}
	if _, err := egoLiteParentHelper(); err == nil || err.Error() != "NOT_EGO_LITE" {
		t.Fatalf("wrong team err=%v", err)
	}
}

func TestRunEgoHelperCapturesStderr(t *testing.T) {
	helper := filepath.Join(t.TempDir(), "fake-ego")
	if err := os.WriteFile(helper, []byte("#!/bin/sh\nprintf '%s\\n' 'CINDY_EGO_TASKSPACE {\"ok\":true}' >&2\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	output, err := runEgoHelper(helper, "ignored")
	if err != nil || !strings.Contains(string(output), "CINDY_EGO_TASKSPACE {\"ok\":true}") {
		t.Fatalf("output=%q err=%v", output, err)
	}
}

func TestHelperEnvDropsSecretBearingNames(t *testing.T) {
	got := helperEnv([]string{
		"HOME=/Users/test",
		"PATH=/usr/bin:/bin",
		"TMPDIR=/tmp",
		"OPENAI_API_KEY=secret",
		"github_token=secret",
		"DB_PASSWORD=secret",
		"my_secret=value",
		"SSH_AUTH_SOCK=/tmp/agent.sock",
	})
	want := []string{"HOME=/Users/test", "PATH=/usr/bin:/bin", "TMPDIR=/tmp", "SSH_AUTH_SOCK=/tmp/agent.sock"}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("env=%q want %q", got, want)
	}
}

func TestEgoTaskSpaceOpensPageViaHelper(t *testing.T) {
	exe, helper := fakeEgoBundle(t)
	oldCodesign, oldRun := codesign, runEgoHelper
	t.Cleanup(func() { codesign = oldCodesign; runEgoHelper = oldRun })
	codesign = func(args ...string) ([]byte, error) { return signedEgoLite(exe) }
	var gotHelper, gotScript string
	runEgoHelper = func(path, script string) ([]byte, error) {
		gotHelper, gotScript = path, script
		return []byte("noise line\nCINDY_EGO_TASKSPACE {\"ok\":true,\"spaceId\":7,\"name\":\"Cindy task-1\",\"created\":true}\n"), nil
	}
	result := egoTaskSpace(&egoTaskSpaceRequest{Action: "openPage", Name: "Cindy task-1", AllowEvict: true, ProtectedURLs: []string{"https://example.test/claimed"}})
	marker, _ := result["marker"].(string)
	if result["ok"] != true || result["spaceId"] != 7 || result["created"] != true || result["name"] != "Cindy task-1" || !validEgoTaskMarker(marker) {
		t.Fatalf("result=%#v", result)
	}
	if gotHelper != helper {
		t.Fatalf("helper=%q want %q", gotHelper, helper)
	}
	payload := requestPayload(t, gotScript)
	if payload["action"] != "openPage" || payload["name"] != "Cindy task-1" || payload["marker"] != marker || payload["allowEvict"] != true {
		t.Fatalf("payload=%#v", payload)
	}
	urls, _ := payload["protectedUrls"].([]any)
	if len(urls) != 1 || urls[0] != "https://example.test/claimed" {
		t.Fatalf("protectedUrls=%#v", payload["protectedUrls"])
	}
	first, _ := newEgoTaskSpaceMarker()
	second, _ := newEgoTaskSpaceMarker()
	if first == second || !regexp.MustCompile(`^about:blank#cindy-ego-[0-9a-f]{32}$`).MatchString(first) {
		t.Fatalf("markers %q %q", first, second)
	}
}

func TestEgoTaskSpaceFinishAndDiscardScripts(t *testing.T) {
	exe, _ := fakeEgoBundle(t)
	oldCodesign, oldRun := codesign, runEgoHelper
	t.Cleanup(func() { codesign = oldCodesign; runEgoHelper = oldRun })
	codesign = func(args ...string) ([]byte, error) { return signedEgoLite(exe) }
	var script string
	runEgoHelper = func(path, s string) ([]byte, error) {
		script = s
		if strings.Contains(s, `"action":"finish"`) {
			return []byte("CINDY_EGO_TASKSPACE {\"ok\":true,\"finished\":true,\"closedSpace\":true}\n"), nil
		}
		return []byte("CINDY_EGO_TASKSPACE {\"ok\":true,\"discarded\":true}\n"), nil
	}

	finished := egoTaskSpace(&egoTaskSpaceRequest{Action: "finish", Name: "Cindy task-1", ExpectedURLs: []string{"https://example.test/a", "https://example.test/b"}})
	if finished["ok"] != true || finished["finished"] != true {
		t.Fatalf("finish result=%#v", finished)
	}
	payload := requestPayload(t, script)
	if payload["action"] != "finish" || payload["name"] != "Cindy task-1" {
		t.Fatalf("finish payload=%#v", payload)
	}
	expected, _ := payload["expectedUrls"].([]any)
	if len(expected) != 2 || expected[0] != "https://example.test/a" || expected[1] != "https://example.test/b" {
		t.Fatalf("finish expectedUrls=%#v", payload["expectedUrls"])
	}
	if _, ok := payload["marker"]; ok {
		t.Fatalf("finish payload unexpectedly has marker: %#v", payload)
	}

	marker, _ := newEgoTaskSpaceMarker()
	discarded := egoTaskSpace(&egoTaskSpaceRequest{Action: "discardPage", Name: "Cindy task-1", Marker: marker})
	if discarded["ok"] != true || discarded["discarded"] != true {
		t.Fatalf("discard result=%#v", discarded)
	}
	payload = requestPayload(t, script)
	if payload["action"] != "discardPage" || payload["name"] != "Cindy task-1" || payload["marker"] != marker {
		t.Fatalf("discard payload=%#v", payload)
	}
}

func TestEgoTaskSpaceFinishReportsSkippedUntrackedPages(t *testing.T) {
	exe, _ := fakeEgoBundle(t)
	oldCodesign, oldRun := codesign, runEgoHelper
	t.Cleanup(func() { codesign = oldCodesign; runEgoHelper = oldRun })
	codesign = func(args ...string) ([]byte, error) { return signedEgoLite(exe) }
	runEgoHelper = func(path, script string) ([]byte, error) {
		return []byte("CINDY_EGO_TASKSPACE {\"ok\":true,\"finished\":false,\"skipped\":\"untracked_tabs\"}\n"), nil
	}
	got := egoTaskSpace(&egoTaskSpaceRequest{Action: "finish", Name: "Cindy task-1", ExpectedURLs: []string{"https://example.test/a"}})
	if got["ok"] != true || got["finished"] != false || got["skipped"] != "untracked_tabs" {
		t.Fatalf("skipped finish got=%#v", got)
	}
}

func TestEgoTaskSpaceScriptEscapesAndRejectsBadInput(t *testing.T) {
	name := "Cindy \"x\"\n<script>"
	url := `https://example.test/?q="x"&a=1`
	script := egoTaskSpaceScript(egoTaskSpaceRequest{Action: "openPage", Name: name, AllowEvict: true, ProtectedURLs: []string{url}}, "about:blank#cindy-ego-test")
	payload := requestPayload(t, script)
	if payload["name"] != name || payload["marker"] != "about:blank#cindy-ego-test" || payload["allowEvict"] != true {
		t.Fatalf("payload=%#v", payload)
	}
	urls, _ := payload["protectedUrls"].([]any)
	if len(urls) != 1 || urls[0] != url {
		t.Fatalf("protectedUrls=%#v", payload["protectedUrls"])
	}
	if strings.Contains(script, name) {
		t.Fatal("raw task name leaked outside JSON encoding")
	}

	oldRun := runEgoHelper
	t.Cleanup(func() { runEgoHelper = oldRun })
	called := false
	runEgoHelper = func(path, script string) ([]byte, error) { called = true; return nil, errors.New("unexpected") }
	manyURLs := make([]string, 17)
	for i := range manyURLs {
		manyURLs[i] = "https://example.test/"
	}
	validMarker, _ := newEgoTaskSpaceMarker()
	for _, req := range []*egoTaskSpaceRequest{
		nil,
		{Action: "finish", Name: "Cindy", Marker: "about:blank#cindy-ego-00000000000000000000000000000000"},
		{Action: "finish", Name: "Cindy", AllowEvict: true},
		{Action: "finish", Name: "Cindy", ProtectedURLs: []string{"https://example.test/"}},
		{Action: "finish", Name: "Cindy", ExpectedURLs: []string{""}},
		{Action: "finish", Name: "Cindy", ExpectedURLs: manyURLs},
		{Action: "discardPage", Name: "Cindy"},
		{Action: "discardPage", Name: "Cindy", Marker: "about:blank#cindy-ego-bad"},
		{Action: "discardPage", Name: "Cindy", Marker: validMarker, ExpectedURLs: []string{"https://example.test/"}},
		{Action: "openPage", Name: ""},
		{Action: "openPage", Name: "a\nb"},
		{Action: "openPage", Name: "Cindy", ProtectedURLs: []string{""}},
		{Action: "openPage", Name: "Cindy", ProtectedURLs: manyURLs},
		{Action: "openPage", Name: "Cindy", ExpectedURLs: []string{"https://example.test/"}},
		{Action: "other", Name: "Cindy"},
	} {
		if got := egoTaskSpace(req); got["ok"] != false || got["error"] != "BAD_MESSAGE" {
			t.Fatalf("req=%#v got=%#v", req, got)
		}
	}
	if called {
		t.Fatal("invalid request reached the helper")
	}
}

func TestEgoTaskSpaceHelperFailures(t *testing.T) {
	exe, _ := fakeEgoBundle(t)
	oldCodesign, oldRun := codesign, runEgoHelper
	t.Cleanup(func() { codesign = oldCodesign; runEgoHelper = oldRun })
	codesign = func(args ...string) ([]byte, error) { return signedEgoLite(exe) }
	runEgoHelper = func(path, script string) ([]byte, error) { return nil, errors.New("exit status 1") }
	got := egoTaskSpace(&egoTaskSpaceRequest{Action: "openPage", Name: "Cindy"})
	if got["ok"] != false || got["error"] != "EGO_HELPER_FAILED" || !validEgoTaskMarker(got["marker"].(string)) {
		t.Fatalf("run error got=%#v", got)
	}
	runEgoHelper = func(path, script string) ([]byte, error) { return []byte("no sentinel\n"), nil }
	got = egoTaskSpace(&egoTaskSpaceRequest{Action: "openPage", Name: "Cindy"})
	if got["ok"] != false || got["error"] != "EGO_HELPER_FAILED" || !validEgoTaskMarker(got["marker"].(string)) {
		t.Fatalf("missing result got=%#v", got)
	}
	runEgoHelper = func(path, script string) ([]byte, error) {
		return []byte("CINDY_EGO_TASKSPACE {\"ok\":false,\"error\":\"EGO_TASK_SPACE_UNAVAILABLE\"}\n"), nil
	}
	got = egoTaskSpace(&egoTaskSpaceRequest{Action: "openPage", Name: "Cindy"})
	if got["ok"] != false || got["error"] != "EGO_TASK_SPACE_UNAVAILABLE" || !validEgoTaskMarker(got["marker"].(string)) {
		t.Fatalf("script error got=%#v", got)
	}
	got = egoTaskSpace(&egoTaskSpaceRequest{Action: "finish", Name: "Cindy"})
	if got["ok"] != false || got["error"] != "EGO_TASK_SPACE_UNAVAILABLE" {
		t.Fatalf("finish script error got=%#v", got)
	}
	if _, hasMarker := got["marker"]; hasMarker {
		t.Fatalf("finish error unexpectedly has marker: %#v", got)
	}
}
