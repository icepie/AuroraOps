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
	"strings"
	"time"

	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/ipc"
	"auroraops-client/internal/state"
	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
	cryButton "github.com/icepie/CrychicUI/button"
)

func (a *auroraApp) openChat() {
	a.mu.Lock()
	a.page = "chat"
	a.mu.Unlock()
	a.showWindow()
	a.notifyUI()
}

func (a *auroraApp) sendNativeNotification(parent context.Context, m state.ChatMessage, title, body string) error {
	level := mygo.NotificationActive
	if m.Level == "urgent" {
		level = mygo.NotificationTimeSensitive
	}
	notification := mygo.NewNotification(mygo.NotificationOptions{
		ID:    fmt.Sprintf("aurora-msg-%d", m.ID),
		Title: title,
		Body:  body,
		Level: level,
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

func (a *auroraApp) pasteClipboardForChat() {
	if a.uiCtx == nil {
		return
	}
	cb := a.uiCtx.Clipboard()
	data := cb.Data(transfer.Format("image/png"))
	if b, err := data.Read(transfer.Format("image/png")); err == nil && len(b) > 0 {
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
	if files, err := cb.Data().Files(); err == nil && len(files) > 0 {
		a.handleDroppedFiles(files)
		return
	}
	if txt := cb.Text(); txt != "" {
		if a.chatDraftSig != nil {
			a.chatDraftSig.Set(a.chatDraftSig.Peek() + txt)
		}
		a.enqueueToast("info", "已粘贴剪贴板文本")
		a.notifyUI()
		return
	}
	a.enqueueToast("warn", "剪贴板为空")
	a.notifyUI()
}

func (a *auroraApp) sendChatMessage() {
	draft := ""
	if a.chatDraftSig != nil {
		draft = strings.TrimSpace(a.chatDraftSig.Peek())
	}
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
				if a.chatDraftSig != nil {
					a.chatDraftSig.Set("")
				}
			})
		}
		a.refreshChat()
		a.enqueueToast("success", "消息已发送")
		a.notifyUI()
	}()
}

