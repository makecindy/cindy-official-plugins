//go:build darwin

package main

import (
	"context"
	"crypto/rand"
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

// runEgoHelper runs the ego lite bundled agent CLI. Tests substitute it.
// The CLI writes script console output to stderr, so both streams are captured.
var runEgoHelper = func(helper, script string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, helper, "nodejs")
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

// egoTaskSpaceScript creates an agent-owned TaskSpace for a Cindy task, or opens one more
// blank Page in the existing agent-owned space with the same name. The new page is moved to a
// random about:blank marker so the extension can identify its exact tab. At the 8-page budget,
// only when eviction was explicitly allowed, the oldest inactive agent page not listed in
// protectedURLs (pages the user took over) is closed to make room. All data is JSON-encoded.
func egoTaskSpaceScript(name, marker string, protectedURLs []string, allowEvict bool) string {
	encoded, _ := json.Marshal(name)
	encodedMarker, _ := json.Marshal(marker)
	if protectedURLs == nil {
		protectedURLs = []string{}
	}
	encodedProtected, _ := json.Marshal(protectedURLs)
	return `const __cindyName = ` + string(encoded) + `;
const __cindyMarker = ` + string(encodedMarker) + `;
const __cindyProtectedUrls = new Set(` + string(encodedProtected) + `);
const __cindyAllowEvict = ` + strconv.FormatBool(allowEvict) + `;
try {
  const findSpace = async () => (await listTaskSpaces()).find((space) => space.name === __cindyName) || null;
  let existing = await findSpace();
  let task, page;
  if (!existing) {
    try {
      task = await createTaskSpace(__cindyName);
      page = task.page("p1");
    } catch (error) {
      const raced = await findSpace();
      if (!raced || raced.createdBy !== "agent" || raced.ownership !== "agent") throw error;
      existing = raced;
      task = await useTaskSpace(raced.id);
    }
  } else if (existing.createdBy === "agent" && existing.ownership === "agent") {
    task = await useTaskSpace(existing.id);
  } else {
    throw new Error("EGO_TASK_SPACE_UNAVAILABLE");
  }
  if (!page) {
    try {
      page = await task.newPage();
    } catch (error) {
      if (!/Page budget reached/i.test(String((error && error.message) || error))) throw error;
      if (!__cindyAllowEvict) throw error;
      const tabs = await task.tabs();
      const victim = tabs.find((tab) => tab && tab.openedBy === "agent" && !tab.active && tab.page && typeof tab.page.close === "function" && !__cindyProtectedUrls.has(tab.url));
      if (!victim) throw error;
      await victim.page.close();
      page = await task.newPage();
    }
  }
  await page.goto(__cindyMarker);
  console.log(` + strconv.Quote(egoResultPrefix) + ` + JSON.stringify({ok:true,spaceId:task.spaceId,name:task.name,created:!existing}));
} catch (error) {
  console.log(` + strconv.Quote(egoResultPrefix) + ` + JSON.stringify({ok:false,error:String((error && error.message) || error).slice(0,120)}));
}
`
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

func egoTaskSpace(req *egoTaskSpaceRequest) map[string]any {
	if req == nil || req.Action != "openPage" || !validEgoTaskName(req.Name) || len(req.ProtectedURLs) > 16 {
		return map[string]any{"ok": false, "error": "BAD_MESSAGE"}
	}
	for _, url := range req.ProtectedURLs {
		if url == "" || len(url) > 2048 {
			return map[string]any{"ok": false, "error": "BAD_MESSAGE"}
		}
	}
	helper, err := egoLiteParentHelper()
	if err != nil {
		code := err.Error()
		if code != "EGO_HELPER_UNAVAILABLE" {
			code = "NOT_EGO_LITE"
		}
		return map[string]any{"ok": false, "error": code}
	}
	marker, err := newEgoTaskSpaceMarker()
	if err != nil {
		return map[string]any{"ok": false, "error": "EGO_HELPER_FAILED"}
	}
	output, err := runEgoHelper(helper, egoTaskSpaceScript(req.Name, marker, req.ProtectedURLs, req.AllowEvict))
	if err != nil {
		fmt.Fprintln(os.Stderr, "Cindy ego task space helper failed")
		return map[string]any{"ok": false, "error": "EGO_HELPER_FAILED"}
	}
	parsed, err := parseEgoResult(output)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Cindy ego task space result unavailable")
		return map[string]any{"ok": false, "error": "EGO_HELPER_FAILED"}
	}
	if ok, _ := parsed["ok"].(bool); !ok {
		return map[string]any{"ok": false, "error": "EGO_TASK_SPACE_UNAVAILABLE"}
	}
	spaceID, _ := parsed["spaceId"].(float64)
	return map[string]any{"ok": true, "spaceId": int(spaceID), "name": req.Name, "created": parsed["created"] == true, "marker": marker}
}
