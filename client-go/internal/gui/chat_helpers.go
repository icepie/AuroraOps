//go:build !nogui && !android && ((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

import (
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/ipc"
	"auroraops-client/internal/state"
	cryButton "github.com/ELY-Open-Source/CrychicUI/button"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

func (a *auroraApp) openChat() {
	a.mu.Lock()
	a.page = "chat"
	a.mu.Unlock()
	a.showWindow()
	a.notifyUI()
}

func (a *auroraApp) sendNativeNotification(parent context.Context, m state.ChatMessage, title, body string) error {
	notification := mygo.NewNotification(mygo.NotificationOptions{
		ID:    fmt.Sprintf("aurora-msg-%d", m.ID),
		Title: title,
		Body:  body,
		Group: "auroraops-chat",
	})
	notification.OnClick(a.openChat)
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	return notification.ShowContext(ctx)
}

func openPathInOS(path string) {
	if strings.TrimSpace(path) == "" {
		return
	}
	switch runtime.GOOS {
	case "windows":
		_ = exec.Command("cmd", "/C", "start", "", path).Start()
	case "darwin":
		_ = exec.Command("open", path).Start()
	default:
		_ = exec.Command("xdg-open", path).Start()
	}
}

type chatHistoryResult struct {
	Messages    []state.ChatMessage `json:"messages"`
	UnreadCount int                 `json:"unreadCount"`
}

type chatDownloadResult struct {
	Path      string `json:"path"`
	SizeBytes int64  `json:"sizeBytes"`
}

func (a *auroraApp) subscribeEvents(ctx context.Context) {
	delay := time.Second
	initialized := false
	for ctx.Err() == nil {
		err := a.ipcClient.SubscribeEvents(ctx, func(event ipc.Event) {
			delay = time.Second
			if event == ipc.EventSnapshot || event == ipc.EventState {
				a.syncServiceStatus(event == ipc.EventSnapshot)
				if !initialized {
					initialized = true
					a.mu.Lock()
					needsDiscovery := a.serviceOnline && !a.status.Enrolled
					a.mu.Unlock()
					if needsDiscovery {
						go a.refreshNearbyServers()
					}
				}
			}
			if event == ipc.EventSnapshot || event == ipc.EventChat {
				a.refreshChat()
				a.notifyUI()
			}
		})
		if ctx.Err() != nil {
			return
		}
		a.mu.Lock()
		a.serviceOnline = false
		a.serviceErr = "后台服务事件连接已断开"
		if err != nil {
			a.serviceErr = err.Error()
		}
		a.mu.Unlock()
		a.updateTrayStatus(false, state.PublicStatus{})
		a.notifyUI()
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			delay = min(delay*2, 15*time.Second)
		}
	}
}
func (a *auroraApp) refreshChat() {
	// Serialize history reads so a slower refresh cannot overwrite newer data.
	a.chatRefreshMu.Lock()
	defer a.chatRefreshMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	var hist chatHistoryResult
	if err := a.ipcClient.Call(ctx, ipc.MethodChatHistory, nil, &hist); err != nil {
		return
	}

	a.mu.Lock()
	a.chatMessages = hist.Messages
	a.chatUnread = hist.UnreadCount
	a.mu.Unlock()

	select {
	case a.chatNotify <- struct{}{}:
	default:
	}
}

func (a *auroraApp) runChatNotifications(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-a.chatNotify:
		}
		for !a.notifyChat(ctx) {
			timer := time.NewTimer(10 * time.Second)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
	}
}

