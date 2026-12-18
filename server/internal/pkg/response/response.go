package response

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	CodeOK           = 0
	CodeBadRequest   = 400
	CodeUnauthorized = 401
	CodeForbidden    = 403
	CodeNotFound     = 404
	CodeInternal     = 500
)

// Envelope matches the existing AuroraOps/HotGo web frontend contract.
type Envelope struct {
	Code      int         `json:"code"`
	Message   string      `json:"message"`
	Data      interface{} `json:"data,omitempty"`
	Error     interface{} `json:"error,omitempty"`
	Timestamp int64       `json:"timestamp"`
}

// PageData is the standard paginated list payload expected by web/.
type PageData struct {
	List       interface{} `json:"list"`
	Page       int         `json:"page"`
	PageSize   int         `json:"pageSize"`
	PageCount  int         `json:"pageCount"`
	TotalCount int64       `json:"totalCount"`
}

func OK(c *gin.Context, data interface{}) {
	c.JSON(http.StatusOK, Envelope{
		Code:      CodeOK,
		Message:   "操作成功",
		Data:      data,
		Timestamp: time.Now().Unix(),
	})
}

func OKMessage(c *gin.Context, message string, data interface{}) {
	c.JSON(http.StatusOK, Envelope{
		Code:      CodeOK,
		Message:   message,
		Data:      data,
		Timestamp: time.Now().Unix(),
	})
}

func Fail(c *gin.Context, code int, message string) {
	c.JSON(http.StatusOK, Envelope{
		Code:      code,
		Message:   message,
		Timestamp: time.Now().Unix(),
	})
}

func Abort(c *gin.Context, code int, message string) {
	c.AbortWithStatusJSON(http.StatusOK, Envelope{
		Code:      code,
		Message:   message,
		Timestamp: time.Now().Unix(),
	})
}

func NewPageData(list interface{}, page, pageSize int, total int64) PageData {
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 10
	}
	pageCount := int((total + int64(pageSize) - 1) / int64(pageSize))
	return PageData{
		List:       list,
		Page:       page,
		PageSize:   pageSize,
		PageCount:  pageCount,
		TotalCount: total,
	}
}
