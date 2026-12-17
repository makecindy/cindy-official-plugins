//go:build darwin

package main

import (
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

func TestEgoTaskSpaceOpensPageViaHelper(t *testing.T) {
	exe, helper := fakeEgoBundle(t)
	oldCodesign, oldRun := codesign, runEgoHelper
	t.Cleanup(func() { codesign = oldCodesign; runEgoHelper = oldRun })
	codesign = func(args ...string) ([]byte, error) {
		return []byte("Executable=" + exe + "\nIdentifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n"), nil
	}
	var gotHelper, gotScript string
	runEgoHelper = func(path, script string) ([]byte, error) {
		gotHelper, gotScript = path, script
		return []byte("noise line\nCINDY_EGO_TASKSPACE {\"ok\":true,\"spaceId\":7,\"name\":\"Cindy task-1\",\"created\":true}\n"), nil
	}
	result := egoTaskSpace(&egoTaskSpaceRequest{Action: "openPage", Name: "Cindy task-1", AllowEvict: true, ProtectedURLs: []string{"https://example.test/claimed"}})
	marker, _ := result["marker"].(string)
	if result["ok"] != true || result["spaceId"] != 7 || result["created"] != true || result["name"] != "Cindy task-1" || !regexp.MustCompile(`^about:blank#cindy-ego-[0-9a-f]{32}$`).MatchString(marker) {
		t.Fatalf("result=%#v", result)
	}
	if gotHelper != helper {
		t.Fatalf("helper=%q want %q", gotHelper, helper)
	}
	for _, want := range []string{`const __cindyName = "Cindy task-1";`, `const __cindyMarker = "` + marker + `";`, "const findSpace = async ()", "createTaskSpace(__cindyName)", "raced.createdBy !== \"agent\"", "task.newPage()", "/Page budget reached/i", "victim.page.close()", "!__cindyProtectedUrls.has(tab.url)", `const __cindyProtectedUrls = new Set(["https://example.test/claimed"]);`, "const __cindyAllowEvict = true;", "await page.goto(__cindyMarker);"} {
		if !strings.Contains(gotScript, want) {
			t.Fatalf("script missing %q: %q", want, gotScript)
		}
	}
	first, _ := newEgoTaskSpaceMarker()
	second, _ := newEgoTaskSpaceMarker()
	if first == second || !regexp.MustCompile(`^about:blank#cindy-ego-[0-9a-f]{32}$`).MatchString(first) {
		t.Fatalf("markers %q %q", first, second)
	}
}

func TestEgoTaskSpaceScriptEscapesNameAndRejectsBadInput(t *testing.T) {
	script := egoTaskSpaceScript("Cindy \"x\"\n", "about:blank#cindy-ego-test", []string{`https://example.test/?q="x"`}, false)
	if !strings.Contains(script, `const __cindyName = "Cindy \"x\"\n";`) || !strings.Contains(script, `const __cindyMarker = "about:blank#cindy-ego-test";`) || !strings.Contains(script, `const __cindyProtectedUrls = new Set(["https://example.test/?q=\"x\""]);`) || !strings.Contains(script, "const __cindyAllowEvict = false;") {
		t.Fatalf("escaped values missing in %q", script)
	}
	manyURLs := make([]string, 17)
	for i := range manyURLs {
		manyURLs[i] = "https://example.test/"
	}
	for _, req := range []*egoTaskSpaceRequest{nil, {Action: "finish", Name: "Cindy"}, {Action: "openPage", Name: ""}, {Action: "openPage", Name: "a\nb"}, {Action: "openPage", Name: "Cindy", ProtectedURLs: []string{""}}, {Action: "openPage", Name: "Cindy", ProtectedURLs: manyURLs}} {
		if got := egoTaskSpace(req); got["ok"] != false || got["error"] != "BAD_MESSAGE" {
			t.Fatalf("req=%#v got=%#v", req, got)
		}
	}
}

func TestEgoTaskSpaceHelperFailures(t *testing.T) {
	exe, _ := fakeEgoBundle(t)
	oldCodesign, oldRun := codesign, runEgoHelper
	t.Cleanup(func() { codesign = oldCodesign; runEgoHelper = oldRun })
	codesign = func(args ...string) ([]byte, error) {
		return []byte("Executable=" + exe + "\nIdentifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n"), nil
	}
	runEgoHelper = func(path, script string) ([]byte, error) { return nil, errors.New("exit status 1") }
	if got := egoTaskSpace(&egoTaskSpaceRequest{Action: "openPage", Name: "Cindy"}); got["ok"] != false || got["error"] != "EGO_HELPER_FAILED" {
		t.Fatalf("run error got=%#v", got)
	}
	runEgoHelper = func(path, script string) ([]byte, error) { return []byte("no sentinel\n"), nil }
	if got := egoTaskSpace(&egoTaskSpaceRequest{Action: "openPage", Name: "Cindy"}); got["ok"] != false || got["error"] != "EGO_HELPER_FAILED" {
		t.Fatalf("missing result got=%#v", got)
	}
	runEgoHelper = func(path, script string) ([]byte, error) {
		return []byte("CINDY_EGO_TASKSPACE {\"ok\":false,\"error\":\"EGO_TASK_SPACE_UNAVAILABLE\"}\n"), nil
	}
	if got := egoTaskSpace(&egoTaskSpaceRequest{Action: "openPage", Name: "Cindy"}); got["ok"] != false || got["error"] != "EGO_TASK_SPACE_UNAVAILABLE" {
		t.Fatalf("script error got=%#v", got)
	}
}
