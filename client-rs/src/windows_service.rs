//! Formal Windows Service (`AuroraOpsAgent`, `NT AUTHORITY\SYSTEM`, Session 0)
//! with an active-console interactive `SYSTEM` desktop helper (`desktop-helper`).
//!
//! Architecture:
//! - Session 0 (`windows-service`):
//!   - Runs under `LOCAL SYSTEM` managed by Windows SCM (`AUTO_START` + auto-recovery).
//!   - Runs the core `Daemon`: state store (`C:\ProgramData\AuroraOps\service-state`),
//!     outbound server control channel, hardware/peripheral inventory, remote terminal/files,
//!     and Named Pipe IPC (`\\.\pipe\AuroraOpsServiceV1`) with an explicit DACL allowing the
//!     local desktop tray GUI (`auroraops-client-rs.exe gui`) to connect cleanly.
//!   - Supervises a child `auroraops-client-rs.exe desktop-helper --bind 127.0.0.1:1701`
//!     launched into the active interactive console session (`WTSGetActiveConsoleSessionId`)
//!     using a duplicated `SYSTEM` primary token with `SetTokenInformation(TokenSessionId)`.
//!   - Automatically respawns `desktop-helper` on `SERVICE_CONTROL_SESSIONCHANGE` (logon,
//!     logoff, fast-user-switch, RDP reconnect) or unexpected exit.
//! - Active Console Session (`desktop-helper`):
//!   - Runs inside `winsta0\default` with `NT AUTHORITY\SYSTEM` privileges.
//!   - Hosts the embedded RDev/Weylus GPU desktop service on loopback `127.0.0.1:1701`,
//!     enabling DXGI/GDI screen capture and input injection across normal user desktops,
//!     elevated Administrator windows (no UIPI block), UAC Secure Desktop, and Lock/Login
//!     screens (`winsta0\Winlogon`) via `OpenInputDesktop` + `SetThreadDesktop`.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use anyhow::Result;

#[allow(dead_code)]
pub const SERVICE_NAME: &str = "AuroraOpsAgent";
#[allow(dead_code)]
pub const SERVICE_DISPLAY_NAME: &str = "AuroraOps Client Service";
#[allow(dead_code)]
pub const SERVICE_DESCRIPTION: &str =
    "AuroraOps endpoint management service (LocalSystem SCM service with interactive desktop helper for elevated/UAC/Winlogon remote control).";
#[allow(dead_code)]
pub const DEFAULT_SYSTEM_STATE_DIR: &str = r"C:\ProgramData\AuroraOps\service-state";
pub const DEFAULT_HELPER_ADDR: &str = "127.0.0.1:1701";

/// Quote an argument for Windows CreateProcess / SCM command lines.
pub fn quote_windows_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_string();
    }
    if !arg.bytes().any(|b| matches!(b, b' ' | b'\t' | b'"')) {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            for _ in 0..(backslashes * 2 + 1) {
                out.push('\\');
            }
            out.push('"');
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push('\\');
            }
            backslashes = 0;
            out.push(ch);
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

