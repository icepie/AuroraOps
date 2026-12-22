//go:build !nogui && !android && ((linux && (amd64 || arm64)) || (darwin && (amd64 || arm64)) || (windows && (amd64 || arm64)))

package gui

import (
	"context"
	"encoding/base64"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"auroraops-client/internal/enrollclient"
	"auroraops-client/internal/ipc"
	"auroraops-client/internal/state"
	"github.com/egoist/mygo/transfer"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	cryButton "github.com/icepie/CrychicUI/button"
)

func sendNativeNotification(title, body string) {
	title = strings.TrimSpace(title)
	body = strings.TrimSpace(body)
	if title == "" {
		title = "AuroraOps"
	}
	switch runtime.GOOS {
	case "linux":
		_ = exec.Command("notify-send", "-a", "AuroraOps", title, body).Start()
	case "darwin":
		escTitle := strings.ReplaceAll(title, `"`, `\"`)
		escBody := strings.ReplaceAll(body, `"`, `\"`)
		script := fmt.Sprintf(`display notification "%s" with title "%s"`, escBody, escTitle)
		_ = exec.Command("osascript", "-e", script).Start()
	case "windows":
		escTitle := strings.ReplaceAll(title, `'`, `''`)
		escBody := strings.ReplaceAll(body, `'`, `''`)
		ps := fmt.Sprintf(
			`Add-Type -AssemblyName System.Windows.Forms; $n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Information; $n.Visible=$true; $n.ShowBalloonTip(5000,'%s','%s',[System.Windows.Forms.ToolTipIcon]::Info); Start-Sleep -Milliseconds 5200; $n.Dispose()`,
			escTitle, escBody,
		)
		_ = exec.Command("powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps).Start()
	}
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

func (a *auroraApp) refreshChat() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	var hist chatHistoryResult
	if err := a.ipcClient.Call(ctx, ipc.MethodChatHistory, nil, &hist); err != nil {
		return
	}

	var toNotify []state.ChatMessage
	a.mu.Lock()
	for _, m := range hist.Messages {
		if m.Direction == "s2c" && m.ID > a.lastNotifiedMsgID {
			a.lastNotifiedMsgID = m.ID
			toNotify = append(toNotify, m)
		}
	}
	a.chatMessages = hist.Messages
	a.chatUnread = hist.UnreadCount
	a.mu.Unlock()

	for _, m := range toNotify {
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
		go sendNativeNotification(title, body)
	}
}

func (a *auroraApp) handleDroppedFiles(paths []string) {
	if len(paths) == 0 {
		return
	}
	first := strings.TrimSpace(paths[0])
	if first == "" {
		return
	}
	a.mu.Lock()
	a.chatStagedPath = first
	a.chatStagedBytes = nil
	a.chatStagedName = ""
	a.mu.Unlock()
	a.enqueueToast("info", "已拖入待发送文件: "+filepath.Base(first))
	a.notifyUI()
}

func (a *auroraApp) pasteClipboardForChat() {
	if a.uiCtx == nil {
		return
	}
	cb := a.uiCtx.Clipboard()
	data := cb.Data(transfer.Format("image/png"))
	if b, err := data.Read(transfer.Format("image/png")); err == nil && len(b) > 0 {
		a.mu.Lock()
		a.chatStagedBytes = b
		a.chatStagedName = "clipboard.png"
		a.chatStagedPath = ""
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
		a.mu.Lock()
		if a.chatDownloadedPaths == nil {
			a.chatDownloadedPaths = map[uint64]string{}
		}
		a.chatDownloadedPaths[attID] = res.Path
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
	stagedPath := a.chatStagedPath
	stagedBytesLen := len(a.chatStagedBytes)
	stagedName := a.chatStagedName
	downloaded := make(map[uint64]string, len(a.chatDownloadedPaths))
	for k, v := range a.chatDownloadedPaths {
		downloaded[k] = v
	}
	a.mu.Unlock()

	// 1. 申请远程协助卡片
	ui.Column().Style(cardStyle, s.Gap(10), s.Align(s.Stretch)).Children(func() {
		ui.Text("申请远程协助").Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
		ui.Text("遇到操作问题时，可一键通知运维管理员接入桌面或终端。").
			Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
			if kind == "desktop" {
				cryButton.Solid("● 远程桌面").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.supportKind = "desktop"; a.mu.Unlock(); a.bumpOnUI()
				})
			} else {
				cryButton.Outline("远程桌面").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.supportKind = "desktop"; a.mu.Unlock(); a.bumpOnUI()
				})
			}
			if kind == "terminal" {
				cryButton.Solid("● 远程终端").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.supportKind = "terminal"; a.mu.Unlock(); a.bumpOnUI()
				})
			} else {
				cryButton.Outline("远程终端").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.supportKind = "terminal"; a.mu.Unlock(); a.bumpOnUI()
				})
			}
			if urgency == "normal" {
				cryButton.Solid("● 普通").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.supportUrgency = "normal"; a.mu.Unlock(); a.bumpOnUI()
				})
			} else {
				cryButton.Outline("普通").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.supportUrgency = "normal"; a.mu.Unlock(); a.bumpOnUI()
				})
			}
			if urgency == "urgent" {
				cryButton.Solid("● 紧急").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.supportUrgency = "urgent"; a.mu.Unlock(); a.bumpOnUI()
				})
			} else {
				cryButton.Outline("紧急").Style(s.Height(30), s.Padding(0, 12)).OnClick(func() {
					a.mu.Lock(); a.supportUrgency = "urgent"; a.mu.Unlock(); a.bumpOnUI()
				})
			}
		})
		ui.Row().Style(s.Width(s.Fill), s.Gap(8), s.Align(s.Center)).Children(func() {
			if a.supportNoteSig != nil {
				ui.TextInput(a.supportNoteSig).Placeholder("可选：简要描述遇到的问题...").Style(
					s.Grow(1), s.Height(36), s.Padding(0, 10), s.Radius(8),
					s.Background(s.Palette.Background), s.BorderWidth(1), s.BorderColor(s.Palette.Border),
				)
			}
			cryButton.Solid("发起远程协助").Style(s.Height(36), s.Padding(0, 16)).OnClick(func() {
				a.requestSupport()
			})
		})
	})

	// 2. 消息与文件会话卡片
	ui.Column().Style(cardStyle, s.Gap(10), s.Align(s.Stretch)).Children(func() {
		ui.Row().Style(s.Width(s.Fill), s.Align(s.Center)).Children(func() {
			ui.Text("消息与文件会话 (1对1)").Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(s.Palette.Text))
			ui.Spacer()
			ui.Row().Style(s.Gap(8)).Children(func() {
				cryButton.Outline("刷新").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
					go func() { a.refreshChat(); a.notifyUI() }()
				})
				cryButton.Outline("清空本地记录").Style(s.Height(28), s.Padding(0, 10)).OnClick(func() {
					a.clearLocalChat()
				})
			})
		})

		if len(msgs) == 0 {
			ui.Text("暂无会话记录。你可以发送消息、拖拽文件或图片到窗口，或点击上方发起远程协助。").
				Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
		} else {
			for _, m := range msgs {
				msg := m
				bg := s.Palette.Surface
				if msg.Direction == "c2s" {
					bg = s.Palette.Background
				}
				ui.Column().Style(
					s.Width(s.Fill), s.Padding(10, 12), s.Gap(4), s.Radius(8),
					s.Background(bg), s.BorderWidth(1), s.BorderColor(s.Palette.Border), s.Align(s.Start),
				).Children(func() {
					who := msg.SenderName
					if who == "" {
						if msg.Direction == "c2s" {
							who = "本机"
						} else {
							who = "管理员"
						}
					}
					tag := ""
					if msg.Level == "urgent" {
						tag = " [紧急]"
					} else if msg.Level == "warn" {
						tag = " [提醒]"
					}
					ui.Text(fmt.Sprintf("%s%s · %s", who, tag, msg.CreatedAt)).
						Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))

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
						ui.Text(fmt.Sprintf("远程协助申请（%s）· %s", kindLabel, stLabel)).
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
						ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
							ui.Text(fmt.Sprintf("📎 %s (%.1f KB)", att.FileName, float64(att.SizeBytes)/1024.0)).
								Style(s.FontSize(12), s.TextColor(s.Palette.Text))
							if saved, ok := downloaded[att.ID]; ok && saved != "" {
								p := saved
								cryButton.Outline("打开本地文件").Style(s.Height(26), s.Padding(0, 10)).OnClick(func() {
									openPathInOS(p)
								})
							} else {
								aid, fname := att.ID, att.FileName
								cryButton.Outline("下载并打开").Style(s.Height(26), s.Padding(0, 10)).OnClick(func() {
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
			}
		}
	})

	// 3. 发送消息 / 拖拽 / 剪贴板卡片
	ui.Column().Style(cardStyle, s.Gap(8), s.Align(s.Stretch)).Children(func() {
		if stagedBytesLen > 0 {
			ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
				ui.Text(fmt.Sprintf("待发送截图: %s (%.1f KB)", stagedName, float64(stagedBytesLen)/1024.0)).
					Style(s.FontSize(12), s.TextColor(s.Palette.Accent))
				cryButton.Outline("清除附件").Style(s.Height(26), s.Padding(0, 10)).OnClick(func() {
					a.mu.Lock(); a.chatStagedBytes = nil; a.chatStagedName = ""; a.mu.Unlock(); a.bumpOnUI()
				})
			})
		} else if stagedPath != "" {
			ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
				ui.Text("待发送文件: " + stagedPath).Style(s.FontSize(12), s.TextColor(s.Palette.Accent))
				cryButton.Outline("清除附件").Style(s.Height(26), s.Padding(0, 10)).OnClick(func() {
					a.mu.Lock(); a.chatStagedPath = ""; a.mu.Unlock(); a.bumpOnUI()
				})
			})
		}

		if a.chatDraftSig != nil {
			ui.TextInput(a.chatDraftSig).Placeholder("输入消息，或拖拽文件到窗口 / 点击粘贴剪贴板...").Style(
				s.Width(s.Fill), s.Height(38), s.Padding(0, 10), s.Radius(8),
				s.Background(s.Palette.Background), s.BorderWidth(1), s.BorderColor(s.Palette.Border),
			)
		}
		ui.Row().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
			cryButton.Outline("粘贴剪贴板").Style(s.Height(32), s.Padding(0, 12)).OnClick(func() {
				a.pasteClipboardForChat()
			})
			cryButton.Solid("发送消息").Style(s.Height(32), s.Padding(0, 16)).OnClick(func() {
				a.sendChatMessage()
			})
		})
	})
}
