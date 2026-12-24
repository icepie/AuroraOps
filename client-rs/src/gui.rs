#[cfg(feature = "gui")]
mod native {
    //! Native cross-platform CPU-rendered GUI using `cpui 0.4.3` (`AuroraOps 性能版`).
    //! Visual and functional parity with the Go/MyGo (`稳定版`) client:
    //! - Single official AuroraOps logo (top bar only, never duplicated inside cards)
    //! - Icon-only theme picker (system / light / dark) with tooltip & keyboard focus
    //! - AirDrop-style nearby server circles + dedicated empty & actionable failure screens
    //! - Zero tech-stack badges in customer UI; edition+version only on About page

    use std::collections::HashMap;
    use std::time::{Duration, Instant};

    use anyhow::Result;
    use base64::Engine;
    use cpui::{
        Align, App, AppControl, Appearance, Bitmap, Color, FileDialog, FileDialogOutcome, IconName,
        Options, Shortcut, Style, Theme, Ui, Window,
    };
    use cpui_desktop::{Tray, TrayEvent, TrayItem, TrayMenu};
    use cpui_notify::{Notification, Notifications};
    use serde::Deserialize;
    use serde_json::{Map, Value};

    use crate::enroll_client::{
        enrollment_location_choices, ChatAttachmentResponse, FieldDefinition, ProfileResponse,
        SchemaResponse, ServerInfo,
    };
    use crate::ipc;
    use crate::service::{
        ChangeDevicePasswordParams, DiagnosticsSnapshot, EnrollParams, FetchSchemaParams,
        NearbyServer, NearbyServersResult, ProbeParams, UpdateProfileParams,
    };
    use crate::state::{ChatAttachmentRecord, ChatMessageRecord, PublicStatus};
    use crate::tray::{self, TrayIconStyle};

    const PRODUCT_EDITION_LABEL: &str = "性能版";
    const WORKSPACE_TITLE_BAR_HEIGHT: f32 = 48.0;

    fn high_contrast_themes() -> (Theme, Theme) {
        let mut light = Theme::light();
        light.foreground = Color::hex(0x0f1014);
        light.secondary_foreground = Color::hex(0x0f1014);
        light.muted_foreground = Color::hex(0x434550);
        light.border = Color::hex(0xd2d4dc);
        light.border_strong = Color::hex(0xb4b8c4);

        let mut dark = Theme::dark();
        dark.background = Color::hex(0x111216);
        dark.foreground = Color::hex(0xf6f6f9);
        dark.secondary_foreground = Color::hex(0xf6f6f9);
        dark.muted_foreground = Color::hex(0xc4c7d2);
        dark.border = Color::hex(0x2f323d);
        dark.border_strong = Color::hex(0x494e5e);

        (light, dark)
    }

    fn main_window_options() -> Options {
        let (light, dark) = high_contrast_themes();
        let mut opts = Options::new("AuroraOps")
            .app_id("cn.auroraops.client")
            .size(920, 640)
            .min_size(540, 480)
            .centered()
            .integrated_title_bar(true)
            .themes(light, dark);
        if let Ok(icon) = Bitmap::from_png(tray::BRAND_COLOR_128) {
            opts = opts.icon(icon);
        }
        opts
    }