func (a *auroraApp) requestSupport() {
	note := ""
	if a.supportNoteSig != nil {
		note = strings.TrimSpace(a.supportNoteSig.Peek())
	}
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
				if a.supportNoteSig != nil {
					a.supportNoteSig.Set("")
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

func (a *auroraApp) renderChatPage() {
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

	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Align(s.Stretch)).Children(func() {
		// 1. Compact Chat Header
		ui.Row().Style(
			s.Width(s.Fill), s.Padding(12, 18), s.Align(s.Center),
			s.Background(s.Palette.Surface), s.BorderWidth(0, 0, 1, 0), s.BorderColor(s.Palette.Border),
		).Children(func() {
			ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
				ui.Text("协助与消息").Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
				ui.Text("1 对 1 实时会话 · 支持拖拽与剪贴板").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
			})
			ui.Spacer()
			ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
				supLabel := "申请远程协助"
				if showSupport {
					supLabel = "收起协助"
				}
				cryButton.Outline(supLabel).Style(s.Height(28), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.showSupportBar = !a.showSupportBar; a.mu.Unlock(); a.bumpOnUI()
				})
				cryButton.Outline("刷新").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
					go func() { a.refreshChat(); a.notifyUI() }()
				})
				cryButton.Outline("清空").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
					a.clearLocalChat()
				})
			})
		})

		// Optional collapsible quick support request bar
		if showSupport {
			ui.Row().Style(
				s.Width(s.Fill), s.Padding(10, 18), s.Gap(8), s.Align(s.Center),
				s.Background(s.Palette.Background), s.BorderWidth(0, 0, 1, 0), s.BorderColor(s.Palette.Border),
			).Children(func() {
				if kind == "desktop" {
					cryButton.Solid("● 远程桌面").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
						a.mu.Lock(); a.supportKind = "desktop"; a.mu.Unlock(); a.bumpOnUI()
					})
				} else {
					cryButton.Outline("远程桌面").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
						a.mu.Lock(); a.supportKind = "desktop"; a.mu.Unlock(); a.bumpOnUI()
					})
				}
				if kind == "terminal" {
					cryButton.Solid("● 远程终端").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
						a.mu.Lock(); a.supportKind = "terminal"; a.mu.Unlock(); a.bumpOnUI()
					})
				} else {
					cryButton.Outline("远程终端").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
						a.mu.Lock(); a.supportKind = "terminal"; a.mu.Unlock(); a.bumpOnUI()
					})
				}
				if urgency == "normal" {
					cryButton.Solid("● 普通").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
						a.mu.Lock(); a.supportUrgency = "normal"; a.mu.Unlock(); a.bumpOnUI()
					})
				} else {
					cryButton.Outline("普通").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
						a.mu.Lock(); a.supportUrgency = "normal"; a.mu.Unlock(); a.bumpOnUI()
					})
				}
				if urgency == "urgent" {
					cryButton.Solid("● 紧急").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
						a.mu.Lock(); a.supportUrgency = "urgent"; a.mu.Unlock(); a.bumpOnUI()
					})
				} else {
					cryButton.Outline("紧急").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
						a.mu.Lock(); a.supportUrgency = "urgent"; a.mu.Unlock(); a.bumpOnUI()
					})
				}
				if a.supportNoteSig != nil {
					ui.TextInput(a.supportNoteSig).Placeholder("简要描述问题（可选）...").Style(
						s.Grow(1), s.Height(30), s.Padding(0, 10), s.Radius(8),
						s.Background(s.Palette.Surface), s.BorderWidth(1), s.BorderColor(s.Palette.Border),
					)
				}
				cryButton.Solid("发送申请").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.requestSupport()
					a.mu.Lock(); a.showSupportBar = false; a.mu.Unlock(); a.bumpOnUI()
				})
			})
		}

		// 2. Scrollable Chat Stream (Left/Right Bubbles)
		ui.ScrollView().Style(s.Width(s.Fill), s.Grow(1), s.MinHeight(0), s.Align(s.Stretch)).Children(func() {
			ui.Column().Style(s.Width(s.Fill), s.Padding(18, 20), s.Gap(12), s.Align(s.Stretch)).Children(func() {
				if len(msgs) == 0 {
					ui.Column().Style(s.Width(s.Fill), s.Padding(36, 16), s.Gap(6), s.Align(s.Center)).Children(func() {
						ui.Text("暂无会话记录").Style(s.FontSize(14), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
						ui.Text("在下方输入消息、拖拽文件到窗口或点击粘贴剪贴板，也可以点击右上角「申请远程协助」。").
							Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
					})
				} else {
					for _, m := range msgs {
						msg := m
						isClient := msg.Direction == "c2s"
						align := s.Start
						bg := s.Palette.Surface
						if isClient {
							align = s.End
							bg = s.Palette.Accent.Alpha(0.12)
						}
						ui.Column().Style(s.Width(s.Fill), s.Gap(3), s.Align(align)).Children(func() {
							ui.Column().Style(
								s.MaxWidth(540), s.Padding(10, 14), s.Gap(5), s.Radius(14),
								s.Background(bg), s.Align(s.Start),
							).Children(func() {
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
									ui.Text(fmt.Sprintf("远程协助（%s）· %s", kindLabel, stLabel)).
										Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(s.Palette.Accent))
									if msg.HandlerName != "" {
										ui.Text("处理人: " + msg.HandlerName).Style(s.FontSize(12), s.TextColor(s.Palette.Text))
									}
									if msg.RejectReason != "" {
										ui.Text("说明: " + msg.RejectReason).Style(s.FontSize(12), s.TextColor(s.Palette.Danger))
									}
									if msg.SupportStatus == "pending" && msg.ID > 0 {
										id := msg.ID
										cryButton.Outline("撤销申请").Style(s.Height(26), s.Padding(0, 10)).OnClick(func() {
											a.cancelSupport(id)
										})
									}
								}

								if strings.TrimSpace(msg.Content) != "" {
									ui.Text(msg.Content).Style(s.FontSize(13), s.TextColor(s.Palette.Text))
								}

								if msg.Attachment != nil {
									att := *msg.Attachment
									if bmp, ok := thumbs[att.ID]; ok && bmp != nil {
										ui.Image(bmp).Style(s.Width(196), s.Height(124), s.Radius(8))
									}
									ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
										ui.Text(fmt.Sprintf("📎 %s (%.1f KB)", att.FileName, float64(att.SizeBytes)/1024.0)).
											Style(s.FontSize(12), s.TextColor(s.Palette.Text))
										if saved, ok := downloaded[att.ID]; ok && saved != "" {
											p := saved
											cryButton.Outline("打开").Style(s.Height(24), s.Padding(0, 10)).OnClick(func() {
												openPathInOS(p)
											})
										} else {
											aid, fname := att.ID, att.FileName
											cryButton.Outline("下载并打开").Style(s.Height(24), s.Padding(0, 10)).OnClick(func() {
												a.downloadChatAttachment(aid, fname)
											})
										}
									})
								}

								if msg.Direction == "s2c" && msg.RequireAck && msg.DeliveryState != "acked" && msg.ID > 0 {
									id := msg.ID
									cryButton.Solid("确认收到").Style(s.Height(26), s.Padding(0, 12)).OnClick(func() {
										a.ackChatMessage(id)
									})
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
							ui.Text(fmt.Sprintf("%s%s · %s", who, tag, formatChatTime(msg.CreatedAt))).
								Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
						})
					}
				}
			})
		})

		// 3. Pinned Floating Rounded Composer
		ui.Column().Style(s.Width(s.Fill), s.Padding(10, 16, 14, 16), s.Align(s.Stretch)).Children(func() {
			ui.Column().Style(
				s.Width(s.Fill), s.Padding(12, 14), s.Gap(8), s.Radius(16),
				s.Background(s.Palette.Surface), s.BorderWidth(1), s.BorderColor(s.Palette.Border), s.Align(s.Stretch),
			).Children(func() {
				if stagedBytesLen > 0 {
					ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
						if stagedThumb != nil {
							ui.Image(stagedThumb).Style(s.Width(44), s.Height(32), s.Radius(6))
						}
						ui.Text(fmt.Sprintf("📎 %s (%.1f KB)", stagedName, float64(stagedBytesLen)/1024.0)).
							Style(s.FontSize(12), s.TextColor(s.Palette.Accent))
						cryButton.Outline("移除").Style(s.Height(24), s.Padding(0, 8)).OnClick(func() {
							a.mu.Lock(); a.chatStagedBytes = nil; a.chatStagedName = ""; a.chatStagedThumb = nil; a.mu.Unlock(); a.bumpOnUI()
						})
					})
				} else if stagedPath != "" {
					ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
						if stagedThumb != nil {
							ui.Image(stagedThumb).Style(s.Width(44), s.Height(32), s.Radius(6))
						}
						ui.Text("📎 " + stagedPath).Style(s.FontSize(12), s.TextColor(s.Palette.Accent))
						cryButton.Outline("移除").Style(s.Height(24), s.Padding(0, 8)).OnClick(func() {
							a.mu.Lock(); a.chatStagedPath = ""; a.chatStagedThumb = nil; a.mu.Unlock(); a.bumpOnUI()
						})
					})
				}

				if a.chatDraftSig != nil {
					ui.TextInput(a.chatDraftSig).Placeholder("输入消息，支持选择文件、拖拽文件或粘贴剪贴板...").Style(
						s.Width(s.Fill), s.Height(36), s.Padding(0, 6), s.Radius(8),
						s.Background(s.Transparent), s.BorderWidth(0),
					)
				}
				ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
					cryButton.Outline("+ 选择文件").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
						a.pickFileForChat()
					})
					cryButton.Outline("粘贴剪贴板").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
						a.pasteClipboardForChat()
					})
					ui.Spacer()
					cryButton.Solid("发送").Style(s.Height(30), s.Padding(0, 16)).OnClick(func() {
						a.sendChatMessage()
					})
				})
			})
		})
	})
}
