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
    use cpui::{
        Align, App, AppControl, Appearance, Bitmap, Color, IconName, Options, Style, Theme, Ui,
        Window,
    };
    use cpui_desktop::{Tray, TrayEvent, TrayItem, TrayMenu};
    use serde_json::{Map, Value};

    use crate::enroll_client::{
        enrollment_location_choices, FieldDefinition, ProfileResponse, SchemaResponse, ServerInfo,
    };
    use crate::ipc;
    use crate::service::{
        ChangeDevicePasswordParams, DiagnosticsSnapshot, EnrollParams, FetchSchemaParams,
        NearbyServer, NearbyServersResult, ProbeParams, UpdateProfileParams,
    };
    use crate::state::PublicStatus;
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
        Profile,
        Diagnostics,
        About,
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
        last_poll: Instant,
    }

    impl AuroraCpuiApp {
        fn new(
            ipc_addr: String,
            version: String,
            initial_page: &str,
            initial_mode: &str,
        ) -> Self {
            let page = match initial_page.trim().to_ascii_lowercase().as_str() {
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
                last_poll: Instant::now(),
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

        fn refresh_from_service(&mut self) {
            match ipc::call_sync::<(), PublicStatus>(&self.ipc_addr, ipc::METHOD_GET_STATUS, None) {
                Ok(st) => {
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
                    if let Ok(d) = ipc::call_sync::<(), DiagnosticsSnapshot>(
                        &self.ipc_addr,
                        ipc::METHOD_GET_DIAGNOSTICS,
                        None,
                    ) {
                        self.diag = Some(d);
                    }
                }
                Err(e) => {
                    self.service_online = false;
                    self.service_error = e.to_string();
                }
            }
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
            if !self.started {
                self.started = true;
                app.open_window(Window::MAIN, main_window_options());

                if let Some(icon) = self.build_tray_bitmap(self.last_dark) {
                    if let Ok(tray) = Tray::new("cn.auroraops.client", &icon) {
                        tray.wake_with(app.waker());
                        let tip = self.current_tray_tooltip();
                        tray.set_tooltip(&tip);
                        tray.set_menu(
                            &TrayMenu::new()
                                .item(TrayItem::new("open", "显示主窗口"))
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

            // Without a desktop tray host, closing the main window should exit cleanly.
            if self.tray.is_none() && !app.windows().contains(&Window::MAIN) {
                app.quit();
            }
        }

        fn ui(&mut self, ui: &mut Ui<'_>) {
            if self.last_poll.elapsed() >= Duration::from_secs(3) {
                self.last_poll = Instant::now();
                self.refresh_from_service();
            }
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
                                        ui.text(format!(
                                            "后台服务未连接: {}",
                                            self.service_error
                                        ))
                                        .text_sm()
                                        .text_color(Color::hex(0xEF4444));
                                        if ui.button("重新检测服务").outline().small().clicked() {
                                            self.refresh_from_service();
                                        }
                                    }

                                    if self.show_onboarding_diag {
                                        ui.heading("诊断与本机运行信息").text_size(15);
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
                                ui.sidebar_item(&mut self.page, Page::Home, "首页")
                                    .icon(IconName::Home);
                                ui.sidebar_item(&mut self.page, Page::Profile, "设备资料")
                                    .icon(IconName::Settings);
                                ui.sidebar_item(&mut self.page, Page::Diagnostics, "诊断日志")
                                    .icon(IconName::Terminal);
                                ui.separator();
                                ui.sidebar_item(&mut self.page, Page::About, "关于")
                                    .icon(IconName::Info);
                            });

                        ui.scroll().w_fill().h_fill().children(|ui| {
                            ui.column().w_fill().p(22).gap(14).children(|ui| {
                                match self.page {
                                    Page::Home => {
                                        if let Some(st) = self.status.clone() {
                                            ui.container(card).children(|ui| {
                                                ui.heading(format!(
                                                    "{} (设备 #{})",
                                                    st.device_name, st.device_id
                                                ))
                                                .text_size(15);
                                                ui.text(format!("服务端: {}", st.server_url))
                                                    .text_sm();
                                                ui.text(format!(
                                                    "状态: {} · 连接: {}",
                                                    if st.online || st.management_connected {
                                                        "在线"
                                                    } else {
                                                        "待连接"
                                                    },
                                                    if st.management_connected {
                                                        "已建立"
                                                    } else {
                                                        "重连中"
                                                    },
                                                ))
                                                .text_sm()
                                                .text_color(theme.muted_foreground);
                                                ui.row().gap(8).children(|ui| {
                                                    if ui.button("设备资料").primary().clicked() {
                                                        self.page = Page::Profile;
                                                        self.load_server_profile();
                                                    }
                                                    if ui
                                                        .button(format!(
                                                            "诊断日志（待上报 {pending_count}）"
                                                        ))
                                                        .outline()
                                                        .clicked()
                                                    {
                                                        self.page = Page::Diagnostics;
                                                    }
                                                });
                                            });

                                            ui.container(card).children(|ui| {
                                                ui.heading("托盘图标").text_size(13);
                                                ui.text("关闭窗口后后台服务继续运行")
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
                                        }
                                    }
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
                                            ui.heading("诊断与本机运行信息").text_size(15);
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
                                            ui.heading("关于 AuroraOps").text_size(16);
                                            ui.text(format!(
                                                "版本：{PRODUCT_EDITION_LABEL} {}",
                                                self.version
                                            ))
                                            .text_sm();
                                            ui.text("客户端采用后台服务与桌面界面进程隔离设计，关闭界面不会影响已纳管设备的后台运行。")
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
                    });
                });
        }
    }

    pub fn run(
        ipc_addr: String,
        version: String,
        initial_page: String,
        initial_mode: String,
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
        let app = AuroraCpuiApp::new(ipc_addr, version, &initial_page, &initial_mode);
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
) -> anyhow::Result<()> {
    native::run(ipc_addr, version, initial_page, initial_mode)
}

#[cfg(not(feature = "gui"))]
pub fn run(
    _ipc_addr: String,
    _version: String,
    _initial_page: String,
    _initial_mode: String,
) -> anyhow::Result<()> {
    anyhow::bail!("gui feature is not compiled into this binary")
}

pub fn supported() -> bool {
    cfg!(feature = "gui")
}