    fn window_header_metrics(insets: cpui::TitleBarInsets) -> (f32, f32, f32) {
        let height = WORKSPACE_TITLE_BAR_HEIGHT.max(insets.height);
        let left = insets.left + 8.0;
        let right = insets.right + 8.0;
        (height, left, right)
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Page {
        Home,
        Chat,
        Profile,
        Diagnostics,
        About,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ChatHistoryResponse {
        #[serde(default)]
        messages: Vec<ChatMessageRecord>,
        #[serde(default)]
        unread_count: usize,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ChatDownloadResponse {
        path: String,
    }

    fn open_path_in_os(path: &str) {
        #[cfg(target_os = "windows")]
        {
            let _ = std::process::Command::new("cmd")
                .args(["/C", "start", "", path])
                .spawn();
        }
        #[cfg(target_os = "macos")]
        {
            let _ = std::process::Command::new("open").arg(path).spawn();
        }
        #[cfg(target_os = "linux")]
        {
            let _ = std::process::Command::new("xdg-open").arg(path).spawn();
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum ThemeMode {
        System,
        Light,
        Dark,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum OnboardingMode {
        Nearby,
        Token,
        Manual,
    }

    #[derive(Debug, Clone)]
    struct OnboardingFailure {
        kind: &'static str, // "discovery_error" | "cert_untrusted" | "connect_failed" | "token_invalid"
        title: String,
        summary: String,
        target_url: String,
    }

    type ServiceStatus = Result<(PublicStatus, Option<DiagnosticsSnapshot>)>;

    #[derive(Default)]
    struct ServiceUpdates {
        status: Option<ServiceStatus>,
        chat: Option<ChatHistoryResponse>,
    }

    struct AuroraCpuiApp {
        ipc_addr: String,
        version: String,
        page: Page,
        onboarding_mode: OnboardingMode,
        wizard_step: u8,
        failure: Option<OnboardingFailure>,
        show_advanced: bool,
        show_onboarding_diag: bool,
        theme_mode: ThemeMode,
        tray_style: TrayIconStyle,
        tray_available: bool,
        tray: Option<Tray>,
        started: bool,
        start_hidden: bool,
        activate_requested: std::sync::Arc<std::sync::atomic::AtomicBool>,
        activate_waker: std::sync::Arc<std::sync::Mutex<Option<cpui::Waker>>>,
        _single_instance: Option<crate::single_instance::SingleInstanceGuard>,
        last_dark: bool,
        last_tray_key: Option<(TrayIconStyle, bool)>,
        last_tray_tooltip: String,
        brand_bitmap: Option<Bitmap>,

        service_online: bool,
        service_error: String,
        status: Option<PublicStatus>,
        diag: Option<DiagnosticsSnapshot>,
        fields: Vec<FieldDefinition>,
        profile_version: i32,

        nearby_reason: String,
        nearby_candidates: Vec<NearbyServer>,
        selected_nearby_id: String,

        server_input: String,
        ca_cert_input: String,
        token_input: String,
        device_name_input: String,
        location_input: String,
        location_choices: Vec<(u64, String)>,
        location_choice: u64,
        password_input: String,
        password_confirm: String,
        edit_password_input: String,
        old_pwd_input: String,
        new_pwd_input: String,
        confirm_new_pwd: String,
        dynamic_inputs: HashMap<String, String>,

        toast: Option<(String, Instant)>,
        last_notification_retry: Instant,
        service_updates: std::sync::Arc<std::sync::Mutex<ServiceUpdates>>,
        event_subscription: Option<tokio::sync::oneshot::Sender<()>>,
        notification_lifetime: std::sync::Arc<()>,

        notifications: Option<Notifications>,
        chat_messages: Vec<ChatMessageRecord>,
        chat_unread: usize,
        last_notified_msg_id: u64,
        chat_draft: String,
        chat_staged_path: String,
        chat_staged_bytes: Option<(String, Vec<u8>)>,
        support_kind: String,
        support_urgency: String,
        support_note: String,
        show_support_bar: bool,
        chat_downloaded_paths: HashMap<u64, String>,
        chat_thumb_cache: HashMap<u64, Bitmap>,
        chat_staged_thumb: Option<Bitmap>,
    }

    impl AuroraCpuiApp {
        fn new(
            ipc_addr: String,
            version: String,
            initial_page: &str,
            initial_mode: &str,
        ) -> Self {
            let page = match initial_page.trim().to_ascii_lowercase().as_str() {
                "chat" => Page::Chat,
                "profile" => Page::Profile,
                "diagnostics" => Page::Diagnostics,
                "about" => Page::About,
                _ => Page::Home,
            };
            let onboarding_mode = if initial_mode.trim().eq_ignore_ascii_case("manual") {
                OnboardingMode::Manual
            } else {
                OnboardingMode::Nearby
            };
            let brand_bitmap = Bitmap::from_png(tray::BRAND_COLOR_128).ok();
            let mut app = Self {
                ipc_addr,
                version,
                page,
                onboarding_mode,
                wizard_step: 1,
                failure: None,
                show_advanced: false,
                show_onboarding_diag: false,
                theme_mode: ThemeMode::System,
                tray_style: TrayIconStyle::Color,
                tray_available: tray::desktop_tray_available(),
                tray: None,
                started: false,
                start_hidden: false,
                activate_requested: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
                activate_waker: std::sync::Arc::new(std::sync::Mutex::new(None)),
                _single_instance: None,
                last_dark: false,
                last_tray_key: None,
                last_tray_tooltip: String::new(),
                brand_bitmap,
                service_online: false,
                service_error: String::new(),
                status: None,
                diag: None,
                fields: Vec::new(),
                profile_version: 0,
                nearby_reason: String::new(),
                nearby_candidates: Vec::new(),
                selected_nearby_id: String::new(),
                server_input: String::new(),
                ca_cert_input: String::new(),
                token_input: String::new(),
                device_name_input: String::new(),
                location_input: String::new(),
                location_choices: Vec::new(),
                location_choice: 0,
                password_input: String::new(),
                password_confirm: String::new(),
                edit_password_input: String::new(),
                old_pwd_input: String::new(),
                new_pwd_input: String::new(),
                confirm_new_pwd: String::new(),
                dynamic_inputs: HashMap::new(),
                toast: None,
                last_notification_retry: Instant::now(),
                service_updates: Default::default(),
                event_subscription: None,
                notification_lifetime: std::sync::Arc::new(()),
                notifications: None,
                chat_messages: Vec::new(),
                chat_unread: 0,
                last_notified_msg_id: 0,
                chat_draft: String::new(),
                chat_staged_path: String::new(),
                chat_staged_bytes: None,
                support_kind: "desktop".into(),
                support_urgency: "normal".into(),
                support_note: String::new(),
                show_support_bar: false,
                chat_downloaded_paths: HashMap::new(),
                chat_thumb_cache: HashMap::new(),
                chat_staged_thumb: None,
            };
            app.refresh_from_service();
            let enrolled = app.status.as_ref().map(|s| s.enrolled).unwrap_or(false);
            if enrolled && app.page == Page::Profile {
                app.load_server_profile();
            } else if !enrolled {
                app.refresh_nearby_servers();
            }
            app
        }

        fn toast(&mut self, msg: impl Into<String>) {
            self.toast = Some((msg.into(), Instant::now() + Duration::from_secs(4)));
        }

        fn is_dark(&self) -> bool {
            matches!(self.theme_mode, ThemeMode::Dark)
        }

        fn read_service_status(address: &str) -> ServiceStatus {
            let status = ipc::call_sync::<(), PublicStatus>(address, ipc::METHOD_GET_STATUS, None)?;
            let diagnostics = ipc::call_sync::<(), DiagnosticsSnapshot>(
                address, ipc::METHOD_GET_DIAGNOSTICS, None,
            ).ok();
            Ok((status, diagnostics))
        }

        fn refresh_from_service(&mut self) {
            self.apply_service_status(Self::read_service_status(&self.ipc_addr));
        }

        fn apply_service_status(&mut self, result: ServiceStatus) {
            match result {
                Ok((st, diagnostics)) => {
                    if self.server_input.is_empty() && !st.server_url.is_empty() {
                        self.server_input = st.server_url.clone();
                    }
                    if self.ca_cert_input.is_empty() && !st.ca_cert_path.is_empty() {
                        self.ca_cert_input = st.ca_cert_path.clone();
                    }
                    if self.device_name_input.is_empty() && !st.device_name.is_empty() {
                        self.device_name_input = st.device_name.clone();
                    }
                    if self.location_input.is_empty() && !st.location.is_empty() {
                        self.location_input = st.location.clone();
                    }
                    self.profile_version = st.profile_version;
                    self.status = Some(st);
                    self.service_online = true;
                    self.service_error.clear();
                    if let Some(diag) = diagnostics {
                        self.diag = Some(diag);
                    }
                }
                Err(e) => {
                    self.service_online = false;
                    self.service_error = e.to_string();
                }
            }
        }

        fn subscribe_events(&mut self, waker: cpui::Waker) {
            let (lifetime, mut closed) = tokio::sync::oneshot::channel();
            self.event_subscription = Some(lifetime);
            let address = self.ipc_addr.clone();
            let updates = self.service_updates.clone();
            std::thread::spawn(move || {
                let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else {
                    return;
                };
                runtime.block_on(async move {
                    let mut delay = Duration::from_secs(1);
                    loop {
                        let result = tokio::select! {
                            _ = &mut closed => break,
                            result = ipc::subscribe_events(&address, |event| {
                                delay = Duration::from_secs(1);
                                let status = matches!(event, ipc::ServiceEvent::State | ipc::ServiceEvent::Snapshot)
                                    .then(|| Self::read_service_status(&address));
                                let chat = if matches!(event, ipc::ServiceEvent::Chat | ipc::ServiceEvent::Snapshot) {
                                    ipc::call_sync::<(), ChatHistoryResponse>(&address, ipc::METHOD_CHAT_HISTORY, None).ok()
                                } else {
                                    None
                                };
                                {
                                    let mut pending = updates.lock().unwrap();
                                    if status.is_some() {
                                        pending.status = status;
                                    }
                                    if chat.is_some() {
                                        pending.chat = chat;
                                    }
                                }
                                waker.wake();
                            }) => result,
                        };
                        let error = result.err().unwrap_or_else(|| anyhow::anyhow!("后台服务事件连接已断开"));
                        updates.lock().unwrap().status = Some(Err(error));
                        waker.wake();
                        tokio::select! {
                            _ = &mut closed => break,
                            _ = tokio::time::sleep(delay) => {}
                        }
                        delay = (delay * 2).min(Duration::from_secs(15));
                    }
                });
            });
        }

        fn refresh_chat(&mut self) {
            if let Ok(hist) = ipc::call_sync::<(), ChatHistoryResponse>(
                &self.ipc_addr,
                ipc::METHOD_CHAT_HISTORY,
                None,
            ) {
                self.chat_messages = hist.messages;
                self.chat_unread = hist.unread_count;
                self.notify_chat();
            }
        }

        fn notify_chat(&mut self) {
            let mut pending: Vec<_> = self.chat_messages.iter().filter(|m| {
                m.direction == "s2c" && m.id > self.last_notified_msg_id
            }).collect();
            pending.sort_by_key(|m| m.id);
            for m in pending {
                if m.delivery_state == "acked" || m.delivery_state == "read" {
                    self.last_notified_msg_id = m.id;
                    continue;
                }
                let Some(notifs) = &self.notifications else { break };
                let title = if m.level == "urgent" {
                    "AuroraOps 紧急通知"
                } else {
                    "AuroraOps 新消息"
                };
                let body = if m.content.trim().is_empty() {
                    m.attachment.as_ref().map(|att| format!("收到附件: {}", att.file_name))
                        .unwrap_or_else(|| "您有一条新的运维通知".to_string())
                } else {
                    m.content.clone()
                };
                match notifs.send(
                    format!("aurora-msg-{}", m.id),
                    Notification::new(title).body(body).show_in_front(true),
                ) {
                    Ok(()) => self.last_notified_msg_id = m.id,
                    Err(e) => {
                        eprintln!("系统通知发送失败: {e}");
                        self.notifications = None;
                        break;
                    }
                }
            }
        }

        fn send_chat_message(&mut self) {
            let mut attachment_id = 0u64;
            let mut attachment_rec: Option<ChatAttachmentRecord> = None;

            if let Some((name, bytes)) = self.chat_staged_bytes.clone() {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                let params = serde_json::json!({
                    "fileName": name,
                    "bytesBase64": b64,
                });
                match ipc::call_sync::<Value, ChatAttachmentResponse>(
                    &self.ipc_addr,
                    ipc::METHOD_CHAT_UPLOAD,
                    Some(&params),
                ) {
                    Ok(att) => {
                        attachment_id = att.id;
                        attachment_rec = Some(ChatAttachmentRecord {
                            id: att.id,
                            file_name: att.file_name,
                            mime_type: att.mime_type,
                            size_bytes: att.size_bytes,
                            is_image: att.is_image,
                            client_url: att.client_url,
                        });
                    }
                    Err(e) => {
                        self.toast(format!("附件上传失败: {e}"));
                        return;
                    }
                }
            } else if !self.chat_staged_path.trim().is_empty() {
                let params = serde_json::json!({
                    "filePath": self.chat_staged_path.trim(),
                });
                match ipc::call_sync::<Value, ChatAttachmentResponse>(
                    &self.ipc_addr,
                    ipc::METHOD_CHAT_UPLOAD,
                    Some(&params),
                ) {
                    Ok(att) => {
                        attachment_id = att.id;
                        attachment_rec = Some(ChatAttachmentRecord {
                            id: att.id,
                            file_name: att.file_name,
                            mime_type: att.mime_type,
                            size_bytes: att.size_bytes,
                            is_image: att.is_image,
                            client_url: att.client_url,
                        });
                    }
                    Err(e) => {
                        self.toast(format!("文件上传失败: {e}"));
                        return;
                    }
                }
            }

            let content = self.chat_draft.trim().to_string();
            if content.is_empty() && attachment_id == 0 {
                self.toast("请输入消息或选择附件");
                return;
            }
            let params = serde_json::json!({
                "content": content,
                "attachmentId": attachment_id,
                "attachment": attachment_rec,
                "level": "info",
            });
            match ipc::call_sync::<Value, ChatMessageRecord>(
                &self.ipc_addr,
                ipc::METHOD_CHAT_SEND,
                Some(&params),
            ) {
                Ok(_) => {
                    self.chat_draft.clear();
                    self.chat_staged_path.clear();
                    self.chat_staged_bytes = None;
                    self.chat_staged_thumb = None;
                    self.refresh_chat();
                    self.toast("消息已发送");
                }
                Err(e) => self.toast(format!("发送失败: {e}")),
            }
        }

        fn request_support(&mut self) {
            let params = serde_json::json!({
                "kind": self.support_kind,
                "urgency": self.support_urgency,
                "note": self.support_note.trim(),
            });
            match ipc::call_sync::<Value, ChatMessageRecord>(
                &self.ipc_addr,
                ipc::METHOD_SUPPORT_REQUEST,
                Some(&params),
            ) {
                Ok(_) => {
                    self.support_note.clear();
                    self.refresh_chat();
                    self.toast("远程协助申请已发送给管理员");
                }
                Err(e) => self.toast(format!("申请失败: {e}")),
            }
        }

        fn cancel_support(&mut self, msg_id: u64) {
            let params = serde_json::json!({ "messageId": msg_id });
            if let Err(e) =
                ipc::call_sync::<Value, Value>(&self.ipc_addr, ipc::METHOD_SUPPORT_CANCEL, Some(&params))
            {
                self.toast(format!("撤销失败: {e}"));
                return;
            }
            self.refresh_chat();
            self.toast("已撤销远程协助申请");
        }

        fn ack_chat_message(&mut self, msg_id: u64) {
            let params = serde_json::json!({ "messageId": msg_id });
            if let Err(e) =
                ipc::call_sync::<Value, Value>(&self.ipc_addr, ipc::METHOD_CHAT_ACK, Some(&params))
            {
                self.toast(format!("确认失败: {e}"));
                return;
            }
            self.refresh_chat();
            self.toast("已确认收到");
        }

        fn download_attachment(&mut self, att_id: u64, file_name: &str) {
            let params = serde_json::json!({
                "attachmentId": att_id,
                "fileName": file_name,
            });
            match ipc::call_sync::<Value, ChatDownloadResponse>(
                &self.ipc_addr,
                ipc::METHOD_CHAT_DOWNLOAD,
                Some(&params),
            ) {
                Ok(res) => {
                    let path = res.path.clone();
                    if let Ok(raw) = std::fs::read(&path) {
                        if let Ok(bmp) = Bitmap::from_png(&raw) {
                            self.chat_thumb_cache.insert(att_id, bmp);
                        }
                    }
                    self.chat_downloaded_paths.insert(att_id, path.clone());
                    open_path_in_os(&path);
                    self.toast(format!("已下载到: {path}"));
                }
                Err(e) => self.toast(format!("下载失败: {e}")),
            }
        }

        fn stage_chat_file(&mut self, path: &std::path::Path) {
            if let Ok(meta) = std::fs::metadata(path) {
                if meta.len() > 20 * 1024 * 1024 {
                    self.toast("单个附件不能超过 20 MB");
                    return;
                }
            }
            self.chat_staged_path = path.to_string_lossy().into_owned();
            self.chat_staged_bytes = None;
            self.chat_staged_thumb = std::fs::read(path)
                .ok()
                .and_then(|raw| Bitmap::from_png(&raw).ok());
            let fname = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("文件");
            self.toast(format!("已选择待发送文件: {fname}"));
        }

        fn format_chat_time(iso: &str) -> String {
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(iso.trim()) {
                let local = dt.with_timezone(&chrono::Local);
                let today = chrono::Local::now().date_naive();
                if local.date_naive() == today {
                    return local.format("%H:%M").to_string();
                }
                return local.format("%m-%d %H:%M").to_string();
            }
            iso.to_string()
        }

        fn clear_local_chat(&mut self) {
            if let Err(e) =
                ipc::call_sync::<(), Value>(&self.ipc_addr, ipc::METHOD_CHAT_CLEAR_LOCAL, None)
            {
                self.toast(format!("清空失败: {e}"));
                return;
            }
            self.chat_messages.clear();
            self.chat_unread = 0;
            self.toast("已清空本地会话记录");
        }

        fn render_chat_page(&mut self, ui: &mut Ui<'_>, theme: &Theme, accent: Color) {
            if let Some(FileDialogOutcome::Chosen(paths)) = ui.file_dialog_outcome("chat_pick") {
                if let Some(first) = paths.first() {
                    self.stage_chat_file(first);
                }
            }
            let dropped: Vec<std::path::PathBuf> = ui.dropped_files().to_vec();
            if let Some(first) = dropped.first() {
                self.stage_chat_file(first);
            }
            if ui.shortcut_pressed(Shortcut::command('v')) {
                if let Some(img) = ui.clipboard_image() {
                    let png = img.png().to_vec();
                    self.chat_staged_thumb = Bitmap::from_png(&png).ok();
                    self.chat_staged_bytes = Some(("clipboard.png".into(), png));
                    self.chat_staged_path.clear();
                    self.toast("已从剪贴板粘贴截图 (clipboard.png)");
                }
            }

            let client_bubble_bg = if theme.is_dark() {
                Color::hex(0x232634)
            } else {
                Color::hex(0xEEF0FF)
            };
            let peer_bubble_bg = theme.surface;

            ui.column().w_fill().h_fill().children(|ui| {
                // 1. Compact Chat Header
                ui.container(
                    Style::row()
                        .w_fill()
                        .p(14)
                        .justify_between()
                        .items_center()
                        .bg(theme.surface)
                        .border(1, theme.border),
                )
                .children(|ui| {
                    ui.row().gap(8).items_center().children(|ui| {
                        ui.heading("协助与消息").text_size(15);
                        ui.text("1 对 1 实时会话 · 支持拖拽与剪贴板")
                            .text_sm()
                            .text_color(theme.muted_foreground);
                    });
                    ui.row().gap(8).items_center().children(|ui| {
                        let sup_label = if self.show_support_bar {
                            "收起协助"
                        } else {
                            "申请远程协助"
                        };
                        if ui.button(sup_label).small().clicked() {
                            self.show_support_bar = !self.show_support_bar;
                        }
                        if ui.button("刷新").ghost().small().clicked() {
                            self.refresh_chat();
                        }
                        if ui.button("清空").ghost().small().clicked() {
                            self.clear_local_chat();
                        }
                    });
                });

                // Optional collapsible quick support request bar
                if self.show_support_bar {
                    ui.container(
                        Style::column()
                            .w_fill()
                            .p(12)
                            .gap(8)
                            .bg(theme.background)
                            .border(1, theme.border),
                    )
                    .children(|ui| {
                        ui.row().w_fill().gap(8).items_center().children(|ui| {
                            if ui
                                .button(if self.support_kind == "desktop" {
                                    "● 远程桌面"
                                } else {
                                    "远程桌面"
                                })
                                .small()
                                .clicked()
                            {
                                self.support_kind = "desktop".into();
                            }
                            if ui
                                .button(if self.support_kind == "terminal" {
                                    "● 远程终端"
                                } else {
                                    "远程终端"
                                })
                                .small()
                                .clicked()
                            {
                                self.support_kind = "terminal".into();
                            }
                            if ui
                                .button(if self.support_urgency == "normal" {
                                    "● 普通"
                                } else {
                                    "普通"
                                })
                                .small()
                                .clicked()
                            {
                                self.support_urgency = "normal".into();
                            }
                            if ui
                                .button(if self.support_urgency == "urgent" {
                                    "● 紧急"
                                } else {
                                    "紧急"
                                })
                                .small()
                                .clicked()
                            {
                                self.support_urgency = "urgent".into();
                            }
                            ui.text_input(&mut self.support_note)
                                .placeholder("简要描述问题（可选）...")
                                .w_fill();
                            if ui.button("发送申请").primary().small().clicked() {
                                self.request_support();
                                self.show_support_bar = false;
                            }
                        });
                    });
                }

                // 2. Scrollable Chat Stream (Left/Right Bubbles)
                ui.scroll().w_fill().h_fill().children(|ui| {
                    ui.column().w_fill().p(18).gap(12).children(|ui| {
                        if self.chat_messages.is_empty() {
                            ui.column()
                                .w_fill()
                                .p(32)
                                .items_center()
                                .gap(6)
                                .children(|ui| {
                                    ui.text("暂无会话记录")
                                        .text_size(14)
                                        .text_color(theme.foreground);
                                    ui.text("在下方输入消息、拖拽文件到窗口或 Ctrl+V 粘贴截图，也可以点击右上角「申请远程协助」。")
                                        .text_sm()
                                        .text_color(theme.muted_foreground);
                                });
                        } else {
                            let msgs = self.chat_messages.clone();
                            for m in msgs {
                                let is_client = m.direction == "c2s";
                                let bubble_bg = if is_client {
                                    client_bubble_bg
                                } else {
                                    peer_bubble_bg
                                };
                                let align_fn = |ui: &mut Ui<'_>| {
                                    ui.container(
                                        Style::column()
                                            .max_w(540)
                                            .p(12)
                                            .gap(6)
                                            .rounded(14)
                                            .bg(bubble_bg),
                                    )
                                    .children(|ui| {
                                        if m.msg_type == "support_request" {
                                            let kind_label = if m.support_kind == "terminal" {
                                                "远程终端"
                                            } else {
                                                "远程桌面"
                                            };
                                            let status_label = match m.support_status.as_str() {
                                                "pending" => "待管理员接单",
                                                "accepted" => "管理员已接单",
                                                "rejected" => "已拒绝",
                                                "completed" => "协助已完成",
                                                "cancelled" => "已取消",
                                                other => other,
                                            };
                                            ui.text(format!(
                                                "远程协助（{kind_label}）· {status_label}"
                                            ))
                                            .text_sm()
                                            .text_color(accent);
                                            if !m.handler_name.is_empty() {
                                                ui.text(format!("处理人: {}", m.handler_name))
                                                    .text_sm();
                                            }
                                            if !m.reject_reason.is_empty() {
                                                ui.text(format!("说明: {}", m.reject_reason))
                                                    .text_sm()
                                                    .text_color(Color::hex(0xEF4444));
                                            }
                                            if m.support_status == "pending" && m.id > 0 {
                                                if ui.button("撤销申请").small().clicked() {
                                                    self.cancel_support(m.id);
                                                }
                                            }
                                        }

                                        if !m.content.trim().is_empty() {
                                            ui.text(&m.content).text_sm();
                                        }

                                        if let Some(att) = &m.attachment {
                                            if let Some(bmp) = self.chat_thumb_cache.get(&att.id) {
                                                ui.image(bmp).w(196.0).h(124.0);
                                            }
                                            ui.row().gap(8).items_center().children(|ui| {
                                                ui.text(format!(
                                                    "📎 {} ({:.1} KB)",
                                                    att.file_name,
                                                    att.size_bytes as f64 / 1024.0
                                                ))
                                                .text_sm();
                                                if let Some(saved) =
                                                    self.chat_downloaded_paths.get(&att.id).cloned()
                                                {
                                                    if ui.button("打开").small().clicked() {
                                                        open_path_in_os(&saved);
                                                    }
                                                } else if ui.button("下载并打开").small().clicked()
                                                {
                                                    self.download_attachment(att.id, &att.file_name);
                                                }
                                            });
                                        }

                                        if m.direction == "s2c"
                                            && m.require_ack
                                            && m.delivery_state != "acked"
                                            && m.id > 0
                                        {
                                            if ui.button("确认收到").primary().small().clicked() {
                                                self.ack_chat_message(m.id);
                                            }
                                        }
                                    });

                                    let who = if m.sender_name.is_empty() {
                                        if is_client { "本机" } else { "管理员" }
                                    } else {
                                        &m.sender_name
                                    };
                                    let level_tag = if m.level == "urgent" {
                                        " · 紧急"
                                    } else if m.level == "warn" {
                                        " · 提醒"
                                    } else {
                                        ""
                                    };
                                    ui.text(format!(
                                        "{who}{level_tag} · {}",
                                        Self::format_chat_time(&m.created_at)
                                    ))
                                    .text_sm()
                                    .text_color(theme.muted_foreground);
                                };

                                if is_client {
                                    ui.column().w_fill().items_end().gap(3).children(align_fn);
                                } else {
                                    ui.column().w_fill().items_start().gap(3).children(align_fn);
                                }
                            }
                        }
                    });
                });

                // 3. Pinned Floating Rounded Composer
                ui.column().w_fill().p(14).gap(6).children(|ui| {
                    if let Some((msg, until)) = &self.toast {
                        if Instant::now() < *until {
                            ui.text(msg).text_sm().text_color(accent);
                        }
                    }
                    ui.container(
                        Style::column()
                            .w_fill()
                            .p(12)
                            .gap(8)
                            .rounded(16)
                            .bg(theme.surface)
                            .border(1, theme.border),
                    )
                    .children(|ui| {
                        if let Some((name, len)) = self
                            .chat_staged_bytes
                            .as_ref()
                            .map(|(n, b)| (n.clone(), b.len()))
                        {
                            ui.row().gap(8).items_center().children(|ui| {
                                if let Some(bmp) = &self.chat_staged_thumb {
                                    ui.image(bmp).w(44.0).h(32.0);
                                }
                                ui.text(format!(
                                    "📎 {name} ({:.1} KB)",
                                    len as f64 / 1024.0
                                ))
                                .text_sm()
                                .text_color(accent);
                                if ui.button("移除").ghost().small().clicked() {
                                    self.chat_staged_bytes = None;
                                    self.chat_staged_thumb = None;
                                }
                            });
                        } else if !self.chat_staged_path.trim().is_empty() {
                            let staged_path = self.chat_staged_path.clone();
                            ui.row().gap(8).items_center().children(|ui| {
                                if let Some(bmp) = &self.chat_staged_thumb {
                                    ui.image(bmp).w(44.0).h(32.0);
                                }
                                ui.text(format!("📎 {staged_path}"))
                                    .text_sm()
                                    .text_color(accent);
                                if ui.button("移除").ghost().small().clicked() {
                                    self.chat_staged_path.clear();
                                    self.chat_staged_thumb = None;
                                }
                            });
                        }

                        if ui
                            .text_input(&mut self.chat_draft)
                            .placeholder("输入消息，Enter 发送 · 支持拖拽文件或 Ctrl+V 粘贴截图...")
                            .w_fill()
                            .submitted()
                        {
                            self.send_chat_message();
                        }

                        ui.row().w_fill().justify_between().items_center().children(|ui| {
                            ui.row().gap(8).children(|ui| {
                                if ui.button("+ 选择文件").ghost().small().clicked() {
                                    ui.show_file_dialog(
                                        "chat_pick",
                                        FileDialog::open_file().title("选择要发送的文件或图片"),
                                    );
                                }
                                if ui.button("粘贴剪贴板").ghost().small().clicked() {
                                    if let Some(img) = ui.clipboard_image() {
                                        let png = img.png().to_vec();
                                        self.chat_staged_thumb = Bitmap::from_png(&png).ok();
                                        self.chat_staged_bytes =
                                            Some(("clipboard.png".into(), png));
                                        self.chat_staged_path.clear();
                                        self.toast("已粘贴剪贴板图片");
                                    } else if let Some(txt) = ui.clipboard_text() {
                                        self.chat_draft.push_str(&txt);
                                        self.toast("已粘贴剪贴板文本");
                                    } else {
                                        self.toast("剪贴板为空");
                                    }
                                }
                            });
                            if ui.button("发送").primary().small().clicked() {
                                self.send_chat_message();
                            }
                        });
                    });
                });
            });
        }

        fn refresh_nearby_servers(&mut self) {
            if let Some(f) = &self.failure {
                if f.kind == "discovery_error" {
                    self.failure = None;
                }
            }
            match ipc::call_sync::<(), NearbyServersResult>(
                &self.ipc_addr,
                ipc::METHOD_LIST_NEARBY_SERVERS,
                None,
            ) {
                Ok(res) => {
                    self.nearby_reason = res.reason;
                    self.nearby_candidates = res.candidates;
                    if self.nearby_candidates.len() == 1 {
                        self.selected_nearby_id = self.nearby_candidates[0].id.clone();
                    } else if !self
                        .nearby_candidates
                        .iter()
                        .any(|c| c.id == self.selected_nearby_id)
                    {
                        self.selected_nearby_id.clear();
                    }
                }
                Err(e) => {
                    self.nearby_candidates.clear();
                    self.failure = Some(OnboardingFailure {
                        kind: "discovery_error",
                        title: "无法查找附近的服务端".into(),
                        summary: format!(
                            "局域网发现未能完成，你可以重新查找，或直接手动输入服务端 HTTPS 地址。（{e}）"
                        ),
                        target_url: String::new(),
                    });
                }
            }
        }

        fn selected_nearby(&self) -> Option<NearbyServer> {
            self.nearby_candidates
                .iter()
                .find(|c| c.id == self.selected_nearby_id)
                .cloned()
        }

        fn probe_and_fetch_schema(&mut self) {
            let server_url = self.server_input.trim().to_string();
            let token = self.token_input.trim().to_string();
            if server_url.is_empty() {
                self.toast("请输入服务端地址");
                return;
            }
            self.failure = None;
            let probe = ProbeParams {
                server_url: server_url.clone(),
                ca_cert_path: self.ca_cert_input.trim().to_string(),
            };
            let info = match ipc::call_sync::<ProbeParams, ServerInfo>(
                &self.ipc_addr,
                ipc::METHOD_PROBE_SERVER,
                Some(&probe),
            ) {
                Ok(v) => v,
                Err(e) => {
                    self.failure = Some(classify_failure(&e.to_string(), &server_url, false));
                    return;
                }
            };
            if info.access_password_required && token.is_empty() {
                self.toast("请输入 6 至 20 位设备接入密码");
                return;
            }
            let req = FetchSchemaParams {
                server_url: server_url.clone(),
                ca_cert_path: self.ca_cert_input.trim().to_string(),
                enrollment_token: token,
            };
            match ipc::call_sync::<FetchSchemaParams, SchemaResponse>(
                &self.ipc_addr,
                ipc::METHOD_FETCH_SCHEMA,
                Some(&req),
            ) {
                Ok(schema) => {
                    if self.location_input.is_empty() && !schema.location_hint.is_empty() {
                        self.location_input = schema.location_hint.clone();
                    }
                    self.fields = schema.fields;
                    self.location_choices = enrollment_location_choices(&schema.locations);
                    self.location_choice = 0;
                    self.wizard_step = 2;
                    self.failure = None;
                    self.toast("接入密码校验通过，请完善设备资料");
                }
                Err(e) => {
                    self.failure = Some(classify_failure(&e.to_string(), &server_url, true));
                }
            }
        }

        fn collect_profile_values(&self) -> Map<String, Value> {
            let mut map = Map::new();
            for f in &self.fields {
                let raw = self
                    .dynamic_inputs
                    .get(&f.field_key)
                    .map(|s| s.trim())
                    .unwrap_or("");
                if raw.is_empty() {
                    continue;
                }
                match f.field_type.as_str() {
                    "integer" => {
                        if let Ok(n) = raw.parse::<i64>() {
                            map.insert(f.field_key.clone(), Value::from(n));
                        }
                    }
                    "decimal" => {
                        if let Ok(n) = raw.parse::<f64>() {
                            map.insert(f.field_key.clone(), Value::from(n));
                        }
                    }
                    "multi_select" => {
                        let vals: Vec<Value> = raw
                            .split(',')
                            .map(|s| s.trim())
                            .filter(|s| !s.is_empty())
                            .map(|s| Value::from(s.to_string()))
                            .collect();
                        map.insert(f.field_key.clone(), Value::Array(vals));
                    }
                    _ => {
                        map.insert(f.field_key.clone(), Value::from(raw.to_string()));
                    }
                }
            }
            map
        }

        fn submit_enrollment(&mut self) {
            if self.password_input != self.password_confirm {
                self.toast("两次输入的设备密码不一致");
                return;
            }
            if self.password_input.trim().len() < 6 {
                self.toast("设备密码长度至少 6 位");
                return;
            }
            let params = EnrollParams {
                server_url: self.server_input.trim().to_string(),
                ca_cert_path: self.ca_cert_input.trim().to_string(),
                enrollment_token: self.token_input.trim().to_string(),
                device_name: self.device_name_input.trim().to_string(),
                location: self.location_input.trim().to_string(),
                location_id: (self.location_choice != 0).then_some(self.location_choice),
                device_password: self.password_input.clone(),
                profile_values: self.collect_profile_values(),
            };
            match ipc::call_sync::<EnrollParams, PublicStatus>(
                &self.ipc_addr,
                ipc::METHOD_ENROLL,
                Some(&params),
            ) {
                Ok(st) => {
                    self.location_input = st.location.clone();
                    self.location_choice = 0;
                    self.location_choices.clear();
                    self.status = Some(st);
                    self.token_input.clear();
                    self.password_input.clear();
                    self.password_confirm.clear();
                    self.wizard_step = 3;
                    self.toast("设备登记完成（管理连接尚未建立，不伪造在线）");
                    self.refresh_from_service();
                }
                Err(e)
                    if self.location_choice != 0
                        && e.to_string()
                            .contains("selected enrollment location is unavailable") =>
                {
                    self.toast("所选位置已不可用。可选“不绑定位置”，或返回上一步重新读取位置。");
                }
                Err(e) => self.toast(format!("登记失败: {e}")),
            }
        }

        fn load_server_profile(&mut self) {
            match ipc::call_sync::<(), ProfileResponse>(
                &self.ipc_addr,
                ipc::METHOD_FETCH_PROFILE,
                None,
            ) {
                Ok(prof) => {
                    self.device_name_input = prof.device_name;
                    self.location_input = prof.location;
                    self.profile_version = prof.profile_version;
                    self.fields = prof.fields;
                    for (k, v) in prof.profile_values {
                        if let Some(s) = v.as_str() {
                            self.dynamic_inputs.insert(k, s.to_string());
                        } else {
                            self.dynamic_inputs.insert(k, v.to_string());
                        }
                    }
                    self.toast(format!("已同步服务端资料 v{}", prof.profile_version));
                }
                Err(e) => self.toast(format!("同步资料失败: {e}")),
            }
        }

        fn save_profile_changes(&mut self) {
            let params = UpdateProfileParams {
                device_password: self.edit_password_input.clone(),
                device_name: self.device_name_input.trim().to_string(),
                location: self.location_input.trim().to_string(),
                expected_version: self.profile_version,
                profile_values: self.collect_profile_values(),
            };
            match ipc::call_sync::<UpdateProfileParams, ProfileResponse>(
                &self.ipc_addr,
                ipc::METHOD_UPDATE_PROFILE,
                Some(&params),
            ) {
                Ok(prof) => {
                    self.profile_version = prof.profile_version;
                    self.edit_password_input.clear();
                    self.toast(format!("设备资料已保存（v{}）", prof.profile_version));
                    self.refresh_from_service();
                }
                Err(e) => self.toast(format!("保存失败: {e}")),
            }
        }

        fn change_device_password(&mut self) {
            if self.new_pwd_input != self.confirm_new_pwd {
                self.toast("两次输入的新设备密码不一致");
                return;
            }
            if self.new_pwd_input.trim().len() < 6 {
                self.toast("新设备密码长度至少 6 位");
                return;
            }
            let params = ChangeDevicePasswordParams {
                old_password: self.old_pwd_input.clone(),
                new_password: self.new_pwd_input.clone(),
                confirm_password: self.confirm_new_pwd.clone(),
            };
            match ipc::call_sync::<ChangeDevicePasswordParams, Value>(
                &self.ipc_addr,
                ipc::METHOD_CHANGE_DEVICE_PASSWORD,
                Some(&params),
            ) {
                Ok(_) => {
                    self.old_pwd_input.clear();
                    self.new_pwd_input.clear();
                    self.confirm_new_pwd.clear();
                    self.toast("设备密码已修改，旧密码已立即失效（不影响注册与连接凭据）");
                    self.refresh_from_service();
                }
                Err(e) => self.toast(format!("修改设备密码失败: {e}")),
            }
        }

        fn flush_diagnostics(&mut self) {
            match ipc::call_sync::<(), Value>(
                &self.ipc_addr,
                ipc::METHOD_FLUSH_DIAGNOSTICS,
                None,
            ) {
                Ok(_) => {
                    self.toast("诊断日志队列已上报并确认");
                    self.refresh_from_service();
                }
                Err(e) => self.toast(format!("诊断日志上报失败: {e}")),
            }
        }

        fn render_brand_mark(&self, ui: &mut Ui<'_>, size: f32) {
            if let Some(bmp) = &self.brand_bitmap {
                ui.image(bmp).w(size).h(size);
            }
        }

        /// Unified window header bar aligned with native title-bar insets and
        /// drag-window behavior across macOS, Windows, and Linux.
        fn render_window_header(&mut self, ui: &mut Ui<'_>, show_back_to_connect: bool) {
            let theme = ui.theme();
            let (height, left, right) = window_header_metrics(ui.title_bar_insets());
            let enrolled = self.status.as_ref().map(|s| s.enrolled).unwrap_or(false);
            let online = self
                .status
                .as_ref()
                .map(|s| s.online || s.management_connected)
                .unwrap_or(false);
            ui.container(
                Style::row()
                    .w_fill()
                    .h(height)
                    .pl(left)
                    .pr(right)
                    .gap(6)
                    .items_center()
                    .bg(theme.surface),
            )
            .drag_window()
            .children(|ui| {
                self.render_brand_mark(ui, 24.0);
                ui.heading("AuroraOps").text_size(13);
                ui.spacer();
                if enrolled {
                    let dot_color = if online {
                        Color::hex(0x16A34A)
                    } else {
                        Color::hex(0xD97706)
                    };
                    ui.container(Style::row().w(8).h(8).rounded(999).bg(dot_color));
                }
                if show_back_to_connect && ui.button("返回连接").ghost().small().clicked() {
                    self.show_onboarding_diag = false;
                }
                self.render_theme_icon_picker(ui);
            });
            ui.separator();
        }

        /// Icon-only theme picker using CPUI built-in IconName + icon_only + tooltip + dropdown_menu.
        fn render_theme_icon_picker(&mut self, ui: &mut Ui<'_>) {
            let (icon, tip) = match self.theme_mode {
                ThemeMode::System => (IconName::Monitor, "主题：跟随系统"),
                ThemeMode::Light => (IconName::Sun, "主题：浅色"),
                ThemeMode::Dark => (IconName::Moon, "主题：深色"),
            };
            let trigger = ui
                .button("主题切换")
                .icon(icon)
                .ghost()
                .icon_only()
                .small()
                .tooltip(tip)
                .response();
            ui.dropdown_menu(&trigger).align(Align::End).children(|ui| {
                if ui
                    .menu_item("跟随系统")
                    .icon(IconName::Monitor)
                    .clicked()
                {
                    self.theme_mode = ThemeMode::System;
                }
                if ui.menu_item("浅色").icon(IconName::Sun).clicked() {
                    self.theme_mode = ThemeMode::Light;
                }
                if ui.menu_item("深色").icon(IconName::Moon).clicked() {
                    self.theme_mode = ThemeMode::Dark;
                }
            });
        }
    }

    fn classify_failure(msg: &str, server_url: &str, during_schema: bool) -> OnboardingFailure {
        let lower = msg.to_ascii_lowercase();
        if lower.starts_with("cert_untrusted:")
            || lower.contains("certificate")
            || lower.contains("unknown issuer")
            || lower.contains("x509")
        {
            OnboardingFailure {
                kind: "cert_untrusted",
                title: "服务端证书不受信任".into(),
                summary: "无法验证该服务端的 HTTPS 证书链。出于安全策略不会关闭证书校验，请导入组织根 CA 证书或核对服务端地址。".into(),
                target_url: server_url.to_string(),
            }
        } else if lower.starts_with("token_invalid:")
            || (during_schema
                && (lower.contains("token") || lower.contains("401") || lower.contains("409")))
        {
            OnboardingFailure {
                kind: "token_invalid",
                title: "接入密码不正确或未启用".into(),
                summary: "已连接到目标服务端，但接入密码不正确或服务端尚未启用接入密码。已为你保留当前服务端地址。".into(),
                target_url: server_url.to_string(),
            }
        } else {
            OnboardingFailure {
                kind: "connect_failed",
                title: "无法连接到服务端".into(),
                summary: "请检查网络连通性、HTTPS 地址及端口是否正确。已保留当前输入内容，可直接重试或调整地址。".into(),
                target_url: server_url.to_string(),
            }
        }
    }

    impl AuroraCpuiApp {
        fn build_tray_bitmap(&self, dark: bool) -> Option<Bitmap> {
            let (png, _) = tray::resolve_tray_icon(self.tray_style, 64, dark);
            Bitmap::from_png(png).ok()
        }

        fn current_tray_tooltip(&self) -> String {
            if !self.service_online {
                return "AuroraOps · 服务离线".to_string();
            }
            match &self.status {
                Some(st) if st.enrolled && (st.online || st.management_connected) => {
                    format!("AuroraOps · 在线 ({})", st.device_name)
                }
                Some(st) if st.enrolled => format!("AuroraOps · 重连中 ({})", st.device_name),
                _ => "AuroraOps".to_string(),
            }
        }

        fn show_or_open_main(&self, app: &mut AppControl<'_>) {
            if app.windows().contains(&Window::MAIN) {
                app.show_window(Window::MAIN);
                app.focus_window(Window::MAIN);
            } else {
                app.open_window(Window::MAIN, main_window_options());
            }
        }
    }

    impl App for AuroraCpuiApp {
        fn update(&mut self, app: &mut AppControl<'_>) {
            if self
                .activate_requested
                .swap(false, std::sync::atomic::Ordering::SeqCst)
            {
                self.show_or_open_main(app);
            }
            let starting = !self.started;
            if starting {
                self.started = true;
                self.subscribe_events(app.waker());
                // App::ui is not called while the window is hidden or minimized.
                let waker = app.waker();
                let lifetime = std::sync::Arc::downgrade(&self.notification_lifetime);
                std::thread::spawn(move || {
                    while lifetime.upgrade().is_some() {
                        std::thread::sleep(Duration::from_secs(3));
                        if lifetime.upgrade().is_none() {
                            break;
                        }
                        waker.wake();
                    }
                });
                if let Ok(mut guard) = self.activate_waker.lock() {
                    *guard = Some(app.waker());
                }

                if let Some(icon) = self.build_tray_bitmap(self.last_dark) {
                    if let Ok(tray) = Tray::new("cn.auroraops.client", &icon) {
                        tray.wake_with(app.waker());
                        let tip = self.current_tray_tooltip();
                        tray.set_tooltip(&tip);
                        tray.set_menu(
                            &TrayMenu::new()
                                .item(TrayItem::new("open", "显示主窗口"))
                                .item(TrayItem::new("chat", "协助与消息"))
                                .item(TrayItem::new("profile", "设备资料"))
                                .separator()
                                .item(TrayItem::new("quit", "退出")),
                        );
                        self.last_tray_key = Some((self.tray_style, self.last_dark));
                        self.last_tray_tooltip = tip;
                        self.tray_available = true;
                        self.tray = Some(tray);
                    } else {
                        self.tray_available = false;
                    }
                }
                if !self.start_hidden || self.tray.is_none() {
                    app.open_window(Window::MAIN, main_window_options());
                }
            }

            if starting || self.last_notification_retry.elapsed() >= Duration::from_secs(3) {
                self.last_notification_retry = Instant::now();
                if self.notifications.is_none() {
                    match Notifications::new("AuroraOps", app.waker()) {
                        Ok(notifs) => self.notifications = Some(notifs),
                        Err(e) => eprintln!("系统通知服务不可用: {e}"),
                    }
                }
                self.notify_chat();
            }
            let updates = std::mem::take(&mut *self.service_updates.lock().unwrap());
            if let Some(status) = updates.status {
                self.apply_service_status(status);
            }
            if let Some(chat) = updates.chat {
                self.chat_messages = chat.messages;
                self.chat_unread = chat.unread_count;
                self.notify_chat();
            }

            if let Some(tray) = &self.tray {
                let desired_key = (self.tray_style, self.last_dark);
                if self.last_tray_key != Some(desired_key) {
                    if let Some(icon) = self.build_tray_bitmap(self.last_dark) {
                        tray.set_icon(&icon);
                        self.last_tray_key = Some(desired_key);
                    }
                }
                let tip = self.current_tray_tooltip();
                if self.last_tray_tooltip != tip {
                    tray.set_tooltip(&tip);
                    self.last_tray_tooltip = tip;
                }
            }

            let events: Vec<TrayEvent> = self.tray.iter().flat_map(Tray::events).collect();
            for event in events {
                match event {
                    TrayEvent::Clicked => self.show_or_open_main(app),
                    TrayEvent::Menu(id) if id == "open" => self.show_or_open_main(app),
                    TrayEvent::Menu(id) if id == "chat" => {
                        self.page = Page::Chat;
                        self.show_or_open_main(app);
                    }
                    TrayEvent::Menu(id) if id == "profile" => {
                        self.page = Page::Profile;
                        self.show_or_open_main(app);
                    }
                    TrayEvent::Menu(id) if id == "quit" => app.quit(),
                    _ => {}
                }
            }

            if app.reopened() {
                self.show_or_open_main(app);
            }

            if let Some(notifs) = &self.notifications {
                if !notifs.clicked().is_empty() {
                    self.page = Page::Chat;
                    self.show_or_open_main(app);
                }
            }

            // Without a desktop tray host, closing the main window should exit cleanly.
            if !starting && self.tray.is_none() && !app.windows().contains(&Window::MAIN) {
                app.quit();
            }
        }

        fn ui(&mut self, ui: &mut Ui<'_>) {
            ui.set_appearance(match self.theme_mode {
                ThemeMode::System => Appearance::System,
                ThemeMode::Light => Appearance::Light,
                ThemeMode::Dark => Appearance::Dark,
            });
            let theme = ui.theme();
            self.last_dark = theme.is_dark();
            let accent = Color::hex(0x5146ED);
            let enrolled = self.status.as_ref().map(|s| s.enrolled).unwrap_or(false);
            let pending_count = self.diag.as_ref().map(|d| d.pending_count).unwrap_or(0);

            if !enrolled {
                ui.column()
                    .w_fill()
                    .h_fill()
                    .bg(theme.background)
                    .children(|ui| {
                        self.render_window_header(ui, self.show_onboarding_diag);

                        // Centered single-column onboarding card (no duplicate logo, unified left baseline)
                        ui.column()
                            .w_fill()
                            .h_fill()
                            .items_center()
                            .justify_center()
                            .p(24)
                            .children(|ui| {
                                ui.container(
                                    Style::column()
                                        .w(500)
                                        .p(30)
                                        .gap(16)
                                        .rounded(14)
                                        .bg(theme.surface)
                                        .border(1, theme.border),
                                )
                                .children(|ui| {
                                    if !self.service_online {
                                        ui.text("后台服务未连接，请确认客户端服务正在运行。")
                                        .text_sm()
                                        .text_color(Color::hex(0xEF4444));
                                        if ui.button("重新检测服务").outline().small().clicked() {
                                            self.refresh_from_service();
                                        }
                                    }

                                    if self.show_onboarding_diag {
                                        ui.heading("诊断信息").text_size(15);
                                        if !self.service_online {
                                            ui.text(&self.service_error).text_sm()
                                                .text_color(theme.muted_foreground);
                                        }
                                        let uuid = self
                                            .status
                                            .as_ref()
                                            .map(|s| s.device_uuid.as_str())
                                            .unwrap_or("等待服务");
                                        ui.text(format!("安装实例 UUIDv4（非凭据）: {uuid}"))
                                            .text_sm();
                                        ui.text(format!(
                                            "本地 IPC: {} · {}",
                                            ipc::TRANSPORT_NAME, self.ipc_addr
                                        ))
                                        .text_sm()
                                        .text_color(theme.muted_foreground);
                                        ui.text(format!(
                                            "构建排障元数据: core=rust · gui=cpui · version={}",
                                            self.version
                                        ))
                                        .text_sm()
                                        .text_color(theme.muted_foreground);
                                        return;
                                    }

                                    // Left-aligned step bar with breathing room
                                    ui.row().gap(12).items_center().children(|ui| {
                                        ui.text("1 连接").text_sm().text_color(
                                            if self.wizard_step == 1 {
                                                accent
                                            } else {
                                                theme.muted_foreground
                                            },
                                        );
                                        ui.text("/").text_sm().text_color(theme.border);
                                        ui.text("2 设备资料").text_sm().text_color(
                                            if self.wizard_step == 2 {
                                                accent
                                            } else {
                                                theme.muted_foreground
                                            },
                                        );
                                        ui.text("/").text_sm().text_color(theme.border);
                                        ui.text("3 完成").text_sm().text_color(
                                            if self.wizard_step == 3 {
                                                accent
                                            } else {
                                                theme.muted_foreground
                                            },
                                        );
                                    });

                                    if let Some(fail) = self.failure.clone() {
                                        if self.wizard_step == 1 {
                                            let (icon, tint) = match fail.kind {
                                                "cert_untrusted" => {
                                                    (IconName::Shield, Color::hex(0xD97706))
                                                }
                                                "token_invalid" => {
                                                    (IconName::Alert, Color::hex(0xD97706))
                                                }
                                                "discovery_error" => {
                                                    (IconName::WifiOff, Color::hex(0xD97706))
                                                }
                                                _ => (IconName::WifiOff, Color::hex(0xDC2626)),
                                            };
                                            ui.container(
                                                Style::row()
                                                    .w(44)
                                                    .h(44)
                                                    .rounded(999)
                                                    .items_center()
                                                    .justify_center()
                                                    .bg(theme.background)
                                                    .border(1, tint),
                                            )
                                            .children(|ui| {
                                                ui.icon(icon).text_color(tint);
                                            });
                                            ui.heading(&fail.title).text_size(17);
                                            ui.text(&fail.summary)
                                                .text_sm()
                                                .text_color(theme.muted_foreground);
                                            if !fail.target_url.is_empty() {
                                                ui.container(
                                                    Style::column()
                                                        .w_fill()
                                                        .p(10)
                                                        .gap(2)
                                                        .rounded(8)
                                                        .bg(theme.background)
                                                        .border(1, theme.border),
                                                )
                                                .children(|ui| {
                                                    ui.text("已保留目标服务端")
                                                        .text_sm()
                                                        .text_color(theme.muted_foreground);
                                                    ui.text(&fail.target_url).text_sm();
                                                });
                                            }
                                            ui.row().gap(10).children(|ui| match fail.kind {
                                                "discovery_error" => {
                                                    if ui.button("重新查找").primary().clicked() {
                                                        self.failure = None;
                                                        self.refresh_nearby_servers();
                                                    }
                                                    if ui.button("手动输入地址").outline().clicked() {
                                                        self.failure = None;
                                                        self.onboarding_mode = OnboardingMode::Manual;
                                                    }
                                                }
                                                "cert_untrusted" => {
                                                    if ui
                                                        .button("配置组织 CA 证书")
                                                        .primary()
                                                        .clicked()
                                                    {
                                                        self.failure = None;
                                                        self.show_advanced = true;
                                                        self.onboarding_mode = OnboardingMode::Manual;
                                                    }
                                                    if ui.button("重试连接").outline().clicked() {
                                                        self.probe_and_fetch_schema();
                                                    }
                                                }
                                                "token_invalid" => {
                                                    if ui
                                                        .button("重新输入密码")
                                                        .primary()
                                                        .clicked()
                                                    {
                                                        self.failure = None;
                                                        self.token_input.clear();
                                                        if self.onboarding_mode
                                                            == OnboardingMode::Nearby
                                                        {
                                                            self.onboarding_mode =
                                                                OnboardingMode::Token;
                                                        }
                                                    }
                                                    if ui.button("返回选择").outline().clicked() {
                                                        self.failure = None;
                                                        self.onboarding_mode = OnboardingMode::Nearby;
                                                    }
                                                }
                                                _ => {
                                                    if ui.button("重试连接").primary().clicked() {
                                                        self.probe_and_fetch_schema();
                                                    }
                                                    if ui.button("修改地址").outline().clicked() {
                                                        self.failure = None;
                                                        self.onboarding_mode = OnboardingMode::Manual;
                                                    }
                                                }
                                            });
                                            ui.row().gap(12).children(|ui| {
                                                if ui
                                                    .button("返回选择服务端")
                                                    .ghost()
                                                    .small()
                                                    .clicked()
                                                {
                                                    self.failure = None;
                                                    self.onboarding_mode = OnboardingMode::Nearby;
                                                }
                                                if ui
                                                    .button("查看诊断信息")
                                                    .ghost()
                                                    .small()
                                                    .clicked()
                                                {
                                                    self.show_onboarding_diag = true;
                                                }
                                            });
                                            return;
                                        }
                                    }

                                    if self.wizard_step == 1 {
                                        match self.onboarding_mode {
                                            OnboardingMode::Nearby => {
                                                ui.row().w_fill().items_center().children(|ui| {
                                                    ui.heading("附近的服务端").text_size(18);
                                                    ui.spacer();
                                                    let hint = if self.nearby_candidates.is_empty()
                                                    {
                                                        "局域网查找".to_string()
                                                    } else {
                                                        format!(
                                                            "已发现 {} 个可信服务端",
                                                            self.nearby_candidates.len()
                                                        )
                                                    };
                                                    ui.text(hint)
                                                        .text_sm()
                                                        .text_color(theme.muted_foreground);
                                                });
                                                ui.text("选择附近的服务端，点击「连接」后输入 6–20 位设备接入密码。")
                                                    .text_sm()
                                                    .text_color(theme.muted_foreground);

                                                if self.nearby_candidates.is_empty() {
                                                    // Dedicated empty state
                                                    ui.container(
                                                        Style::column()
                                                            .w_fill()
                                                            .p(22)
                                                            .gap(10)
                                                            .rounded(12)
                                                            .items_center()
                                                            .bg(theme.background)
                                                            .border(1, theme.border),
                                                    )
                                                    .children(|ui| {
                                                        ui.container(
                                                            Style::row()
                                                                .w(48)
                                                                .h(48)
                                                                .rounded(999)
                                                                .items_center()
                                                                .justify_center()
                                                                .bg(theme.surface)
                                                                .border(1, theme.border),
                                                        )
                                                        .children(|ui| {
                                                            ui.icon(IconName::Wifi)
                                                                .text_color(accent);
                                                        });
                                                        ui.heading("未找到附近的服务端")
                                                            .text_size(14);
                                                        let reason = if self
                                                            .nearby_reason
                                                            .is_empty()
                                                        {
                                                            "当前未发现同组织已验证服务端，可重新查找或手动输入地址。"
                                                        } else {
                                                            &self.nearby_reason
                                                        };
                                                        ui.text(reason)
                                                            .text_sm()
                                                            .text_color(theme.muted_foreground);
                                                        ui.row().gap(10).children(|ui| {
                                                            if ui
                                                                .button("重新查找")
                                                                .outline()
                                                                .clicked()
                                                            {
                                                                self.refresh_nearby_servers();
                                                            }
                                                            if ui
                                                                .button("手动输入地址")
                                                                .primary()
                                                                .clicked()
                                                            {
                                                                self.onboarding_mode =
                                                                    OnboardingMode::Manual;
                                                            }
                                                        });
                                                    });
                                                } else {
                                                    // AirDrop-style side-by-side circular icons + names
                                                    let cands = self.nearby_candidates.clone();
                                                    let selected_id =
                                                        self.selected_nearby_id.clone();
                                                    ui.container(
                                                        Style::row()
                                                            .w_fill()
                                                            .p(18)
                                                            .gap(18)
                                                            .rounded(12)
                                                            .justify_center()
                                                            .bg(theme.background)
                                                            .border(1, theme.border),
                                                    )
                                                    .children(|ui| {
                                                        for cand in &cands {
                                                            let is_sel = cand.id == selected_id;
                                                            let border_col = if is_sel {
                                                                accent
                                                            } else {
                                                                theme.border
                                                            };
                                                            let disc_bg = if is_sel {
                                                                accent.alpha(0.14)
                                                            } else {
                                                                theme.surface
                                                            };
                                                            let (_, item_resp) = ui
                                                                .column()
                                                                .w(116)
                                                                .gap(8)
                                                                .items_center()
                                                                .children_with_response(|ui| {
                                                                    ui.row()
                                                                        .w(56)
                                                                        .h(56)
                                                                        .rounded_full()
                                                                        .items_center()
                                                                        .justify_center()
                                                                        .bg(disc_bg)
                                                                        .border(
                                                                            if is_sel { 2 } else { 1 },
                                                                            border_col,
                                                                        )
                                                                        .children(|ui| {
                                                                            ui.icon(IconName::Server)
                                                                                .text_color(if is_sel {
                                                                                    accent
                                                                                } else {
                                                                                    theme.foreground
                                                                                });
                                                                        });
                                                                    ui.text(&cand.name)
                                                                        .text_sm()
                                                                        .text_color(if is_sel {
                                                                            accent
                                                                        } else {
                                                                            theme.foreground
                                                                        });
                                                                    if !cand.org_name.is_empty() {
                                                                        ui.text(&cand.org_name)
                                                                            .text_sm()
                                                                            .text_color(
                                                                                theme
                                                                                    .muted_foreground,
                                                                            );
                                                                    }
                                                                });
                                                            if item_resp.clicked() {
                                                                self.selected_nearby_id =
                                                                    cand.id.clone();
                                                            }
                                                        }
                                                    });

                                                    let connect_label = match self.selected_nearby()
                                                    {
                                                        Some(s) => format!("连接到 {}", s.name),
                                                        None => "连接".to_string(),
                                                    };
                                                    if ui
                                                        .button(connect_label)
                                                        .primary()
                                                        .w_fill()
                                                        .clicked()
                                                    {
                                                        if let Some(sel) = self.selected_nearby() {
                                                            self.server_input = sel.server_url;
                                                            self.onboarding_mode =
                                                                OnboardingMode::Token;
                                                        } else {
                                                            self.toast("请先点选一台附近的服务端");
                                                        }
                                                    }
                                                }

                                                ui.row().gap(12).children(|ui| {
                                                    if !self.nearby_candidates.is_empty() {
                                                        if ui
                                                            .button("手动输入地址")
                                                            .ghost()
                                                            .small()
                                                            .clicked()
                                                        {
                                                            self.onboarding_mode =
                                                                OnboardingMode::Manual;
                                                        }
                                                        if ui
                                                            .button("重新查找")
                                                            .ghost()
                                                            .small()
                                                            .clicked()
                                                        {
                                                            self.refresh_nearby_servers();
                                                        }
                                                    }
                                                    if ui
                                                        .button("诊断信息")
                                                        .ghost()
                                                        .small()
                                                        .clicked()
                                                    {
                                                        self.show_onboarding_diag = true;
                                                    }
                                                });
                                            }
                                            OnboardingMode::Token => {
                                                ui.heading("输入接入密码").text_size(18);
                                                ui.text(format!(
                                                    "目标服务端：{}",
                                                    self.server_input
                                                ))
                                                .text_sm()
                                                .text_color(theme.muted_foreground);
                                                ui.text("接入密码（6–20 位）").text_sm();
                                                ui.text_input(&mut self.token_input)
                                                    .placeholder("输入管理员设置的 6–20 位设备接入密码")
                                                    .w_fill();
                                                if ui.button("连接").primary().w_fill().clicked() {
                                                    self.probe_and_fetch_schema();
                                                }
                                                ui.row().gap(12).children(|ui| {
                                                    if ui
                                                        .button("附近的服务端")
                                                        .ghost()
                                                        .small()
                                                        .clicked()
                                                    {
                                                        self.onboarding_mode =
                                                            OnboardingMode::Nearby;
                                                    }
                                                    let adv = if self.show_advanced {
                                                        "收起高级设置"
                                                    } else {
                                                        "高级设置"
                                                    };
                                                    if ui.button(adv).ghost().small().clicked() {
                                                        self.show_advanced = !self.show_advanced;
                                                    }
                                                    if ui
                                                        .button("诊断信息")
                                                        .ghost()
                                                        .small()
                                                        .clicked()
                                                    {
                                                        self.show_onboarding_diag = true;
                                                    }
                                                });
                                                if self.show_advanced {
                                                    ui.container(
                                                        Style::column()
                                                            .w_fill()
                                                            .p(12)
                                                            .gap(6)
                                                            .rounded(10)
                                                            .bg(theme.background)
                                                            .border(1, theme.border),
                                                    )
                                                    .children(|ui| {
                                                        ui.text("组织 CA 证书路径（可选，不关闭证书校验）")
                                                            .text_sm();
                                                        ui.text_input(&mut self.ca_cert_input)
                                                            .placeholder("/etc/auroraops/ca.pem")
                                                            .w_fill();
                                                    });
                                                }
                                            }
                                            OnboardingMode::Manual => {
                                                ui.heading("手动连接服务端").text_size(18);
                                                ui.text("填写服务端地址与 6–20 位设备接入密码完成连接。")
                                                    .text_sm()
                                                    .text_color(theme.muted_foreground);
                                                ui.text("服务端地址").text_sm();
                                                ui.text_input(&mut self.server_input)
                                                    .placeholder("https://ops.example.com")
                                                    .w_fill();
                                                ui.text("接入密码（6–20 位）").text_sm();
                                                ui.text_input(&mut self.token_input)
                                                    .placeholder("输入管理员设置的 6–20 位设备接入密码")
                                                    .w_fill();
                                                if ui.button("连接").primary().w_fill().clicked() {
                                                    self.probe_and_fetch_schema();
                                                }
                                                ui.row().gap(12).children(|ui| {
                                                    if ui
                                                        .button("附近的服务端")
                                                        .ghost()
                                                        .small()
                                                        .clicked()
                                                    {
                                                        self.onboarding_mode =
                                                            OnboardingMode::Nearby;
                                                    }
                                                    let adv = if self.show_advanced {
                                                        "收起高级设置"
                                                    } else {
                                                        "高级设置"
                                                    };
                                                    if ui.button(adv).ghost().small().clicked() {
                                                        self.show_advanced = !self.show_advanced;
                                                    }
                                                    if ui
                                                        .button("诊断信息")
                                                        .ghost()
                                                        .small()
                                                        .clicked()
                                                    {
                                                        self.show_onboarding_diag = true;
                                                    }
                                                });
                                                if self.show_advanced {
                                                    ui.container(
                                                        Style::column()
                                                            .w_fill()
                                                            .p(12)
                                                            .gap(6)
                                                            .rounded(10)
                                                            .bg(theme.background)
                                                            .border(1, theme.border),
                                                    )
                                                    .children(|ui| {
                                                        ui.text("组织 CA 证书路径（可选，不关闭证书校验）")
                                                            .text_sm();
                                                        ui.text_input(&mut self.ca_cert_input)
                                                            .placeholder("/etc/auroraops/ca.pem")
                                                            .w_fill();
                                                    });
                                                }
                                            }
                                        }
                                    } else if self.wizard_step == 2 {
                                        ui.heading("填写设备资料").text_size(18);
                                        ui.text("设备名称（必填）").text_sm();
                                        ui.text_input(&mut self.device_name_input).w_fill();
                                        if self.location_choices.len() > 1 {
                                            ui.text("设备位置（可选）").text_sm();
                                            ui.combobox(&mut self.location_choice, &self.location_choices)
                                                .placeholder("搜索可用位置")
                                                .w_fill();
                                        }
                                        if self.location_choice == 0 {
                                            ui.text("设备位置备注（可选）").text_sm();
                                            ui.text_input(&mut self.location_input)
                                                .placeholder("可留空")
                                                .w_fill();
                                        } else {
                                            ui.text("登记成功后会绑定组织位置；此处不修改位置备注。")
                                                .text_sm()
                                                .text_color(theme.muted_foreground);
                                        }
                                        for f in &self.fields {
                                            ui.text(&f.label).text_sm();
                                            let entry = self
                                                .dynamic_inputs
                                                .entry(f.field_key.clone())
                                                .or_default();
                                            ui.text_input(entry).w_fill();
                                        }
                                        ui.text("设置设备密码（至少 6 位）").text_sm();
                                        ui.text_input(&mut self.password_input).password().w_fill();
                                        ui.text("确认设备密码").text_sm();
                                        ui.text_input(&mut self.password_confirm).password().w_fill();
                                        ui.row().gap(8).children(|ui| {
                                            if ui.button("上一步").outline().clicked() {
                                                self.wizard_step = 1;
                                            }
                                            if ui.button("提交登记").primary().clicked() {
                                                self.submit_enrollment();
                                            }
                                        });
                                    }

                                    if let Some((msg, until)) = &self.toast {
                                        if Instant::now() < *until {
                                            ui.text(msg).text_sm().text_color(accent);
                                        }
                                    }
                                });
                            });
                    });
                return;
            }

            // Registered state: 首页 / 设备资料 / 诊断日志 / 关于 (no tech-stack badges)
            let card = Style::column()
                .w_fill()
                .p(18)
                .gap(12)
                .rounded(12)
                .bg(theme.surface)
                .border(1, theme.border);

            ui.column()
                .w_fill()
                .h_fill()
                .bg(theme.background)
                .children(|ui| {
                    self.render_window_header(ui, false);

                    ui.row().w_fill().h_fill().children(|ui| {
                        ui.column()
                            .w(196)
                            .h_fill()
                            .p(10)
                            .gap(4)
                            .bg(theme.surface)
                            .border(1, theme.border)
                            .children(|ui| {
                                ui.sidebar_item(&mut self.page, Page::Home, "设备概览")
                                    .icon(IconName::Home);
                                let chat_label = if self.chat_unread > 0 {
                                    format!("协助与消息 ({})", self.chat_unread)
                                } else {
                                    "协助与消息".to_string()
                                };
                                ui.sidebar_item(&mut self.page, Page::Chat, &chat_label)
                                    .icon(IconName::Alert);
                                ui.sidebar_item(&mut self.page, Page::Profile, "设备资料")
                                    .icon(IconName::Settings);
                                ui.sidebar_item(&mut self.page, Page::Diagnostics, "诊断日志")
                                    .icon(IconName::Terminal);
                                ui.separator();
                                ui.sidebar_item(&mut self.page, Page::About, "外观与关于")
                                    .icon(IconName::Info);
                            });

                        if self.page == Page::Chat {
                            self.render_chat_page(ui, &theme, accent);
                        } else {
                        ui.scroll().w_fill().h_fill().children(|ui| {
                            ui.column().w_fill().p(22).gap(14).children(|ui| {
                                match self.page {
                                    Page::Home => {
                                        if let Some(st) = self.status.clone() {
                                            let is_online = st.online || st.management_connected;
                                            let status_badge_bg = if st.management_connected {
                                                Color::hex(0xDCFCE7)
                                            } else {
                                                Color::hex(0xFEF3C7)
                                            };
                                            let status_badge_fg = if st.management_connected {
                                                Color::hex(0x166534)
                                            } else {
                                                Color::hex(0x92400E)
                                            };
                                            let status_label = if st.management_connected {
                                                "在线 · 通道已建立"
                                            } else if is_online {
                                                "在线 · 重连中"
                                            } else {
                                                "待连接"
                                            };

                                            // 1. 状态主卡
                                            ui.container(card).children(|ui| {
                                                ui.row().w_fill().justify_between().items_center().children(|ui| {
                                                    ui.row().gap(8).items_center().children(|ui| {
                                                        ui.heading(format!(
                                                            "{} (设备 #{})",
                                                            st.device_name, st.device_id
                                                        ))
                                                        .text_size(16);
                                                        ui.container(
                                                            Style::row()
                                                                .bg(status_badge_bg)
                                                                .rounded(999.0)
                                                                .px(8.0)
                                                                .py(2.0),
                                                        )
                                                        .children(|ui| {
                                                            ui.text(status_label)
                                                                .text_sm()
                                                                .text_color(status_badge_fg);
                                                        });
                                                    });
                                                    ui.text(format!("v{}", env!("CARGO_PKG_VERSION")))
                                                        .text_sm()
                                                        .text_color(theme.muted_foreground);
                                                });

                                                ui.text(format!("服务端：{}", st.server_url))
                                                    .text_sm()
                                                    .text_color(theme.muted_foreground);

                                                if !st.management_connected && !st.last_error.trim().is_empty() {
                                                    ui.container(
                                                        Style::row()
                                                            .bg(Color::hex(0xFEE2E2))
                                                            .rounded(8.0)
                                                            .px(10.0)
                                                            .py(6.0),
                                                    )
                                                    .children(|ui| {
                                                        ui.text(format!("最近异常：{}", st.last_error))
                                                            .text_sm()
                                                            .text_color(Color::hex(0xB91C1C));
                                                    });
                                                }

                                                ui.row().gap(8).children(|ui| {
                                                    if ui.button("申请远程协助").primary().clicked() {
                                                        self.page = Page::Chat;
                                                        self.show_support_bar = true;
                                                        self.refresh_chat();
                                                    }
                                                });
                                            });

                                            // 2. 运行摘要卡
                                            ui.container(card).children(|ui| {
                                                ui.heading("设备信息").text_size(15);
                                                let loc_text = if st.location.trim().is_empty() {
                                                    "未分配位置"
                                                } else {
                                                    st.location.as_str()
                                                };
                                                ui.text(format!("位置：{loc_text}"))
                                                    .text_sm();
                                                ui.text(format!("设备编号：#{}", st.device_id))
                                                    .text_sm()
                                                    .text_color(theme.muted_foreground);
                                                if pending_count > 0 {
                                                    ui.text(format!("{} 条日志等待上报", pending_count))
                                                        .text_sm()
                                                        .text_color(theme.muted_foreground);
                                                }
                                            });

                                        }
                                    }
                                    Page::Chat => {}
                                    Page::Profile => {
                                        ui.container(card).children(|ui| {
                                            ui.heading(format!(
                                                "设备资料（服务端版本 v{}）",
                                                self.profile_version
                                            ))
                                            .text_size(15);
                                            if ui
                                                .button("刷新服务端最新资料")
                                                .outline()
                                                .small()
                                                .clicked()
                                            {
                                                self.load_server_profile();
                                            }
                                            ui.text("设备名称").text_sm();
                                            ui.text_input(&mut self.device_name_input).w_fill();
                                            ui.text("位置（可选）").text_sm();
                                            ui.text_input(&mut self.location_input).w_fill();
                                            ui.text("本机设备密码").text_sm();
                                            ui.text_input(&mut self.edit_password_input).password().w_fill();
                                            if ui.button("校验密码并保存").primary().clicked() {
                                                self.save_profile_changes();
                                            }
                                        });

                                        ui.container(card).children(|ui| {
                                            ui.heading("修改设备密码").text_size(15);
                                            ui.text("仅由本机服务限速校验并原子保存，旧密码立即失效，不影响注册与连接凭据。")
                                                .text_sm()
                                                .text_color(theme.muted_foreground);
                                            ui.text("当前设备密码").text_sm();
                                            ui.text_input(&mut self.old_pwd_input).password().w_fill();
                                            ui.text("新设备密码（至少 6 位）").text_sm();
                                            ui.text_input(&mut self.new_pwd_input).password().w_fill();
                                            ui.text("确认新设备密码").text_sm();
                                            ui.text_input(&mut self.confirm_new_pwd).password().w_fill();
                                            if ui.button("修改设备密码").outline().clicked() {
                                                self.change_device_password();
                                            }
                                        });
                                    }
                                    Page::Diagnostics => {
                                        ui.container(card).children(|ui| {
                                            ui.heading("诊断信息").text_size(15);
                                            if let Some(st) = &self.status {
                                                ui.text(format!(
                                                    "安装实例 UUIDv4（非凭据）: {}",
                                                    st.device_uuid
                                                ))
                                                .text_sm();
                                            }
                                            ui.text(format!(
                                                "本地 IPC: {} · {}",
                                                ipc::TRANSPORT_NAME, self.ipc_addr
                                            ))
                                            .text_sm()
                                            .text_color(theme.muted_foreground);
                                            ui.text(format!(
                                                "构建排障元数据: core=rust · gui=cpui · version={}",
                                                self.version
                                            ))
                                            .text_sm()
                                            .text_color(theme.muted_foreground);
                                            if let Some(d) = self.diag.clone() {
                                                ui.text(format!(
                                                    "待发送: {} · 上次上报: {}",
                                                    d.pending_count,
                                                    if d.last_diag_upload_at.is_empty() {
                                                        "尚未上报"
                                                    } else {
                                                        &d.last_diag_upload_at
                                                    }
                                                ))
                                                .text_sm();
                                                if !d.last_error.is_empty() {
                                                    ui.text(format!("最近错误: {}", d.last_error))
                                                        .text_sm()
                                                        .text_color(Color::hex(0xEF4444));
                                                }
                                            }
                                            if ui
                                                .button("立即上报待发送队列")
                                                .primary()
                                                .clicked()
                                            {
                                                self.flush_diagnostics();
                                            }
                                        });
                                    }
                                    Page::About => {
                                            ui.container(card).children(|ui| {
                                                ui.heading("托盘图标").text_size(15);
                                                ui.text("关闭窗口后后台服务与远程协助通道继续运行")
                                                    .text_sm()
                                                    .text_color(theme.muted_foreground);
                                                ui.row().gap(8).items_center().children(|ui| {
                                                    let (tray_png, _) = tray::resolve_tray_icon(
                                                        self.tray_style,
                                                        32,
                                                        self.is_dark(),
                                                    );
                                                    if let Ok(preview) = Bitmap::from_png(tray_png)
                                                    {
                                                        ui.image(&preview).w(24.0).h(24.0);
                                                    }
                                                    for style in [
                                                        TrayIconStyle::Color,
                                                        TrayIconStyle::Mono,
                                                        TrayIconStyle::System,
                                                    ] {
                                                        let clicked = if self.tray_style == style {
                                                            ui.button(style.label())
                                                                .primary()
                                                                .small()
                                                                .clicked()
                                                        } else {
                                                            ui.button(style.label())
                                                                .outline()
                                                                .small()
                                                                .clicked()
                                                        };
                                                        if clicked {
                                                            self.tray_style = style;
                                                            self.toast(format!(
                                                                "已切换为{}",
                                                                style.label()
                                                            ));
                                                        }
                                                    }
                                                });
                                            });
                                        ui.container(card).children(|ui| {
                                            ui.heading("关于 AuroraOps").text_size(16);
                                            ui.text(format!(
                                                "版本：{PRODUCT_EDITION_LABEL} {}",
                                                self.version
                                            ))
                                            .text_sm();
                                            ui.text("关闭窗口后，设备仍保持后台管理与远程协助能力。")
                                                .text_sm()
                                                .text_color(theme.muted_foreground);
                                        });
                                    }
                                }

                                if let Some((msg, until)) = &self.toast {
                                    if Instant::now() < *until {
                                        ui.text(msg).text_sm().text_color(accent);
                                    }
                                }
                            });
                        });
                        }
                    });
                });
        }
    }

    pub fn run(
        ipc_addr: String,
        version: String,
        initial_page: String,
        initial_mode: String,
        start_hidden: bool,
    ) -> Result<()> {
        #[cfg(target_os = "linux")]
        {
            let has_display = std::env::var("DISPLAY")
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false)
                || std::env::var("WAYLAND_DISPLAY")
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false);
            if !has_display {
                anyhow::bail!("cannot launch GUI without DISPLAY or WAYLAND_DISPLAY");
            }
        }
        let mut app = AuroraCpuiApp::new(ipc_addr, version, &initial_page, &initial_mode);
        app.start_hidden = start_hidden;
        let sock_path = crate::single_instance::default_instance_socket_path();
        let act_flag = app.activate_requested.clone();
        let act_waker = app.activate_waker.clone();
        match crate::single_instance::acquire_single_instance(&sock_path, move || {
            act_flag.store(true, std::sync::atomic::Ordering::SeqCst);
            if let Ok(guard) = act_waker.lock() {
                if let Some(w) = guard.as_ref() {
                    w.wake();
                }
            }
        }) {
            Ok(None) => {
                // Existing GUI instance is already running and has been signaled to focus.
                return Ok(());
            }
            Ok(Some(guard)) => {
                app._single_instance = Some(guard);
            }
            Err(_) => {
                // Non-fatal fallback: continue launching GUI if socket bind fails.
            }
        }
        let options = main_window_options();
        cpui::run_in_background(options, app)
            .map_err(|e| anyhow::anyhow!("cpui run failed: {e}"))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn main_window_uses_single_integrated_title_bar() {
            let opts = main_window_options();
            assert!(opts.decorations);
            assert!(opts.integrated_title_bar);
        }

        #[test]
        fn window_header_metrics_reserve_native_control_insets() {
            let (h_zero, l_zero, r_zero) = window_header_metrics(cpui::TitleBarInsets::default());
            assert_eq!(h_zero, WORKSPACE_TITLE_BAR_HEIGHT);
            assert_eq!(l_zero, 8.0);
            assert_eq!(r_zero, 8.0);

            let (h_mac, l_mac, r_mac) =
                window_header_metrics(cpui::TitleBarInsets::new(84.0, 0.0, 38.0));
            assert_eq!(h_mac, WORKSPACE_TITLE_BAR_HEIGHT);
            assert_eq!(l_mac, 92.0);
            assert_eq!(r_mac, 8.0);

            let (h_win, l_win, r_win) =
                window_header_metrics(cpui::TitleBarInsets::new(0.0, 138.0, 52.0));
            assert_eq!(h_win, 52.0);
            assert_eq!(l_win, 8.0);
            assert_eq!(r_win, 146.0);
        }
    }
}

#[cfg(feature = "gui")]
pub fn run(
    ipc_addr: String,
    version: String,
    initial_page: String,
    initial_mode: String,
    start_hidden: bool,
) -> anyhow::Result<()> {
    crate::channel::spawn_cua_local_bridge();
    native::run(ipc_addr, version, initial_page, initial_mode, start_hidden)
}

#[cfg(not(feature = "gui"))]
pub fn run(
    _ipc_addr: String,
    _version: String,
    _initial_page: String,
    _initial_mode: String,
    _start_hidden: bool,
) -> anyhow::Result<()> {
    anyhow::bail!("gui feature is not compiled into this binary")
}

pub fn supported() -> bool {
    cfg!(feature = "gui")
}
