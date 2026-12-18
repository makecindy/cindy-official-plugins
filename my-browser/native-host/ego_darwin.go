//go:build darwin

package main

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	egoLiteIdentifier        = "com.citrolabs.ego.lite"
	egoLiteTeam              = "JGQLC6YQYJ"
	egoResultPrefix          = "CINDY_EGO_TASKSPACE "
	egoTaskSpaceMarkerPrefix = "about:blank#cindy-ego-"
)

var errNotEgoLite = errors.New("NOT_EGO_LITE")

//go:embed ego_taskspace.js
var egoTaskSpaceJS string

// helperEnv drops secret-bearing environment variables before spawning the
// helper, following the pattern used by better-ego-browser (MIT). Browser
// processes can inherit tokens or keys from their launcher; the helper needs
// HOME/PATH/TMPDIR and browser service discovery, not unrelated credentials.
func helperEnv(environ []string) []string {
	clean := make([]string, 0, len(environ))
	for _, entry := range environ {
		name, _, _ := strings.Cut(entry, "=")
		upper := strings.ToUpper(name)
		if strings.Contains(upper, "KEY") || strings.Contains(upper, "PASSWORD") ||
			strings.Contains(upper, "SECRET") || strings.Contains(upper, "TOKEN") {
			continue
		}
		clean = append(clean, entry)
	}
	return clean
}

// runEgoHelper runs the ego lite bundled agent CLI. Tests substitute it.
// The CLI writes script console output to stderr, so both streams are captured.
var runEgoHelper = func(helper, script string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, helper, "nodejs")
	cmd.Env = helperEnv(os.Environ())
	cmd.Stdin = strings.NewReader(script)
	return cmd.CombinedOutput()
}

func egoLiteHelperPath(exe string) (string, error) {
	exe = filepath.Clean(exe)
	macos := filepath.Dir(exe)
	if filepath.Base(macos) != "MacOS" {
		return "", errNotEgoLite
	}
	contents := filepath.Dir(macos)
	if filepath.Base(contents) != "Contents" || !strings.HasSuffix(filepath.Base(filepath.Dir(contents)), ".app") {
		return "", errNotEgoLite
	}
	helper := filepath.Join(contents, "Frameworks", "ego Framework.framework", "Versions", "Current", "Helpers", "ego-browser")
	st, err := os.Lstat(helper)
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0o111 == 0 {
		return "", errors.New("EGO_HELPER_UNAVAILABLE")
	}
	return helper, nil
}

// egoLiteParentHelper finds the bundled automation CLI only when the verified parent is ego lite.
func egoLiteParentHelper() (string, error) {
	info, err := codesign("-d", "-vv", strconv.Itoa(os.Getppid()))
	if err != nil {
		return "", errNotEgoLite
	}
	exe, identifier, team := signedIdentity(info)
	if exe == "" || identifier != egoLiteIdentifier || team != egoLiteTeam {
		return "", errNotEgoLite
	}
	return egoLiteHelperPath(exe)
}

