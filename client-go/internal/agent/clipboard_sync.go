package agent

import (
	"crypto/rand"
	"encoding/hex"
	"hash/fnv"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	clipboardReceiptTTL   = 5 * time.Second
	clipboardOfferTTL     = 5 * time.Minute
	maxClipboardPullBytes = 32 << 20 // 32 MiB safety cap per on-demand pull
)

// ClipboardFileEntry describes a file offered via clipboard metadata without
// transferring its contents until the peer explicitly pastes/pulls it.
type ClipboardFileEntry struct {
	Name  string `json:"name"`
	Size  int64  `json:"size"`
	IsDir bool   `json:"isDir,omitempty"`
}

type clipboardOfferRecord struct {
	OfferID   string
	CreatedAt time.Time
	Files     map[string]string // sanitized name -> local absolute path
	Entries   []ClipboardFileEntry
}

// ClipboardGuard provides write-receipt echo suppression (preventing A->B->A
// clipboard sync loops) and on-demand clipboard file offer/pull management.
type ClipboardGuard struct {
	mu           sync.Mutex
	lastWriteSum uint64
	lastWriteExp time.Time
	offers       map[string]*clipboardOfferRecord
}

func NewClipboardGuard() *ClipboardGuard {
	return &ClipboardGuard{
		offers: make(map[string]*clipboardOfferRecord),
	}
}

func clipboardHash(text string) uint64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(text))
	return h.Sum64()
}

// RecordRemoteWrite remembers the fingerprint of text written from the remote
// peer so a subsequent local clipboard read does not echo it back.
func (g *ClipboardGuard) RecordRemoteWrite(text string, now time.Time) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.lastWriteSum = clipboardHash(text)
	g.lastWriteExp = now.Add(clipboardReceiptTTL)
}

// ShouldSuppressEcho reports whether text matches a recent remote write receipt.
func (g *ClipboardGuard) ShouldSuppressEcho(text string, now time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.lastWriteSum == 0 || now.After(g.lastWriteExp) {
		return false
	}
	return clipboardHash(text) == g.lastWriteSum
}

// RegisterFileOffer registers local files for on-demand clipboard paste without
// reading their contents upfront.
func (g *ClipboardGuard) RegisterFileOffer(paths []string, now time.Time) (string, []ClipboardFileEntry) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.pruneExpiredLocked(now)

	var idBytes [8]byte
	_, _ = rand.Read(idBytes[:])
	offerID := hex.EncodeToString(idBytes[:])

	rec := &clipboardOfferRecord{
		OfferID:   offerID,
		CreatedAt: now,
		Files:     make(map[string]string, len(paths)),
	}
	for _, raw := range paths {
		abs, err := filepath.Abs(raw)
		if err != nil {
			continue
		}
		info, err := os.Stat(abs)
		if err != nil {
			continue
		}
		name := filepath.Base(abs)
		if name == "" || name == "." || name == ".." {
			continue
		}
		rec.Files[name] = abs
		rec.Entries = append(rec.Entries, ClipboardFileEntry{
			Name:  name,
			Size:  info.Size(),
			IsDir: info.IsDir(),
		})
	}
	if len(rec.Entries) == 0 {
		return "", nil
	}
	g.offers[offerID] = rec
	return offerID, rec.Entries
}

// PullOfferedFile reads the bytes of a previously offered file on demand.
// Only files explicitly registered in the offer can be read (no arbitrary path access).
func (g *ClipboardGuard) PullOfferedFile(offerID, name string, now time.Time) ([]byte, error) {
	g.mu.Lock()
	g.pruneExpiredLocked(now)
	rec := g.offers[offerID]
	var targetPath string
	if rec != nil {
		targetPath = rec.Files[name]
	}
	g.mu.Unlock()

	if targetPath == "" {
		return nil, os.ErrNotExist
	}
	info, err := os.Stat(targetPath)
	if err != nil {
		return nil, err
	}
	if info.IsDir() || info.Size() > maxClipboardPullBytes {
		return nil, os.ErrInvalid
	}
	return os.ReadFile(targetPath)
}

func (g *ClipboardGuard) pruneExpiredLocked(now time.Time) {
	for id, rec := range g.offers {
		if now.Sub(rec.CreatedAt) > clipboardOfferTTL {
			delete(g.offers, id)
		}
	}
}
