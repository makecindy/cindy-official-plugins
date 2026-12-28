package main

import (
	"errors"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// Bug regression (2026-10-28): Chrome had updated on disk but was not relaunched; dynamic
// validation of the running browser failed and every binding was refused until a restart.
func TestVerifyParentAcceptsUpdatedButRunningBrowser(t *testing.T) {
	const chrome = "Executable=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome\nIdentifier=com.google.Chrome\nFormat=app bundle with Mach-O thin (arm64)\nTeamIdentifier=EQHXZ8M8AV\n"
	cases := []struct {
		name     string
		verify   map[string]string // target -> failure text ("" = passes)
		info     string
		ok       bool
		staticOk bool
	}{
		{"running browser validates", map[string]string{"4242": ""}, chrome, true, false},
		{"updated on disk, identity and file still ours", map[string]string{"4242": "4242: the code on disk does not match what is running", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome": ""}, chrome, true, true},
		{"updated on disk but file no longer validates", map[string]string{"4242": "4242: the code on disk does not match what is running", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome": "code object is not signed at all"}, chrome, false, true},
		{"updated on disk but running identity is not a browser", map[string]string{"4242": "4242: the code on disk does not match what is running"}, strings.Replace(chrome, "com.google.Chrome\n", "com.example.app\n", 1), false, false},
		{"team does not match the identifier", map[string]string{"4242": "4242: the code on disk does not match what is running"}, strings.Replace(chrome, "EQHXZ8M8AV", "UBF8T346G9", 1), false, false},
		{"any other dynamic failure is refused", map[string]string{"4242": "4242: code failed to satisfy specified code requirement(s)"}, chrome, false, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			staticChecked := false
			codesign = func(args ...string) ([]byte, error) {
				if args[0] == "-d" {
					return []byte(c.info), nil
				}
				target := args[len(args)-1]
				if strings.HasPrefix(target, "/") {
					staticChecked = true
				}
				msg, known := c.verify[target]
				if !known || msg != "" {
					if msg == "" {
						msg = "unexpected target " + target
					}
					return []byte(msg), errors.New("exit status 1")
				}
				return nil, nil
			}
			err := verifyParent("4242")
			if (err == nil) != c.ok {
				t.Fatalf("ok=%v want %v (err=%v)", err == nil, c.ok, err)
			}
			if staticChecked != c.staticOk {
				t.Fatalf("static file check ran=%v want %v", staticChecked, c.staticOk)
			}
		})
	}
}

func TestSignedIdentityParsesCodesignOutput(t *testing.T) {
	exe, id, team := signedIdentity([]byte("Executable=/Applications/Brave Browser.app/Contents/MacOS/Brave Browser\nIdentifier=com.brave.Browser\nTeamIdentifier=KL8N8XSYF4\n"))
	if exe != "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" || id != "com.brave.Browser" || team != "KL8N8XSYF4" {
		t.Fatalf("got %q %q %q", exe, id, team)
	}
}

func TestVerifyParentAcceptsBraveOriginAndDia(t *testing.T) {
	cases := []struct{ id, team, exe string }{
		{"com.brave.Browser.origin", "KL8N8XSYF4", "/Applications/Brave Origin.app/Contents/MacOS/Brave Origin"},
		{"company.thebrowser.dia", "S6N382Y83G", "/Applications/Dia.app/Contents/MacOS/Dia"},
	}
	for _, c := range cases {
		t.Run(c.id, func(t *testing.T) {
			codesign = func(args ...string) ([]byte, error) {
				target := args[len(args)-1]
				if args[0] == "-d" {
					return []byte("Executable=" + c.exe + "\nIdentifier=" + c.id + "\nTeamIdentifier=" + c.team + "\n"), nil
				}
				if target == "4242" {
					return []byte("the code on disk does not match what is running"), errors.New("exit status 1")
				}
				if target == c.exe {
					return nil, nil
				}
				return []byte("unexpected"), errors.New("exit status 1")
			}
			if err := verifyParent("4242"); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestVerifyParentRejectsDiaWithAnotherTeam(t *testing.T) {
	codesign = func(args ...string) ([]byte, error) {
		if args[0] == "-d" {
			return []byte("Executable=/Applications/Dia.app/Contents/MacOS/Dia\nIdentifier=company.thebrowser.dia\nTeamIdentifier=EQHXZ8M8AV\n"), nil
		}
		return []byte("the code on disk does not match what is running"), errors.New("exit status 1")
	}
	if err := verifyParent("4242"); err == nil {
		t.Fatal("wrong team was accepted")
	}
}

func stubCodesign(t *testing.T, fn func(args ...string) ([]byte, error)) {
	t.Helper()
	previous := codesign
	codesign = fn
	t.Cleanup(func() { codesign = previous })
}

func TestBrowserRequirementMatchesIdentities(t *testing.T) {
	out, err := exec.Command("/usr/bin/csreq", "-r", "="+browserRequirement, "-t").CombinedOutput()
	if err != nil {
		t.Fatalf("csreq rejected browserRequirement: %v: %s", err, strings.TrimSpace(string(out)))
	}

	if !strings.HasPrefix(browserRequirement, "anchor apple generic and (") {
		t.Fatalf("browserRequirement missing anchor prefix: %q", browserRequirement)
	}
	teamPattern := regexp.MustCompile(`certificate leaf\[subject\.OU\] = "([^"]*)"`)
	idPattern := regexp.MustCompile(`identifier "([^"]*)"`)
	teams := teamPattern.FindAllStringSubmatchIndex(browserRequirement, -1)
	if len(teams) == 0 {
		t.Fatal("browserRequirement has no certificate team clauses")
	}
	if strings.Contains(browserRequirement[:teams[0][0]], "identifier") {
		t.Fatalf("browserRequirement has identifier outside a team clause: %q", browserRequirement[:teams[0][0]])
	}
	got := map[string]string{}
	for i, match := range teams {
		team := browserRequirement[match[2]:match[3]]
		if team == "" {
			t.Fatalf("browserRequirement clause %d has an empty team", i)
		}
		end := len(browserRequirement)
		if i+1 < len(teams) {
			end = teams[i+1][0]
		}
		segment := browserRequirement[match[1]:end]
		if !strings.HasPrefix(segment, " and ") {
			t.Fatalf("browserRequirement clause %d for team %q is not an AND clause: %q", i, team, segment)
		}
		ids := idPattern.FindAllStringSubmatchIndex(segment, -1)
		if len(ids) == 0 {
			t.Fatalf("browserRequirement clause %d for team %q has no identifier", i, team)
		}
		if strings.Count(segment, "identifier") != len(ids) {
			t.Fatalf("browserRequirement clause %d for team %q has malformed identifier syntax: %q", i, team, segment)
		}
		for _, idMatch := range ids {
			id := segment[idMatch[2]:idMatch[3]]
			if id == "" {
				t.Fatalf("browserRequirement clause %d for team %q has an empty identifier", i, team)
			}
			if previous, exists := got[id]; exists {
				t.Fatalf("browserRequirement repeats identifier %q for teams %q and %q", id, previous, team)
			}
			got[id] = team
		}
	}
	if len(got) != len(browserIdentities) {
		t.Fatalf("browserRequirement parses %d identities (%v), browserIdentities has %d (%v)", len(got), got, len(browserIdentities), browserIdentities)
	}
	for id, team := range browserIdentities {
		if gotTeam, ok := got[id]; !ok || gotTeam != team {
			t.Errorf("identity %q: browserRequirement team = %q (present=%v), browserIdentities team = %q", id, gotTeam, ok, team)
		}
	}
}

func TestVerifyParentAcceptsEgoLite(t *testing.T) {
	const exe = "/Applications/ego lite.app/Contents/MacOS/ego lite"
	t.Run("direct dynamic verification", func(t *testing.T) {
		var calls [][]string
		stubCodesign(t, func(args ...string) ([]byte, error) {
			calls = append(calls, append([]string(nil), args...))
			return nil, nil
		})
		if err := verifyParent("4242"); err != nil {
			t.Fatalf("verifyParent: %v", err)
		}
		if len(calls) != 1 {
			t.Fatalf("codesign calls = %d, want 1: %v", len(calls), calls)
		}
		want := []string{"--verify", "-R", "=" + browserRequirement, "4242"}
		if !slices.Equal(calls[0], want) {
			t.Fatalf("codesign args = %v, want %v", calls[0], want)
		}
	})

	t.Run("updated on disk fallback", func(t *testing.T) {
		var calls [][]string
		stubCodesign(t, func(args ...string) ([]byte, error) {
			calls = append(calls, append([]string(nil), args...))
			if args[0] == "-d" {
				return []byte("Executable=" + exe + "\nIdentifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n"), nil
			}
			target := args[len(args)-1]
			switch target {
			case "4242":
				return []byte("the code on disk does not match what is running"), errors.New("exit status 1")
			case exe:
				return nil, nil
			default:
				return []byte("unexpected target " + target), errors.New("exit status 1")
			}
		})
		if err := verifyParent("4242"); err != nil {
			t.Fatalf("verifyParent: %v", err)
		}
		staticCalls := 0
		for _, args := range calls {
			if len(args) > 0 && args[len(args)-1] == exe {
				staticCalls++
				want := []string{"--verify", "-R", "=" + browserRequirement, exe}
				if !slices.Equal(args, want) {
					t.Fatalf("static codesign args = %v, want %v", args, want)
				}
			}
		}
		if staticCalls != 1 {
			t.Fatalf("static verify calls = %d, want 1 (all calls: %v)", staticCalls, calls)
		}
	})
}

func TestVerifyParentRejectsEgoLiteInvalidCases(t *testing.T) {
	const exe = "/Applications/ego lite.app/Contents/MacOS/ego lite"
	const mismatch = "the code on disk does not match what is running"
	cases := []struct {
		name        string
		info        string
		infoErr     error
		staticError string
		staticRan   bool
	}{
		{
			name: "wrong team",
			info: "Executable=" + exe + "\nIdentifier=com.citrolabs.ego.lite\nTeamIdentifier=EQHXZ8M8AV\n",
		},
		{
			name: "helper bundle",
			info: "Executable=" + exe + "\nIdentifier=com.citrolabs.ego.helper\nTeamIdentifier=JGQLC6YQYJ\n",
		},
		{
			name: "prefixed helper bundle",
			info: "Executable=" + exe + "\nIdentifier=com.citrolabs.ego.lite.framework.AlertNotificationService\nTeamIdentifier=JGQLC6YQYJ\n",
		},
		{
			name: "unrelated bundle",
			info: "Executable=" + exe + "\nIdentifier=com.example.app\nTeamIdentifier=JGQLC6YQYJ\n",
		},
		{
			name:        "updated on disk but static verify fails",
			info:        "Executable=" + exe + "\nIdentifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n",
			staticError: "code object is not signed at all",
			staticRan:   true,
		},
		{
			name:    "codesign -d fails",
			infoErr: errors.New("exit status 1"),
		},
		{
			name: "missing executable in codesign -d",
			info: "Identifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var staticCalls [][]string
			stubCodesign(t, func(args ...string) ([]byte, error) {
				if args[0] == "-d" {
					if c.infoErr != nil {
						return []byte("codesign error"), c.infoErr
					}
					return []byte(c.info), nil
				}
				target := args[len(args)-1]
				if target == "4242" {
					return []byte(mismatch), errors.New("exit status 1")
				}
				if target == exe {
					staticCalls = append(staticCalls, append([]string(nil), args...))
					if c.staticError != "" {
						return []byte(c.staticError), errors.New("exit status 1")
					}
					return nil, nil
				}
				return []byte("unexpected target " + target), errors.New("exit status 1")
			})
			if err := verifyParent("4242"); err == nil {
				t.Fatal("invalid ego lite identity was accepted")
			}
			if ran := len(staticCalls) > 0; ran != c.staticRan {
				t.Fatalf("static verify ran = %v, want %v", ran, c.staticRan)
			}
			if c.staticRan {
				if len(staticCalls) != 1 {
					t.Fatalf("static verify calls = %d, want 1", len(staticCalls))
				}
				want := []string{"--verify", "-R", "=" + browserRequirement, exe}
				if !slices.Equal(staticCalls[0], want) {
					t.Fatalf("static codesign args = %v, want %v", staticCalls[0], want)
				}
			}
		})
	}
}
