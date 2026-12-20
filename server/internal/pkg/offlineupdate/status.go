package offlineupdate

import (
	"context"
	"io"
	"net/http"

	"auroraops/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type StagedStatus struct {
	State   string         `json:"state"`
	Summary *StagedSummary `json:"summary,omitempty"`
}

// StagedSummary is deliberately not the manifest, quarantine report,
// archive contents, or a reference to their filesystem location.
type StagedSummary struct {
	FormatVersion         int    `json:"formatVersion"`
	TargetVersion         string `json:"targetVersion"`
	ReleaseSequence       string `json:"releaseSequence"`
	VerifiedArtifacts     int    `json:"verifiedArtifacts"`
	VerifiedArtifactBytes uint64 `json:"verifiedArtifactBytes"`
	ArchiveBytes          int64  `json:"archiveBytes"`
}

type statusReaderAt struct {
	ctx       context.Context
	r         io.ReaderAt
	remaining int64
}

func (r *statusReaderAt) ReadAt(buf []byte, offset int64) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	if int64(len(buf)) > r.remaining {
		return 0, io.ErrUnexpectedEOF
	}
	r.remaining -= int64(len(buf))
	return r.r.ReadAt(buf, offset)
}

// Status is routed only behind Guard and current super-admin authorization.
func (h *HTTPHandler) Status(c *gin.Context) {
	if c.Request.ContentLength != 0 || len(c.Request.TransferEncoding) != 0 {
		response.Fail(c, response.CodeBadRequest, "离线升级状态请求不接受正文")
		return
	}
	result, code := h.readStatus(c.Request.Context())
	switch code {
	case 0:
		response.OK(c, result)
	case http.StatusConflict:
		response.Fail(c, code, "已有离线升级包正在验证")
	default:
		response.Fail(c, response.CodeBadRequest, "离线升级包不可用或验证失败")
	}
}

func (h *HTTPHandler) readStatus(ctx context.Context) (StagedStatus, int) {
	select {
	case h.busy <- struct{}{}:
		defer func() { <-h.busy }()
	default:
		return StagedStatus{}, http.StatusConflict
	}
	status, err := h.verifyStagedSlot(ctx)
	if err != nil {
		return StagedStatus{}, http.StatusBadRequest
	}
	// The verifier and quota lease have finished before any HTTP response write.
	return status, 0
}