func (a *auroraApp) notifyChat(ctx context.Context) bool {
	a.mu.Lock()
	pending := append([]state.ChatMessage(nil), a.chatMessages...)
	a.mu.Unlock()
	sort.Slice(pending, func(i, j int) bool { return pending[i].ID < pending[j].ID })
	for _, m := range pending {
		if m.Direction != "s2c" || m.ID <= a.lastNotifiedMsgID {
			continue
		}
		if m.DeliveryState == "acked" || m.DeliveryState == "read" {
			a.lastNotifiedMsgID = m.ID
			continue
		}
		title := "AuroraOps 新消息"
		if m.Level == "urgent" {
			title = "AuroraOps 紧急通知"
		}
		body := strings.TrimSpace(m.Content)
		if body == "" && m.Attachment != nil {
			body = "收到附件: " + m.Attachment.FileName
		}
		if body == "" {
			body = "您有一条新的运维通知"
		}
		if err := a.sendNativeNotification(ctx, m, title, body); err != nil {
			a.logs.Append("WARN", "系统通知发送失败: "+err.Error())
			return false
		}
		a.lastNotifiedMsgID = m.ID
	}
	return true
}

func formatChatTime(iso string) string {
	iso = strings.TrimSpace(iso)
	if t, err := time.Parse(time.RFC3339Nano, iso); err == nil {
		loc := t.Local()
		now := time.Now()
		if loc.Year() == now.Year() && loc.YearDay() == now.YearDay() {
			return loc.Format("15:04")
		}
		return loc.Format("01-02 15:04")
	}
	return iso
}

func (a *auroraApp) stageChatFile(first string) {
	first = strings.TrimSpace(first)
	if first == "" {
		return
	}
	if info, err := os.Stat(first); err == nil && info.Size() > 20<<20 {
		a.enqueueToast("warn", "单个附件不能超过 20 MB")
		a.notifyUI()
		return
	}
	var thumb *ui.Bitmap
	if raw, err := os.ReadFile(first); err == nil && len(raw) <= 20<<20 {
		if bmp, err := ui.DecodeBitmap(raw); err == nil {
			thumb = bmp
		}
	}
	a.mu.Lock()
	a.chatStagedPath = first
	a.chatStagedBytes = nil
	a.chatStagedName = ""
	a.chatStagedThumb = thumb
	a.mu.Unlock()
	a.enqueueToast("info", "已选择待发送文件: "+filepath.Base(first))
	a.notifyUI()
}

func (a *auroraApp) handleDroppedFiles(paths []string) {
	if len(paths) == 0 {
		return
	}
	a.stageChatFile(paths[0])
}

func (a *auroraApp) pickFileForChat() {
	go func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent: a.window,
			Title:  "选择要发送的文件或图片",
		})
		if err != nil || len(paths) == 0 {
			return
		}
		a.stageChatFile(paths[0])
	}()
}

func (a *auroraApp) pasteClipboardForChat(c *ui.Context) {
	clipboard := c.Services()
	const png = transfer.Format("image/png")
	data := clipboard.ReadClipboardData(png)
	if b, err := data.Read(png); err == nil && len(b) > 0 {
		thumb, _ := ui.DecodeBitmap(b)
		a.mu.Lock()
		a.chatStagedBytes = b
		a.chatStagedName = "clipboard.png"
		a.chatStagedPath = ""
		a.chatStagedThumb = thumb
		a.mu.Unlock()
		a.enqueueToast("info", "已从剪贴板粘贴截图 (clipboard.png)")
		a.notifyUI()
		return
	}
	if files, err := clipboard.ReadClipboardData().Files(); err == nil && len(files) > 0 {
		a.handleDroppedFiles(files)
		return
	}
	if txt := clipboard.ReadClipboard(); txt != "" {
		a.chatDraft += txt
		a.enqueueToast("info", "已粘贴剪贴板文本")
		a.notifyUI()
		return
	}
	a.enqueueToast("warn", "剪贴板为空")
	a.notifyUI()
}

