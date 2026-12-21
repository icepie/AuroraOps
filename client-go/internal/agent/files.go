package agent

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"unicode/utf8"

	"auroraops-client/internal/agentproto"
)

const maxFileTransferBytes = 8 << 20 // 8 MiB per RPC read/write

type fileEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	IsDir   bool   `json:"isDir"`
	Size    int64  `json:"size"`
	ModTime string `json:"modTime"`
	Mode    string `json:"mode"`
}

type fileReqPayload struct {
	Path   string `json:"path,omitempty"`
	From   string `json:"from,omitempty"`
	To     string `json:"to,omitempty"`
	Offset int64  `json:"offset,omitempty"`
}

// HandleFileRPC executes remote file operations requested by authorized admins.
func HandleFileRPC(_ context.Context, req agentproto.Frame) agentproto.Frame {
	var p fileReqPayload
	if len(req.Payload) > 0 {
		_ = json.Unmarshal(req.Payload, &p)
	}

	fail := func(err error) agentproto.Frame {
		return agentproto.Frame{Error: err.Error()}
	}
	okJSON := func(v interface{}) agentproto.Frame {
		raw, err := json.Marshal(v)
		if err != nil {
			return fail(err)
		}
		return agentproto.Frame{Payload: raw}
	}

	switch req.Action {
	case "home":
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			if runtime.GOOS == "windows" {
				home = `C:\`
			} else {
				home = "/"
			}
		}
		roots := []string{"/"}
		if runtime.GOOS == "windows" {
			roots = listWindowsDrives()
		}
		return okJSON(map[string]interface{}{
			"home":      filepath.Clean(home),
			"separator": string(os.PathSeparator),
			"roots":     roots,
		})

	case "list":
		target := strings.TrimSpace(p.Path)
		if target == "" {
			if h, err := os.UserHomeDir(); err == nil && h != "" {
				target = h
			} else {
				target = "/"
			}
		}
		target = filepath.Clean(target)
		entries, err := os.ReadDir(target)
		if err != nil {
			return fail(err)
		}
		out := make([]fileEntry, 0, len(entries))
		for _, e := range entries {
			info, err := e.Info()
			if err != nil {
				continue
			}
			full := filepath.Join(target, e.Name())
			out = append(out, fileEntry{
				Name:    e.Name(),
				Path:    full,
				IsDir:   e.IsDir(),
				Size:    info.Size(),
				ModTime: info.ModTime().UTC().Format("2006-01-02T15:04:05Z"),
				Mode:    info.Mode().String(),
			})
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].IsDir != out[j].IsDir {
				return out[i].IsDir
			}
			return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
		})
		parent := filepath.Dir(target)
		if parent == target {
			parent = ""
		}
		return okJSON(map[string]interface{}{
			"path":    target,
			"parent":  parent,
			"entries": out,
		})

	case "read":
		target := filepath.Clean(strings.TrimSpace(p.Path))
		if target == "" || target == "." {
			return fail(errors.New("path is required"))
		}
		info, err := os.Stat(target)
		if err != nil {
			return fail(err)
		}
		if info.IsDir() {
			return fail(errors.New("cannot read directory as file"))
		}
		if info.Size() > maxFileTransferBytes {
			return fail(errors.New("file exceeds 8 MiB single-request limit"))
		}
		f, err := os.Open(target)
		if err != nil {
			return fail(err)
		}
		defer f.Close()
		data, err := io.ReadAll(io.LimitReader(f, maxFileTransferBytes+1))
		if err != nil {
			return fail(err)
		}
		isText := isLikelyText(data)
		raw, err := json.Marshal(map[string]interface{}{
			"path":    target,
			"name":    filepath.Base(target),
			"size":    len(data),
			"isText":  isText,
			"modTime": info.ModTime().UTC().Format("2006-01-02T15:04:05Z"),
		})
		if err != nil {
			return fail(err)
		}
		return agentproto.Frame{
			Payload: raw,
			Data:    base64.StdEncoding.EncodeToString(data),
		}

	case "write":
		target := filepath.Clean(strings.TrimSpace(p.Path))
		if target == "" || target == "." {
			return fail(errors.New("path is required"))
		}
		data, err := base64.StdEncoding.DecodeString(req.Data)
		if err != nil {
			return fail(errors.New("invalid base64 file content"))
		}
		if len(data) > maxFileTransferBytes {
			return fail(errors.New("file exceeds 8 MiB single-request limit"))
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return fail(err)
		}
		if err := os.WriteFile(target, data, 0o644); err != nil {
			return fail(err)
		}
		return okJSON(map[string]interface{}{
			"path": target,
			"size": len(data),
		})

	case "mkdir":
		target := filepath.Clean(strings.TrimSpace(p.Path))
		if target == "" || target == "." {
			return fail(errors.New("path is required"))
		}
		if err := os.MkdirAll(target, 0o755); err != nil {
			return fail(err)
		}
		return okJSON(map[string]interface{}{"path": target})

	case "rename":
		from := filepath.Clean(strings.TrimSpace(p.From))
		to := filepath.Clean(strings.TrimSpace(p.To))
		if from == "" || to == "" || from == "." || to == "." {
			return fail(errors.New("from and to paths are required"))
		}
		if err := os.Rename(from, to); err != nil {
			return fail(err)
		}
		return okJSON(map[string]interface{}{"from": from, "to": to})

	case "delete":
		target := filepath.Clean(strings.TrimSpace(p.Path))
		if target == "" || target == "." || target == "/" || (len(target) <= 3 && strings.HasSuffix(target, `:\`)) {
			return fail(errors.New("refusing to delete root path"))
		}
		if err := os.RemoveAll(target); err != nil {
			return fail(err)
		}
		return okJSON(map[string]interface{}{"path": target})

	default:
		return fail(errors.New("unsupported file action"))
	}
}

func isLikelyText(data []byte) bool {
	if len(data) == 0 {
		return true
	}
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	for _, b := range sample {
		if b == 0 {
			return false
		}
	}
	return utf8.Valid(sample)
}

func listWindowsDrives() []string {
	var drives []string
	for letter := 'A'; letter <= 'Z'; letter++ {
		root := string(letter) + `:\`
		if _, err := os.Stat(root); err == nil {
			drives = append(drives, root)
		}
	}
	if len(drives) == 0 {
		return []string{`C:\`}
	}
	return drives
}
