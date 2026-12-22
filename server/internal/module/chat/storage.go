package chat

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type LocalStorage struct {
	root string
}

func NewLocalStorage(root string) (*LocalStorage, error) {
	clean := filepath.Clean(strings.TrimSpace(root))
	if clean == "" || clean == "." {
		clean = filepath.Join("storage", "chat-attachments")
	}
	if err := os.MkdirAll(clean, 0o755); err != nil {
		return nil, fmt.Errorf("init chat storage %s: %w", clean, err)
	}
	return &LocalStorage{root: clean}, nil
}

func sanitizeFileName(name string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == ".." {
		return "attachment.bin"
	}
	return strings.Map(func(r rune) rune {
		switch r {
		case '<', '>', ':', '"', '/', '\\', '|', '?', '*':
			return '_'
		default:
			if r < 32 {
				return '_'
			}
			return r
		}
	}, base)
}

func detectAttachmentMeta(fileName string, head []byte, declaredMime string) (mimeType string, isImage bool) {
	ext := strings.ToLower(filepath.Ext(fileName))
	if ext != "" {
		if m := mime.TypeByExtension(ext); m != "" {
			mimeType = m
		}
	}
	if mimeType == "" && len(head) > 0 {
		mimeType = http.DetectContentType(head)
	}
	if mimeType == "" {
		mimeType = strings.TrimSpace(declaredMime)
	}
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	// Strip charset parameters for clean prefix check.
	if idx := strings.Index(mimeType, ";"); idx > 0 {
		mimeType = strings.TrimSpace(mimeType[:idx])
	}
	switch mimeType {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp":
		isImage = true
	}
	return mimeType, isImage
}

func (s *LocalStorage) Save(r io.Reader, origName string, declaredMime string) (storageKey, cleanName, mimeType string, size int64, isImage bool, err error) {
	cleanName = sanitizeFileName(origName)
	var rnd [16]byte
	if _, err = rand.Read(rnd[:]); err != nil {
		return "", "", "", 0, false, err
	}
	ext := strings.ToLower(filepath.Ext(cleanName))
	if len(ext) > 12 {
		ext = ""
	}
	storageKey = hex.EncodeToString(rnd[:]) + ext
	destPath := filepath.Join(s.root, storageKey)

	f, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return "", "", "", 0, false, err
	}
	cleanup := true
	defer func() {
		_ = f.Close()
		if cleanup {
			_ = os.Remove(destPath)
		}
	}()

	limited := io.LimitReader(r, MaxAttachmentBytes+1)
	head := make([]byte, 512)
	n, readErr := io.ReadFull(limited, head)
	if readErr != nil && readErr != io.EOF && readErr != io.ErrUnexpectedEOF {
		return "", "", "", 0, false, readErr
	}
	head = head[:n]
	if n > 0 {
		if _, err = f.Write(head); err != nil {
			return "", "", "", 0, false, err
		}
	}
	rest, err := io.Copy(f, limited)
	if err != nil {
		return "", "", "", 0, false, err
	}
	size = int64(n) + rest
	if size == 0 {
		return "", "", "", 0, false, fmt.Errorf("附件内容不能为空")
	}
	if size > MaxAttachmentBytes {
		return "", "", "", 0, false, fmt.Errorf("附件大小不能超过 %d MiB", MaxAttachmentBytes>>20)
	}
	mimeType, isImage = detectAttachmentMeta(cleanName, head, declaredMime)
	cleanup = false
	return storageKey, cleanName, mimeType, size, isImage, nil
}

func (s *LocalStorage) OpenPath(storageKey string) (string, error) {
	base := filepath.Base(strings.TrimSpace(storageKey))
	if base == "" || base == "." || base == ".." || base != storageKey {
		return "", fmt.Errorf("invalid storage key")
	}
	return filepath.Join(s.root, base), nil
}

func (s *LocalStorage) OpenFile(storageKey string) (*os.File, error) {
	p, err := s.OpenPath(storageKey)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

func (s *LocalStorage) Delete(storageKey string) {
	p, err := s.OpenPath(storageKey)
	if err != nil {
		return
	}
	_ = os.Remove(p)
}