func (a *auroraApp) sendChatMessage() {
	draftBeforeSend := a.chatDraft
	draft := strings.TrimSpace(draftBeforeSend)
	a.mu.Lock()
	stagedPath := strings.TrimSpace(a.chatStagedPath)
	stagedBytes := a.chatStagedBytes
	stagedName := a.chatStagedName
	a.mu.Unlock()

	if draft == "" && stagedPath == "" && len(stagedBytes) == 0 {
		a.enqueueToast("warn", "请输入消息或选择附件")
		a.notifyUI()
		return
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()

		var attID uint64
		var attRec *state.ChatAttachment
		if len(stagedBytes) > 0 {
			var att enrollclient.ChatAttachmentResponse
			err := a.ipcClient.Call(ctx, ipc.MethodChatUpload, map[string]any{
				"fileName":    stagedName,
				"bytesBase64": base64.StdEncoding.EncodeToString(stagedBytes),
			}, &att)
			if err != nil {
				a.enqueueToast("error", "附件上传失败: "+err.Error())
				a.notifyUI()
				return
			}
			attID = att.ID
			attRec = &state.ChatAttachment{
				ID: att.ID, FileName: att.FileName, MimeType: att.MimeType,
				SizeBytes: att.SizeBytes, IsImage: att.IsImage, ClientURL: att.ClientURL,
			}
		} else if stagedPath != "" {
			var att enrollclient.ChatAttachmentResponse
			err := a.ipcClient.Call(ctx, ipc.MethodChatUpload, map[string]any{
				"filePath": stagedPath,
			}, &att)
			if err != nil {
				a.enqueueToast("error", "文件上传失败: "+err.Error())
				a.notifyUI()
				return
			}
			attID = att.ID
			attRec = &state.ChatAttachment{
				ID: att.ID, FileName: att.FileName, MimeType: att.MimeType,
				SizeBytes: att.SizeBytes, IsImage: att.IsImage, ClientURL: att.ClientURL,
			}
		}

		var sent state.ChatMessage
		err := a.ipcClient.Call(ctx, ipc.MethodChatSend, map[string]any{
			"content":      draft,
			"attachmentId": attID,
			"attachment":   attRec,
			"level":        "info",
		}, &sent)
		if err != nil {
			a.enqueueToast("error", "发送失败: "+err.Error())
			a.notifyUI()
			return
		}
		a.mu.Lock()
		a.chatStagedPath = ""
		a.chatStagedBytes = nil
		a.chatStagedName = ""
		a.chatStagedThumb = nil
		a.mu.Unlock()
		if a.window != nil {
			a.window.Update(func() {
				if a.chatDraft == draftBeforeSend {
					a.chatDraft = ""
				}
			})
		}
		a.refreshChat()
		a.enqueueToast("success", "消息已发送")
		a.notifyUI()
	}()
}

func (a *auroraApp) requestSupport() {
	noteBeforeSend := a.supportNote
	note := strings.TrimSpace(noteBeforeSend)
	a.mu.Lock()
	kind := a.supportKind
	urgency := a.supportUrgency
	a.mu.Unlock()
	if kind == "" {
		kind = "desktop"
	}
	if urgency == "" {
		urgency = "normal"
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		var msg state.ChatMessage
		if err := a.ipcClient.Call(ctx, ipc.MethodSupportRequest, map[string]any{
			"kind":    kind,
			"urgency": urgency,
			"note":    note,
		}, &msg); err != nil {
			a.enqueueToast("error", "申请失败: "+err.Error())
			a.notifyUI()
			return
		}
		if a.window != nil {
			a.window.Update(func() {
				if a.supportNote == noteBeforeSend {
					a.supportNote = ""
				}
			})
		}
		a.refreshChat()
		a.enqueueToast("success", "远程协助申请已发送给管理员")
		a.notifyUI()
	}()
}

func (a *auroraApp) cancelSupport(msgID uint64) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := a.ipcClient.Call(ctx, ipc.MethodSupportCancel, map[string]any{"messageId": msgID}, nil); err != nil {
			a.enqueueToast("error", "撤销失败: "+err.Error())
			a.notifyUI()
			return
		}
		a.refreshChat()
		a.enqueueToast("info", "已撤销远程协助申请")
		a.notifyUI()
	}()
}

func (a *auroraApp) ackChatMessage(msgID uint64) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := a.ipcClient.Call(ctx, ipc.MethodChatAck, map[string]any{"messageId": msgID}, nil); err != nil {
			a.enqueueToast("error", "确认失败: "+err.Error())
			a.notifyUI()
			return
		}
		a.refreshChat()
		a.enqueueToast("success", "已确认收到")
		a.notifyUI()
	}()
}