func validEgoTaskName(name string) bool {
	if name == "" || len(name) > 200 || !utf8.ValidString(name) {
		return false
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func newEgoTaskSpaceMarker() (string, error) {
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return "", err
	}
	return egoTaskSpaceMarkerPrefix + hex.EncodeToString(token[:]), nil
}

func validEgoTaskMarker(marker string) bool {
	if !strings.HasPrefix(marker, egoTaskSpaceMarkerPrefix) {
		return false
	}
	token := strings.TrimPrefix(marker, egoTaskSpaceMarkerPrefix)
	if len(token) != 32 {
		return false
	}
	for _, c := range token {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// egoTaskSpaceScript prepends a JSON request to the embedded TaskSpace glue.
// All data is JSON-encoded before it reaches the one-shot ego-browser Node script.
func egoTaskSpaceScript(req egoTaskSpaceRequest, marker string) string {
	protectedURLs := req.ProtectedURLs
	if protectedURLs == nil {
		protectedURLs = []string{}
	}
	if marker == "" {
		marker = req.Marker
	}
	payload, _ := json.Marshal(struct {
		Action        string   `json:"action"`
		Name          string   `json:"name"`
		Marker        string   `json:"marker,omitempty"`
		AllowEvict    bool     `json:"allowEvict,omitempty"`
		ProtectedURLs []string `json:"protectedUrls,omitempty"`
		ExpectedURLs  []string `json:"expectedUrls,omitempty"`
	}{
		Action:        req.Action,
		Name:          req.Name,
		Marker:        marker,
		AllowEvict:    req.AllowEvict,
		ProtectedURLs: protectedURLs,
		ExpectedURLs:  req.ExpectedURLs,
	})
	return "const __cindyRequest = " + string(payload) + ";\n" + egoTaskSpaceJS
}

func parseEgoResult(output []byte) (map[string]any, error) {
	for _, line := range strings.Split(string(output), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, egoResultPrefix) {
			continue
		}
		var result map[string]any
		if json.Unmarshal([]byte(strings.TrimPrefix(line, egoResultPrefix)), &result) != nil {
			return nil, errors.New("EGO_RESULT_INVALID")
		}
		if _, ok := result["ok"].(bool); !ok {
			return nil, errors.New("EGO_RESULT_INVALID")
		}
		return result, nil
	}
	return nil, errors.New("EGO_RESULT_MISSING")
}

func runEgoTaskSpaceScript(req *egoTaskSpaceRequest, marker string) (map[string]any, string) {
	helper, err := egoLiteParentHelper()
	if err != nil {
		code := err.Error()
		if code != "EGO_HELPER_UNAVAILABLE" {
			code = "NOT_EGO_LITE"
		}
		return nil, code
	}
	output, err := runEgoHelper(helper, egoTaskSpaceScript(*req, marker))
	if err != nil {
		fmt.Fprintln(os.Stderr, "Cindy ego task space helper failed")
		return nil, "EGO_HELPER_FAILED"
	}
	parsed, err := parseEgoResult(output)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Cindy ego task space result unavailable")
		return nil, "EGO_HELPER_FAILED"
	}
	if ok, _ := parsed["ok"].(bool); !ok {
		return nil, "EGO_TASK_SPACE_UNAVAILABLE"
	}
	return parsed, ""
}

func validProtectedURLs(urls []string) bool {
	if len(urls) > 16 {
		return false
	}
	for _, url := range urls {
		if url == "" || len(url) > 2048 {
			return false
		}
	}
	return true
}

func egoTaskSpace(req *egoTaskSpaceRequest) map[string]any {
	if req == nil {
		return map[string]any{"ok": false, "error": "BAD_MESSAGE"}
	}
	switch req.Action {
	case "openPage":
		if !validEgoTaskName(req.Name) || !validProtectedURLs(req.ProtectedURLs) || len(req.ExpectedURLs) > 0 {
			return map[string]any{"ok": false, "error": "BAD_MESSAGE"}
		}
		marker, err := newEgoTaskSpaceMarker()
		if err != nil {
			return map[string]any{"ok": false, "error": "EGO_HELPER_FAILED"}
		}
		parsed, code := runEgoTaskSpaceScript(req, marker)
		if code != "" {
			// The helper may have created the space before failing or timing out.
			// Return the reserved marker so the caller can try an exact cleanup.
			return map[string]any{"ok": false, "error": code, "marker": marker}
		}
		spaceID, _ := parsed["spaceId"].(float64)
		return map[string]any{"ok": true, "spaceId": int(spaceID), "name": req.Name, "created": parsed["created"] == true, "marker": marker}
	case "finish":
		if !validEgoTaskName(req.Name) || req.Marker != "" || req.AllowEvict || len(req.ProtectedURLs) > 0 || !validProtectedURLs(req.ExpectedURLs) {
			return map[string]any{"ok": false, "error": "BAD_MESSAGE"}
		}
		parsed, code := runEgoTaskSpaceScript(req, "")
		if code != "" {
			return map[string]any{"ok": false, "error": code}
		}
		result := map[string]any{"ok": true, "finished": parsed["finished"] == true}
		if skipped, ok := parsed["skipped"].(string); ok && skipped != "" {
			if len(skipped) > 64 {
				skipped = skipped[:64]
			}
			result["skipped"] = skipped
		}
		return result
	case "discardPage":
		if !validEgoTaskName(req.Name) || !validEgoTaskMarker(req.Marker) || req.AllowEvict || len(req.ProtectedURLs) > 0 || len(req.ExpectedURLs) > 0 {
			return map[string]any{"ok": false, "error": "BAD_MESSAGE"}
		}
		parsed, code := runEgoTaskSpaceScript(req, "")
		if code != "" {
			return map[string]any{"ok": false, "error": code}
		}
		return map[string]any{"ok": true, "discarded": parsed["discarded"] == true}
	default:
		return map[string]any{"ok": false, "error": "BAD_MESSAGE"}
	}
}