/// Build the SCM `lpBinaryPathName` for `AuroraOpsAgent`.
pub fn format_service_bin_path(
    exe: &Path,
    state_dir: &Path,
    ipc_addr: Option<&str>,
    ca_cert: &str,
    helper_addr: SocketAddr,
) -> String {
    let mut parts = vec![
        quote_windows_arg(&exe.to_string_lossy()),
        "windows-service".to_string(),
        "--state-dir".to_string(),
        quote_windows_arg(&state_dir.to_string_lossy()),
        "--helper-addr".to_string(),
        quote_windows_arg(&helper_addr.to_string()),
    ];
    if let Some(addr) = ipc_addr {
        if !addr.trim().is_empty() {
            parts.push("--ipc-addr".to_string());
            parts.push(quote_windows_arg(addr.trim()));
        }
    }
    if !ca_cert.trim().is_empty() {
        parts.push("--ca-cert".to_string());
        parts.push(quote_windows_arg(ca_cert.trim()));
    }
    parts.join(" ")
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::c_void;
    use std::fs::OpenOptions;
    use std::io::Write;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::time::Duration;

    use anyhow::{bail, Context};
    use tokio::sync::watch;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_FAILED_SERVICE_CONTROLLER_CONNECT,
        ERROR_SERVICE_ALREADY_RUNNING, ERROR_SERVICE_EXISTS, HANDLE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::{
        DuplicateTokenEx, SecurityImpersonation, SetTokenInformation, TokenPrimary, TokenSessionId,
        TOKEN_ADJUST_PRIVILEGES, TOKEN_ADJUST_SESSIONID, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE,
        TOKEN_QUERY,
    };
    use windows_sys::Win32::System::RemoteDesktop::WTSGetActiveConsoleSessionId;
    use windows_sys::Win32::System::Services::{
        ChangeServiceConfig2W, ChangeServiceConfigW, CloseServiceHandle, ControlService,
        CreateServiceW, DeleteService, OpenSCManagerW, OpenServiceW, QueryServiceStatus,
        RegisterServiceCtrlHandlerExW, SetServiceStatus, StartServiceCtrlDispatcherW,
        StartServiceW, SC_ACTION, SC_ACTION_RESTART, SC_HANDLE, SC_MANAGER_ALL_ACCESS,
        SERVICE_ACCEPT_SESSIONCHANGE, SERVICE_ACCEPT_SHUTDOWN, SERVICE_ACCEPT_STOP,
        SERVICE_ALL_ACCESS, SERVICE_AUTO_START, SERVICE_CONFIG_DESCRIPTION,
        SERVICE_CONFIG_FAILURE_ACTIONS, SERVICE_CONTROL_INTERROGATE, SERVICE_CONTROL_SESSIONCHANGE,
        SERVICE_CONTROL_SHUTDOWN, SERVICE_CONTROL_STOP, SERVICE_DESCRIPTIONW, SERVICE_ERROR_NORMAL,
        SERVICE_FAILURE_ACTIONSW, SERVICE_RUNNING, SERVICE_START_PENDING,
        SERVICE_STATUS, SERVICE_STATUS_HANDLE, SERVICE_STOPPED, SERVICE_STOP_PENDING,
        SERVICE_TABLE_ENTRYW, SERVICE_WIN32_OWN_PROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        CreateProcessAsUserW, GetCurrentProcess, GetExitCodeProcess, OpenProcessToken,
        TerminateProcess, WaitForSingleObject, CREATE_NO_WINDOW, NORMAL_PRIORITY_CLASS,
        PROCESS_INFORMATION, STARTF_USESHOWWINDOW, STARTUPINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

    const MAXIMUM_ALLOWED: u32 = 0x0200_0000;
    const SERVICE_LOG_PATH: &str = r"C:\ProgramData\AuroraOps\logs\windows-service.log";

    struct LaunchConfig {
        state_dir: PathBuf,
        ipc_addr: String,
        ca_cert: String,
        helper_addr: SocketAddr,
        version: String,
    }

    struct ControlState {
        status_handle: usize,
        shutdown_tx: watch::Sender<bool>,
        shutdown_flag: Arc<AtomicBool>,
        session_changed: Arc<AtomicBool>,
    }

    static LAUNCH_CFG: OnceLock<LaunchConfig> = OnceLock::new();
    static CTRL_STATE: OnceLock<ControlState> = OnceLock::new();

    fn to_wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn log_line(msg: &str) {
        let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let line = format!("[{ts}] {msg}\n");
        eprint!("{line}");
        let path = Path::new(SERVICE_LOG_PATH);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = f.write_all(line.as_bytes());
        }
    }

    fn set_scm_status(
        handle: SERVICE_STATUS_HANDLE,
        state: u32,
        controls: u32,
        win32_exit: u32,
        wait_hint: u32,
    ) {
        if handle.is_null() {
            return;
        }
        let status = SERVICE_STATUS {
            dwServiceType: SERVICE_WIN32_OWN_PROCESS,
            dwCurrentState: state,
            dwControlsAccepted: controls,
            dwWin32ExitCode: win32_exit,
            dwServiceSpecificExitCode: 0,
            dwCheckPoint: 0,
            dwWaitHint: wait_hint,
        };
        unsafe {
            SetServiceStatus(handle, &status);
        }
    }

    unsafe extern "system" fn service_ctrl_handler(
        control: u32,
        _event_type: u32,
        _event_data: *mut c_void,
        _context: *mut c_void,
    ) -> u32 {
        let Some(ctrl) = CTRL_STATE.get() else {
            return 0;
        };
        let handle = ctrl.status_handle as SERVICE_STATUS_HANDLE;
        match control {
            SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN => {
                log_line(&format!(
                    "SCM control received ({control}), stopping service..."
                ));
                set_scm_status(handle, SERVICE_STOP_PENDING, 0, 0, 10_000);
                ctrl.shutdown_flag.store(true, Ordering::SeqCst);
                let _ = ctrl.shutdown_tx.send(true);
                0
            }
            SERVICE_CONTROL_SESSIONCHANGE => {
                log_line("SCM SERVICE_CONTROL_SESSIONCHANGE received, scheduling helper check");
                ctrl.session_changed.store(true, Ordering::SeqCst);
                0
            }
            SERVICE_CONTROL_INTERROGATE => 0,
            _ => 0,
        }
    }

    unsafe extern "system" fn service_main(_argc: u32, _argv: *mut *mut u16) {
        let Some(cfg) = LAUNCH_CFG.get() else {
            return;
        };
        let name_w = to_wide(SERVICE_NAME);
        let handle =
            RegisterServiceCtrlHandlerExW(name_w.as_ptr(), Some(service_ctrl_handler), null_mut());
        if handle.is_null() {
            log_line(&format!(
                "RegisterServiceCtrlHandlerExW failed: err={}",
                GetLastError()
            ));
            return;
        }

        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let shutdown_flag = Arc::new(AtomicBool::new(false));
        let session_changed = Arc::new(AtomicBool::new(false));
        let _ = CTRL_STATE.set(ControlState {
            status_handle: handle as usize,
            shutdown_tx,
            shutdown_flag: Arc::clone(&shutdown_flag),
            session_changed: Arc::clone(&session_changed),
        });

        set_scm_status(handle, SERVICE_START_PENDING, 0, 0, 10_000);
        log_line(&format!(
            "starting AuroraOps Windows Service state_dir={} ipc={} helper={}",
            cfg.state_dir.display(),
            cfg.ipc_addr,
            cfg.helper_addr
        ));

        let exit_code = match run_service_body(cfg, shutdown_rx, shutdown_flag, session_changed, Some(handle)) {
            Ok(()) => {
                log_line("AuroraOps Windows Service stopped cleanly");
                0
            }
            Err(e) => {
                log_line(&format!("AuroraOps Windows Service exited with error: {e:#}"));
                1
            }
        };

        set_scm_status(handle, SERVICE_STOPPED, 0, exit_code, 0);
    }

    fn run_service_body(
        cfg: &LaunchConfig,
        shutdown_rx: watch::Receiver<bool>,
        shutdown_flag: Arc<AtomicBool>,
        session_changed: Arc<AtomicBool>,
        scm_handle: Option<SERVICE_STATUS_HANDLE>,
    ) -> Result<()> {
        let _ = std::fs::create_dir_all(&cfg.state_dir);

        let rt = crate::build_service_runtime()
            .context("build tokio runtime for Windows service")?;

        let daemon = Arc::new(crate::service::Daemon::new(crate::service::ServiceConfig {
            state_dir: cfg.state_dir.clone(),
            ipc_addr: cfg.ipc_addr.clone(),
            ca_cert_path: cfg.ca_cert.clone(),
            version: cfg.version.clone(),
            core_name: "rust".to_string(),
            gui_name: "cpui".to_string(),
            access_policy: crate::ipc::AccessPolicy::default(),
            machine_origin: None,
            disable_discovery: false,
            external_weylus_addr: Some(cfg.helper_addr),
        })?);

        // Spawn interactive-session SYSTEM desktop-helper supervisor thread.
        let helper_addr = cfg.helper_addr;
        let sup_shutdown = Arc::clone(&shutdown_flag);
        let sup_session_changed = Arc::clone(&session_changed);
        let supervisor = std::thread::Builder::new()
            .name("auroraops-desktop-supervisor".into())
            .spawn(move || {
                supervise_desktop_helper(helper_addr, sup_shutdown, sup_session_changed);
            })
            .context("spawn desktop-helper supervisor thread")?;

        if let Some(handle) = scm_handle {
            set_scm_status(
                handle,
                SERVICE_RUNNING,
                SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_SESSIONCHANGE,
                0,
                0,
            );
        }

        let serve_res = rt.block_on(daemon.serve_until(shutdown_rx));

        // Signal supervisor to stop and reap the interactive desktop helper.
        shutdown_flag.store(true, Ordering::SeqCst);
        let _ = supervisor.join();
        serve_res
    }

    fn spawn_system_helper_in_session(
        session_id: u32,
        exe: &Path,
        bind_addr: SocketAddr,
    ) -> Result<HANDLE> {
        unsafe {
            let mut proc_token: HANDLE = null_mut();
            let desired = TOKEN_DUPLICATE
                | TOKEN_ASSIGN_PRIMARY
                | TOKEN_QUERY
                | TOKEN_ADJUST_SESSIONID
                | TOKEN_ADJUST_PRIVILEGES;
            if OpenProcessToken(GetCurrentProcess(), desired, &mut proc_token) == 0 {
                bail!("OpenProcessToken failed: err={}", GetLastError());
            }

            let mut primary_token: HANDLE = null_mut();
            let dup_ok = DuplicateTokenEx(
                proc_token,
                MAXIMUM_ALLOWED,
                null(),
                SecurityImpersonation,
                TokenPrimary,
                &mut primary_token,
            );
            CloseHandle(proc_token);
            if dup_ok == 0 {
                bail!("DuplicateTokenEx failed: err={}", GetLastError());
            }

            let sid = session_id;
            if SetTokenInformation(
                primary_token,
                TokenSessionId,
                &sid as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            ) == 0
            {
                let err = GetLastError();
                CloseHandle(primary_token);
                bail!(
                    "SetTokenInformation(TokenSessionId={session_id}) failed: err={err} (requires LocalSystem / SE_TCB_NAME)"
                );
            }

            let cmdline = format!(
                "{} desktop-helper --bind {}",
                quote_windows_arg(&exe.to_string_lossy()),
                bind_addr
            );
            let mut cmdline_w = to_wide(&cmdline);
            let mut desktop_w = to_wide(r"winsta0\default");
            let workdir_w = exe.parent().map(|p| to_wide(&p.to_string_lossy()));

            let mut si: STARTUPINFOW = std::mem::zeroed();
            si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
            si.lpDesktop = desktop_w.as_mut_ptr();
            si.dwFlags = STARTF_USESHOWWINDOW;
            si.wShowWindow = SW_HIDE as u16;

            let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
            let created = CreateProcessAsUserW(
                primary_token,
                null(),
                cmdline_w.as_mut_ptr(),
                null(),
                null(),
                0,
                CREATE_NO_WINDOW | NORMAL_PRIORITY_CLASS,
                null(),
                workdir_w.as_ref().map_or(null(), |v| v.as_ptr()),
                &si,
                &mut pi,
            );
            CloseHandle(primary_token);

            if created == 0 {
                bail!(
                    "CreateProcessAsUserW(session={session_id}) failed: err={}",
                    GetLastError()
                );
            }

            if !pi.hThread.is_null() {
                CloseHandle(pi.hThread);
            }
            log_line(&format!(
                "spawned interactive desktop-helper pid={} in session={} bind={}",
                pi.dwProcessId, session_id, bind_addr
            ));
            Ok(pi.hProcess)
        }
    }

    fn terminate_and_close(proc_handle: HANDLE) {
        if proc_handle.is_null() {
            return;
        }
        unsafe {
            let _ = TerminateProcess(proc_handle, 0);
            let _ = WaitForSingleObject(proc_handle, 3000);
            CloseHandle(proc_handle);
        }
    }

    fn supervise_desktop_helper(
        bind_addr: SocketAddr,
        shutdown: Arc<AtomicBool>,
        session_changed: Arc<AtomicBool>,
    ) {
        let Ok(exe) = std::env::current_exe() else {
            log_line("desktop-helper supervisor failed to resolve current_exe");
            return;
        };

        let mut child: Option<(u32, HANDLE)> = None;

        while !shutdown.load(Ordering::SeqCst) {
            let active_sid = unsafe { WTSGetActiveConsoleSessionId() };

            // Check if current child is still alive and in the active console session.
            if let Some((child_sid, handle)) = child {
                let wait = unsafe { WaitForSingleObject(handle, 500) };
                if wait == WAIT_OBJECT_0 {
                    let mut code: u32 = 0;
                    unsafe {
                        GetExitCodeProcess(handle, &mut code);
                        CloseHandle(handle);
                    }
                    log_line(&format!(
                        "desktop-helper in session={child_sid} exited with code={code}"
                    ));
                    child = None;
                    std::thread::sleep(Duration::from_millis(1200));
                    continue;
                }

                let changed = session_changed.swap(false, Ordering::SeqCst);
                if active_sid != child_sid && active_sid != 0xFFFF_FFFF {
                    log_line(&format!(
                        "active console session switched {child_sid} -> {active_sid}; restarting desktop-helper"
                    ));
                    terminate_and_close(handle);
                    child = None;
                    continue;
                }
                if changed && active_sid == 0xFFFF_FFFF {
                    log_line("console session detached; stopping desktop-helper");
                    terminate_and_close(handle);
                    child = None;
                    continue;
                }
                continue;
            }

            if active_sid == 0xFFFF_FFFF {
                std::thread::sleep(Duration::from_secs(1));
                continue;
            }

            match spawn_system_helper_in_session(active_sid, &exe, bind_addr) {
                Ok(handle) => {
                    session_changed.store(false, Ordering::SeqCst);
                    child = Some((active_sid, handle));
                }
                Err(e) => {
                    log_line(&format!(
                        "failed to launch desktop-helper in session={active_sid}: {e:#}"
                    ));
                    std::thread::sleep(Duration::from_secs(3));
                }
            }
        }

        if let Some((sid, handle)) = child {
            log_line(&format!("shutting down desktop-helper in session={sid}"));
            terminate_and_close(handle);
        }
    }

    pub fn run_windows_service(
        state_dir: Option<PathBuf>,
        ipc_addr: Option<String>,
        ca_cert: String,
        helper_addr: SocketAddr,
        version: String,
    ) -> Result<()> {
        let cfg = LaunchConfig {
            state_dir: state_dir.unwrap_or_else(|| PathBuf::from(DEFAULT_SYSTEM_STATE_DIR)),
            ipc_addr: ipc_addr.unwrap_or_else(crate::ipc::default_address),
            ca_cert,
            helper_addr,
            version,
        };
        let _ = LAUNCH_CFG.set(cfg);

        let mut name_w = to_wide(SERVICE_NAME);
        let table = [
            SERVICE_TABLE_ENTRYW {
                lpServiceName: name_w.as_mut_ptr(),
                lpServiceProc: Some(service_main),
            },
            SERVICE_TABLE_ENTRYW {
                lpServiceName: null_mut(),
                lpServiceProc: None,
            },
        ];

        let ok = unsafe { StartServiceCtrlDispatcherW(table.as_ptr()) };
        if ok != 0 {
            return Ok(());
        }

        let err = unsafe { GetLastError() };
        if err == ERROR_FAILED_SERVICE_CONTROLLER_CONNECT {
            // Interactive console invocation (e.g. elevated debug run).
            let Some(cfg) = LAUNCH_CFG.get() else {
                bail!("service config missing");
            };
            log_line(
                "not started by SCM (err=1063); running windows-service in foreground console mode",
            );
            let (shutdown_tx, shutdown_rx) = watch::channel(false);
            let shutdown_flag = Arc::new(AtomicBool::new(false));
            let session_changed = Arc::new(AtomicBool::new(false));
            let ctrl_flag = Arc::clone(&shutdown_flag);
            let ctrl_tx = shutdown_tx.clone();
            std::thread::spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build();
                if let Ok(rt) = rt {
                    rt.block_on(async move {
                        let _ = tokio::signal::ctrl_c().await;
                        ctrl_flag.store(true, Ordering::SeqCst);
                        let _ = ctrl_tx.send(true);
                    });
                }
            });
            return run_service_body(cfg, shutdown_rx, shutdown_flag, session_changed, None);
        }

        bail!("StartServiceCtrlDispatcherW failed: err={err}");
    }

    pub fn run_desktop_helper(bind_addr: SocketAddr) -> Result<()> {
        crate::channel::spawn_cua_local_bridge();
        let capture_addr = crate::desktop::helper_capture_addr(bind_addr);
        std::thread::Builder::new()
            .name("auroraops-helper-capture".into())
            .spawn(move || {
                log_line(&format!(
                    "desktop-helper starting JPEG capture server on {capture_addr}"
                ));
                if let Err(err) = crate::desktop::serve_helper_capture(capture_addr) {
                    log_line(&format!(
                        "desktop-helper JPEG capture server exited on {capture_addr}: {err:#}"
                    ));
                }
            })
            .context("spawn desktop-helper JPEG capture server thread")?;

        log_line(&format!("desktop-helper starting Weylus on {bind_addr}"));
        let _weylus = crate::weylus_service::start_exact(bind_addr);
        if _weylus.is_some() {
            log_line(&format!("desktop-helper Weylus active on {bind_addr}"));
        } else {
            log_line(&format!(
                "desktop-helper warning: Weylus unavailable on {bind_addr}, continuing with Airhand + JPEG"
            ));
        }
        let airhand_addr = crate::airhand::helper_airhand_addr(bind_addr);
        let _airhand = crate::airhand::service::start_exact(airhand_addr);
        if _airhand.is_some() {
            log_line(&format!(
                "desktop-helper Airhand active on {airhand_addr}"
            ));
        } else {
            log_line(&format!(
                "desktop-helper warning: Airhand failed to bind {airhand_addr}"
            ));
        }
        if _weylus.is_none() && _airhand.is_none() {
            anyhow::bail!(
                "failed to start both Weylus ({bind_addr}) and Airhand ({airhand_addr}) desktop hosts"
            );
        }
        log_line(&format!(
            "desktop-helper active (weylus={}, capture={capture_addr}, airhand={})",
            _weylus.is_some(),
            _airhand.is_some()
        ));
        loop {
            std::thread::sleep(Duration::from_secs(60));
        }
    }

    pub fn install_service(
        state_dir: Option<PathBuf>,
        ipc_addr: Option<String>,
        ca_cert: String,
        helper_addr: SocketAddr,
    ) -> Result<()> {
        let exe = std::env::current_exe().context("resolve current executable path")?;
        let state_dir = state_dir.unwrap_or_else(|| PathBuf::from(DEFAULT_SYSTEM_STATE_DIR));
        std::fs::create_dir_all(&state_dir)
            .with_context(|| format!("create state dir {}", state_dir.display()))?;

        let bin_path =
            format_service_bin_path(&exe, &state_dir, ipc_addr.as_deref(), &ca_cert, helper_addr);
        let name_w = to_wide(SERVICE_NAME);
        let display_w = to_wide(SERVICE_DISPLAY_NAME);
        let bin_w = to_wide(&bin_path);
        let mut desc_w = to_wide(SERVICE_DESCRIPTION);

        unsafe {
            let scm: SC_HANDLE = OpenSCManagerW(null(), null(), SC_MANAGER_ALL_ACCESS);
            if scm.is_null() {
                let err = GetLastError();
                bail!(
                    "OpenSCManagerW failed (err={err}). Administrator privileges are required; run in an elevated PowerShell or via scripts/install-windows-service.ps1"
                );
            }

            let mut svc: SC_HANDLE = CreateServiceW(
                scm,
                name_w.as_ptr(),
                display_w.as_ptr(),
                SERVICE_ALL_ACCESS,
                SERVICE_WIN32_OWN_PROCESS,
                SERVICE_AUTO_START,
                SERVICE_ERROR_NORMAL,
                bin_w.as_ptr(),
                null(),
                null_mut(),
                null(),
                null(), // LocalSystem
                null(),
            );

            if svc.is_null() {
                let err = GetLastError();
                if err == ERROR_SERVICE_EXISTS {
                    svc = OpenServiceW(scm, name_w.as_ptr(), SERVICE_ALL_ACCESS);
                    if svc.is_null() {
                        let open_err = GetLastError();
                        CloseServiceHandle(scm);
                        bail!("OpenServiceW({SERVICE_NAME}) failed: err={open_err}");
                    }
                    // Stop if running before updating config.
                    stop_service_handle(svc);
                    if ChangeServiceConfigW(
                        svc,
                        SERVICE_WIN32_OWN_PROCESS,
                        SERVICE_AUTO_START,
                        SERVICE_ERROR_NORMAL,
                        bin_w.as_ptr(),
                        null(),
                        null_mut(),
                        null(),
                        null(),
                        null(),
                        display_w.as_ptr(),
                    ) == 0
                    {
                        let cfg_err = GetLastError();
                        CloseServiceHandle(svc);
                        CloseServiceHandle(scm);
                        bail!("ChangeServiceConfigW failed: err={cfg_err}");
                    }
                } else {
                    CloseServiceHandle(scm);
                    bail!("CreateServiceW({SERVICE_NAME}) failed: err={err}");
                }
            }

            // Set service description.
            let mut desc = SERVICE_DESCRIPTIONW {
                lpDescription: desc_w.as_mut_ptr(),
            };
            let _ = ChangeServiceConfig2W(
                svc,
                SERVICE_CONFIG_DESCRIPTION,
                &mut desc as *mut _ as *const c_void,
            );

            // Configure automatic restart on failure (5s, 10s, 30s).
            let mut actions = [
                SC_ACTION {
                    Type: SC_ACTION_RESTART,
                    Delay: 5_000,
                },
                SC_ACTION {
                    Type: SC_ACTION_RESTART,
                    Delay: 10_000,
                },
                SC_ACTION {
                    Type: SC_ACTION_RESTART,
                    Delay: 30_000,
                },
            ];
            let mut failure = SERVICE_FAILURE_ACTIONSW {
                dwResetPeriod: 86_400,
                lpRebootMsg: null_mut(),
                lpCommand: null_mut(),
                cActions: actions.len() as u32,
                lpsaActions: actions.as_mut_ptr(),
            };
            let _ = ChangeServiceConfig2W(
                svc,
                SERVICE_CONFIG_FAILURE_ACTIONS,
                &mut failure as *mut _ as *const c_void,
            );

            // Start the service immediately.
            if StartServiceW(svc, 0, null()) == 0 {
                let start_err = GetLastError();
                if start_err != ERROR_SERVICE_ALREADY_RUNNING {
                    CloseServiceHandle(svc);
                    CloseServiceHandle(scm);
                    bail!("StartServiceW({SERVICE_NAME}) failed: err={start_err}");
                }
            }

            CloseServiceHandle(svc);
            CloseServiceHandle(scm);
        }

        println!(
            "Installed and started Windows Service '{SERVICE_NAME}' ({SERVICE_DISPLAY_NAME}) as LocalSystem."
        );
        println!("  Binary: {bin_path}");
        println!("  State:  {}", state_dir.display());
        println!("  Logs:   {SERVICE_LOG_PATH}");
        Ok(())
    }

    unsafe fn stop_service_handle(svc: SC_HANDLE) {
        let mut status: SERVICE_STATUS = std::mem::zeroed();
        let _ = ControlService(svc, SERVICE_CONTROL_STOP, &mut status);
        for _ in 0..40 {
            if QueryServiceStatus(svc, &mut status) == 0 || status.dwCurrentState == SERVICE_STOPPED
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }

    pub fn uninstall_service() -> Result<()> {
        let name_w = to_wide(SERVICE_NAME);
        unsafe {
            let scm = OpenSCManagerW(null(), null(), SC_MANAGER_ALL_ACCESS);
            if scm.is_null() {
                let err = GetLastError();
                bail!(
                    "OpenSCManagerW failed (err={err}). Administrator privileges are required."
                );
            }
            let svc = OpenServiceW(scm, name_w.as_ptr(), SERVICE_ALL_ACCESS);
            if svc.is_null() {
                let err = GetLastError();
                CloseServiceHandle(scm);
                bail!("OpenServiceW({SERVICE_NAME}) failed: err={err}");
            }

            stop_service_handle(svc);
            let ok = DeleteService(svc);
            let err = GetLastError();
            CloseServiceHandle(svc);
            CloseServiceHandle(scm);
            if ok == 0 {
                bail!("DeleteService({SERVICE_NAME}) failed: err={err}");
            }
        }
        println!("Stopped and uninstalled Windows Service '{SERVICE_NAME}'.");
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    use anyhow::bail;

    pub fn run_windows_service(
        _state_dir: Option<PathBuf>,
        _ipc_addr: Option<String>,
        _ca_cert: String,
        _helper_addr: SocketAddr,
        _version: String,
    ) -> Result<()> {
        bail!("windows-service is only supported on Windows")
    }

    pub fn run_desktop_helper(_bind_addr: SocketAddr) -> Result<()> {
        bail!("desktop-helper is only supported on Windows")
    }

    pub fn install_service(
        _state_dir: Option<PathBuf>,
        _ipc_addr: Option<String>,
        _ca_cert: String,
        _helper_addr: SocketAddr,
    ) -> Result<()> {
        bail!("install-service is only supported on Windows")
    }

    pub fn uninstall_service() -> Result<()> {
        bail!("uninstall-service is only supported on Windows")
    }
}

pub use imp::{install_service, run_desktop_helper, run_windows_service, uninstall_service};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_windows_arguments_and_formats_service_binary_path() {
        assert_eq!(quote_windows_arg("simple"), "simple");
        assert_eq!(
            quote_windows_arg(r"C:\Program Files\AuroraOps\auroraops-client-rs.exe"),
            r#""C:\Program Files\AuroraOps\auroraops-client-rs.exe""#
        );
        assert_eq!(
            quote_windows_arg(r#"dir with "quotes""#),
            r#""dir with \"quotes\"""#
        );

        let bin = format_service_bin_path(
            Path::new(r"C:\Program Files\AuroraOps\auroraops-client-rs.exe"),
            Path::new(r"C:\ProgramData\AuroraOps\service-state"),
            None,
            "",
            DEFAULT_HELPER_ADDR.parse().unwrap(),
        );
        assert_eq!(
            bin,
            r#""C:\Program Files\AuroraOps\auroraops-client-rs.exe" windows-service --state-dir C:\ProgramData\AuroraOps\service-state --helper-addr 127.0.0.1:1701"#
        );
    }
}