func (a *auroraApp) downloadChatAttachment(attID uint64, fileName string) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		var res chatDownloadResult
		if err := a.ipcClient.Call(ctx, ipc.MethodChatDownload, map[string]any{
			"attachmentId": attID,
			"fileName":     fileName,
		}, &res); err != nil {
			a.enqueueToast("error", "下载失败: "+err.Error())
			a.notifyUI()
			return
		}
		var thumb *ui.Bitmap
		if raw, err := os.ReadFile(res.Path); err == nil {
			if bmp, err := ui.DecodeBitmap(raw); err == nil {
				thumb = bmp
			}
		}
		a.mu.Lock()
		if a.chatDownloadedPaths == nil {
			a.chatDownloadedPaths = map[uint64]string{}
		}
		if a.chatThumbCache == nil {
			a.chatThumbCache = map[uint64]*ui.Bitmap{}
		}
		a.chatDownloadedPaths[attID] = res.Path
		if thumb != nil {
			a.chatThumbCache[attID] = thumb
		}
		a.mu.Unlock()
		openPathInOS(res.Path)
		a.enqueueToast("success", "已下载: "+res.Path)
		a.notifyUI()
	}()
}

func (a *auroraApp) clearLocalChat() {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := a.ipcClient.Call(ctx, ipc.MethodChatClearLocal, nil, nil); err != nil {
			a.enqueueToast("error", "清空失败: "+err.Error())
			a.notifyUI()
			return
		}
		a.mu.Lock()
		a.chatMessages = nil
		a.chatUnread = 0
		a.mu.Unlock()
		a.enqueueToast("info", "已清空本地会话记录")
		a.notifyUI()
	}()
}

