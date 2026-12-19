// Native Messaging bootstrap only. Page data and model requests never use this process.
package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const hostName = "com.makecindy.browser"

var identity = regexp.MustCompile(`^chrome-extension://[a-p]{32}/$`)

type binding struct {
	Port   int    `json:"port"`
	Client string `json:"clientId"`
	Key    string `json:"publicKey"`
}
type egoTaskSpaceRequest struct {
	Action        string   `json:"action"`
	Name          string   `json:"name"`
	Marker        string   `json:"marker,omitempty"`
	AllowEvict    bool     `json:"allowEvict,omitempty"`
	ProtectedURLs []string `json:"protectedUrls,omitempty"`
	ExpectedURLs  []string `json:"expectedUrls,omitempty"`
}
type nativeRequest struct {
	Port         int                  `json:"port"`
	Client       string               `json:"clientId"`
	Key          string               `json:"publicKey"`
	EgoTaskSpace *egoTaskSpaceRequest `json:"egoTaskSpace"`
}
type endpoint struct {
	Token string `json:"token"`
}

func main() {
	timer := time.AfterFunc(12*time.Second, func() { os.Exit(1) })
	defer timer.Stop()
	result, err := run()
	if err != nil {
		result = map[string]any{"ok": false, "error": "NATIVE_BINDING_FAILED"}
		fmt.Fprintln(os.Stderr, "Cindy browser binding unavailable")
		if err.Error() == "BROWSER_CALLER_UNVERIFIED" {
			result["error"] = err.Error()
		}
	} else if result == nil {
		result = map[string]any{"ok": true}
	}
	data, _ := json.Marshal(result)
	_ = binary.Write(os.Stdout, binary.LittleEndian, uint32(len(data)))
	_, _ = os.Stdout.Write(data)
}
func run() (map[string]any, error) {
	if len(os.Args) < 2 || !identity.MatchString(os.Args[1]) {
		return nil, errors.New("origin")
	}
	if err := browserParent(); err != nil {
		return nil, errors.New("BROWSER_CALLER_UNVERIFIED")
	}
	var size uint32
	if binary.Read(os.Stdin, binary.LittleEndian, &size) != nil || size == 0 || size > 8192 {
		return nil, errors.New("size")
	}
	raw := make([]byte, size)
	if _, err := io.ReadFull(os.Stdin, raw); err != nil {
		return nil, err
	}
	var request nativeRequest
	if json.Unmarshal(raw, &request) != nil {
		return nil, errors.New("binding")
	}
	if request.EgoTaskSpace != nil {
		return egoTaskSpace(request.EgoTaskSpace), nil
	}
	b := binding{Port: request.Port, Client: request.Client, Key: request.Key}
	if b.Port < 18810 || b.Port > 18909 || !regexp.MustCompile(`^[a-f0-9-]{36}$`).MatchString(b.Client) || len(b.Key) > 2048 || !regexp.MustCompile(`^[A-Za-z0-9_-]+$`).MatchString(b.Key) {
		return nil, errors.New("binding")
	}
	// Config is installed next to the executable by Cindy, not supplied in browser input.
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	f := filepath.Join(filepath.Dir(exe), "connections", strconv.Itoa(b.Port)+".json")
	raw, err = os.ReadFile(f)
	if err != nil || len(raw) > 1024 {
		return nil, errors.New("endpoint")
	}
	var ep endpoint
	if json.Unmarshal(raw, &ep) != nil || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(ep.Token) {
		return nil, errors.New("token")
	}
	payload, _ := json.Marshal(map[string]any{"clientId": b.Client, "publicKey": b.Key, "origin": strings.TrimSuffix(os.Args[1], "/")})
	req, _ := http.NewRequest("POST", "http://127.0.0.1:"+strconv.Itoa(b.Port)+"/native/bind", bytes.NewReader(payload))
	req.Header.Set("Authorization", "Bearer "+ep.Token)
	req.Header.Set("Content-Type", "application/json")
	// Never route bootstrap credentials through the user's proxy or follow redirects.
	client := &http.Client{Transport: &http.Transport{Proxy: nil}, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New("denied")
	}
	return nil, nil
}
