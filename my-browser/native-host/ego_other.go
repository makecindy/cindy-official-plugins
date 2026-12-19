//go:build !darwin

package main

func egoTaskSpace(req *egoTaskSpaceRequest) map[string]any {
	return map[string]any{"ok": false, "error": "UNSUPPORTED"}
}