func (a *auroraApp) renderChatPage(c *ui.Context, t *ui.Theme) {
	a.mu.Lock()
	msgs := append([]state.ChatMessage(nil), a.chatMessages...)
	kind := a.supportKind
	if kind == "" {
		kind = "desktop"
	}
	urgency := a.supportUrgency
	if urgency == "" {
		urgency = "normal"
	}
	showSupport := a.showSupportBar
	stagedPath := a.chatStagedPath
	stagedBytesLen := len(a.chatStagedBytes)
	stagedName := a.chatStagedName
	stagedThumb := a.chatStagedThumb
	downloaded := make(map[uint64]string, len(a.chatDownloadedPaths))
	for k, v := range a.chatDownloadedPaths {
		downloaded[k] = v
	}
	thumbs := make(map[uint64]*ui.Bitmap, len(a.chatThumbCache))
	for k, v := range a.chatThumbCache {
		thumbs[k] = v
	}
	a.mu.Unlock()

	ui.Column(c).FillWidth().Grow(1).MinHeight(0).AlignItems(ui.Stretch).Children(func() {
		// Chat actions
		ui.Row(c).FillWidth().Padding(12, 18).Gap(8).Wrap().AlignItems(ui.Center).Background(t.Surface).BorderWidth(0, 0, 1, 0).BorderColor(t.Border).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "协助与消息").FontSize(15).Bold().TextColor(t.Text)
				width, _ := c.Size()
				if width >= 850 {
					ui.Text(c, "1 对 1 实时会话 · 支持拖拽与剪贴板").FontSize(12).TextColor(t.TextMuted)
				}
			})
			ui.Box(c).Grow(1)
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				supLabel := "申请远程协助"
				if showSupport {
					supLabel = "收起协助"
				}
				if cryButton.Outline(c, supLabel).Height(28).Padding(0, 12).Clicked() {
					a.mu.Lock()
					a.showSupportBar = !a.showSupportBar
					a.mu.Unlock()
					a.notifyUI()
				}
				if cryButton.Outline(c, "刷新").Height(28).Padding(0, 10).Clicked() {
					go func() { a.refreshChat(); a.notifyUI() }()
				}
				if cryButton.Outline(c, "清空").Height(28).Padding(0, 10).Clicked() {
					a.clearLocalChat()
				}
			})
		})

		// Remote assistance request
		if showSupport {
			ui.Row(c).FillWidth().Padding(10, 18).Gap(8).Wrap().AlignItems(ui.Center).Background(t.Background).BorderWidth(0, 0, 1, 0).BorderColor(t.Border).Children(func() {
				for _, option := range []struct {
					key, label, current string
					value               *string
				}{
					{"desktop", "远程桌面", kind, &a.supportKind},
					{"terminal", "远程终端", kind, &a.supportKind},
					{"normal", "普通", urgency, &a.supportUrgency},
					{"urgent", "紧急", urgency, &a.supportUrgency},
				} {
					appearance := cryButton.Outline
					label := option.label
					if option.current == option.key {
						appearance = cryButton.Solid
						label = "● " + label
					}
					if appearance(c.Key("support-"+option.key), label).Height(28).Padding(0, 10).Clicked() {
						a.mu.Lock()
						*option.value = option.key
						a.mu.Unlock()
						a.notifyUI()
					}
				}
				ui.TextInput(c, &a.supportNote).Placeholder("简要描述问题（可选）...").MinWidth(120).Grow(1).Height(30).Padding(0, 10).Radius(8).Background(t.Surface).BorderWidth(1).BorderColor(t.Border)
				if cryButton.Solid(c, "发送申请").Height(30).Padding(0, 12).Clicked() {
					a.requestSupport()
					a.mu.Lock()
					a.showSupportBar = false
					a.mu.Unlock()
					a.notifyUI()
				}
			})
		}

		// Conversation
		ui.Scroll(c).FillWidth().Grow(1).MinHeight(0).AlignItems(ui.Stretch).Children(func() {
			ui.Column(c).FillWidth().Padding(18, 20).Gap(12).AlignItems(ui.Stretch).Children(func() {
				if len(msgs) == 0 {
					ui.Column(c).FillWidth().Padding(36, 16).Gap(6).AlignItems(ui.Center).Children(func() {
						ui.Text(c, "暂无会话记录").FontSize(14).Bold().TextColor(t.Text)
						ui.Text(c, "在下方输入消息、拖拽文件到窗口或点击粘贴剪贴板，也可以点击右上角「申请远程协助」。").
							FontSize(12).TextColor(t.TextMuted)
					})
				} else {
					for _, msg := range msgs {
						message := c.Key(strconv.FormatUint(msg.ID, 10))
						isClient := msg.Direction == "c2s"
						align := ui.Start
						bg := t.Surface
						if isClient {
							align = ui.End
							bg = t.Accent.Alpha(0.12)
						}
						ui.Column(message).FillWidth().Gap(3).AlignItems(align).Children(func() {
							ui.Column(c).MaxWidth(540).Padding(10, 14).Gap(5).Radius(14).Background(bg).AlignItems(ui.Start).Children(func() {
								if msg.MsgType == "support_request" {
									kindLabel := "远程桌面"
									if msg.SupportKind == "terminal" {
										kindLabel = "远程终端"
									}
									stLabel := msg.SupportStatus
									switch msg.SupportStatus {
									case "pending":
										stLabel = "待管理员接单"
									case "accepted":
										stLabel = "管理员已接单"
									case "rejected":
										stLabel = "已拒绝"
									case "completed":
										stLabel = "协助已完成"
									case "cancelled":
										stLabel = "已取消"
									}
									ui.Text(c, fmt.Sprintf("远程协助（%s）· %s", kindLabel, stLabel)).
										FontSize(12).Bold().TextColor(t.Accent)
									if msg.HandlerName != "" {
										ui.Text(c, "处理人: "+msg.HandlerName).FontSize(12).TextColor(t.Text)
									}
									if msg.RejectReason != "" {
										ui.Text(c, "说明: "+msg.RejectReason).FontSize(12).TextColor(t.Danger)
									}
									if msg.SupportStatus == "pending" && msg.ID > 0 {
										id := msg.ID
										if cryButton.Outline(c, "撤销申请").Height(26).Padding(0, 10).Clicked() {
											a.cancelSupport(id)
										}
									}
								}

								if strings.TrimSpace(msg.Content) != "" {
									ui.Text(c, msg.Content).FontSize(13).TextColor(t.Text)
								}

								if msg.Attachment != nil {
									att := *msg.Attachment
									if bmp, ok := thumbs[att.ID]; ok && bmp != nil {
										ui.Image(c, bmp).Width(196).Height(124).Radius(8)
									}
									ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
										ui.Text(c, fmt.Sprintf("📎 %s (%.1f KB)", att.FileName, float64(att.SizeBytes)/1024.0)).
											FontSize(12).TextColor(t.Text)
										if saved, ok := downloaded[att.ID]; ok && saved != "" {
											p := saved
											if cryButton.Outline(c, "打开").Height(24).Padding(0, 10).Clicked() {
												openPathInOS(p)
											}
										} else {
											aid, fname := att.ID, att.FileName
											if cryButton.Outline(c, "下载并打开").Height(24).Padding(0, 10).Clicked() {
												a.downloadChatAttachment(aid, fname)
											}
										}
									})
								}

								if msg.Direction == "s2c" && msg.RequireAck && msg.DeliveryState != "acked" && msg.ID > 0 {
									id := msg.ID
									if cryButton.Solid(c, "确认收到").Height(26).Padding(0, 12).Clicked() {
										a.ackChatMessage(id)
									}
								}
							})

							who := msg.SenderName
							if who == "" {
								if isClient {
									who = "本机"
								} else {
									who = "管理员"
								}
							}
							tag := ""
							if msg.Level == "urgent" {
								tag = " · 紧急"
							} else if msg.Level == "warn" {
								tag = " · 提醒"
							}
							ui.Text(c, fmt.Sprintf("%s%s · %s", who, tag, formatChatTime(msg.CreatedAt))).
								FontSize(11).TextColor(t.TextMuted)
						})
					}
				}
			})
		})

		// Composer
		ui.Column(c).FillWidth().Padding(10, 16, 14, 16).AlignItems(ui.Stretch).Children(func() {
			ui.Column(c).FillWidth().Padding(12, 14).Gap(8).Radius(16).Background(t.Surface).BorderWidth(1).BorderColor(t.Border).AlignItems(ui.Stretch).Children(func() {
				if stagedBytesLen > 0 {
					ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
						if stagedThumb != nil {
							ui.Image(c, stagedThumb).Width(44).Height(32).Radius(6)
						}
						ui.Text(c, fmt.Sprintf("📎 %s (%.1f KB)", stagedName, float64(stagedBytesLen)/1024.0)).
							FontSize(12).TextColor(t.Accent)
						if cryButton.Outline(c, "移除").Height(24).Padding(0, 8).Clicked() {
							a.mu.Lock()
							a.chatStagedBytes = nil
							a.chatStagedName = ""
							a.chatStagedThumb = nil
							a.mu.Unlock()
							a.notifyUI()
						}
					})
				} else if stagedPath != "" {
					ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
						if stagedThumb != nil {
							ui.Image(c, stagedThumb).Width(44).Height(32).Radius(6)
						}
						ui.Text(c, "📎 "+stagedPath).FontSize(12).TextColor(t.Accent)
						if cryButton.Outline(c, "移除").Height(24).Padding(0, 8).Clicked() {
							a.mu.Lock()
							a.chatStagedPath = ""
							a.chatStagedThumb = nil
							a.mu.Unlock()
							a.notifyUI()
						}
					})
				}

				ui.TextInput(c, &a.chatDraft).Placeholder("输入消息，支持选择文件、拖拽文件或粘贴剪贴板...").FillWidth().Height(36).Padding(0, 6).Radius(8).Background(ui.Color{}).BorderWidth(0)
				ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
					if cryButton.Outline(c, "+ 选择文件").Height(30).Padding(0, 12).Clicked() {
						a.pickFileForChat()
					}
					if cryButton.Outline(c, "粘贴剪贴板").Height(30).Padding(0, 12).Clicked() {
						a.pasteClipboardForChat(c)
					}
					ui.Box(c).Grow(1)
					if cryButton.Solid(c, "发送").Height(30).Padding(0, 16).Clicked() {
						a.sendChatMessage()
					}
				})
			})
		})
	})
}
