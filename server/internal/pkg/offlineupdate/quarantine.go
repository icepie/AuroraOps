package offlineupdate

import "errors"

var ErrQuarantineOccupied = errors.New("quarantine has a pending or verified package")

// QuarantineReport exposes verified metadata, not a path or download URL.
type QuarantineReport struct {
	Report
	ArchiveSHA256 string `json:"archiveSha256"`
	ArchiveBytes  int64  `json:"archiveBytes"`
}
