mod channel;
mod desktop;
#[cfg(feature = "embedded-rdev-desktop")]
mod desktop_env;
mod discovery;
mod enroll_client;
mod files;
mod gui;
mod inventory;
mod ipc;
mod service;
mod state;
mod system_mode;
mod telemetry;
mod telemetry_extra;
mod telemetry_gpu;
mod telemetry_icons;
mod telemetry_proc_detail;
mod terminal;
mod tray;
mod weylus_service;
mod weylus_tunnel;
mod windows_service;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Result;
use clap::{Parser, Subcommand};

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Parser)]
#[command(
    name = "auroraops-client-rs",
    about = "AuroraOps Rust client (single executable, isolated service/gui processes)"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Run isolated background service daemon
    Service {
        #[arg(long)]
        state_dir: Option<PathBuf>,
        #[arg(long)]
        ipc_addr: Option<String>,
        #[arg(long, default_value = "")]
        ca_cert: String,
    },
    /// Linux system service with protected paths and an administrator-approved origin
    SystemService,
    /// Run Windows SCM service (LocalSystem, Session 0) with interactive SYSTEM desktop helper
    WindowsService {
        #[arg(long)]
        state_dir: Option<PathBuf>,
        #[arg(long)]
        ipc_addr: Option<String>,
        #[arg(long, default_value = "")]
        ca_cert: String,
        #[arg(long, default_value = windows_service::DEFAULT_HELPER_ADDR)]
        helper_addr: SocketAddr,
    },
    /// Internal interactive-session desktop helper spawned by WindowsService
    DesktopHelper {
        #[arg(long, default_value = windows_service::DEFAULT_HELPER_ADDR)]
        bind: SocketAddr,
    },
    /// Install & start the Windows SCM LocalSystem service (requires Administrator)
    InstallService {
        #[arg(long)]
        state_dir: Option<PathBuf>,
        #[arg(long)]
        ipc_addr: Option<String>,
        #[arg(long, default_value = "")]
        ca_cert: String,
        #[arg(long, default_value = windows_service::DEFAULT_HELPER_ADDR)]
        helper_addr: SocketAddr,
    },
    /// Stop & remove the Windows SCM service (requires Administrator)
    UninstallService,
    /// Run native CPUI desktop GUI in user session
    Gui {
        #[arg(long)]
        ipc_addr: Option<String>,
        #[arg(long, default_value = "home")]
        page: String,
        #[arg(long, default_value = "nearby")]
        mode: String,
        /// Start silently in system tray without opening the main window
        #[arg(long, alias = "silent", default_value_t = false)]
        start_hidden: bool,
    },
    /// Print build variant & IPC metadata
    Version,
}

fn default_state_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            if !local.trim().is_empty() {
                return PathBuf::from(local)
                    .join("AuroraOps")
                    .join("service-state");
            }
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            if !profile.trim().is_empty() {
                return PathBuf::from(profile)
                    .join(".auroraops")
                    .join("service-state");
            }
        }
        return PathBuf::from(r"C:\ProgramData\AuroraOps\state");
    }
    #[cfg(not(windows))]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join(".config")
                .join("auroraops")
                .join("service-state");
        }
        PathBuf::from("/var/lib/auroraops/state")
    }
}

pub(crate) fn build_service_runtime() -> Result<tokio::runtime::Runtime> {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    Ok(tokio::runtime::Builder::new_multi_thread()
        .worker_threads(cores.clamp(4, 32))
        .max_blocking_threads((cores * 4).clamp(16, 64))
        .thread_name("auroraops-rt")
        .enable_all()
        .build()?)
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Commands::Version => {
            println!(
                "auroraops-client-rs version={} core=rust gui=cpui gui_built={} ipc={}",
                VERSION,
                gui::supported(),
                ipc::TRANSPORT_NAME
            );
            Ok(())
        }
        Commands::Service {
            state_dir,
            ipc_addr,
            ca_cert,
        } => {
            let rt = build_service_runtime()?;
            rt.block_on(async move {
                let addr = ipc_addr.unwrap_or_else(ipc::default_address);
                let daemon = Arc::new(service::Daemon::new(service::ServiceConfig {
                    state_dir: state_dir.unwrap_or_else(default_state_dir),
                    ipc_addr: addr.clone(),
                    ca_cert_path: ca_cert,
                    version: VERSION.to_string(),
                    core_name: "rust".to_string(),
                    gui_name: "cpui".to_string(),
                    access_policy: ipc::AccessPolicy::default(),
                    machine_origin: None,
                    disable_discovery: false,
                    external_weylus_addr: None,
                })?);
                eprintln!(
                    "auroraops-client-rs service listening on {} ({}) uuid={}",
                    addr,
                    ipc::TRANSPORT_NAME,
                    daemon.device_uuid()
                );
                daemon.serve().await
            })
        }
        Commands::SystemService => {
            let daemon = Arc::new(service::Daemon::new(system_mode::config(VERSION)?)?);
            build_service_runtime()?.block_on(daemon.serve())
        }
        Commands::WindowsService {
            state_dir,
            ipc_addr,
            ca_cert,
            helper_addr,
        } => windows_service::run_windows_service(
            state_dir,
            ipc_addr,
            ca_cert,
            helper_addr,
            VERSION.to_string(),
        ),
        Commands::DesktopHelper { bind } => windows_service::run_desktop_helper(bind),
        Commands::InstallService {
            state_dir,
            ipc_addr,
            ca_cert,
            helper_addr,
        } => windows_service::install_service(state_dir, ipc_addr, ca_cert, helper_addr),
        Commands::UninstallService => windows_service::uninstall_service(),
        Commands::Gui {
            ipc_addr,
            page,
            mode,
            start_hidden,
        } => {
            #[cfg(target_os = "linux")]
            if unsafe { libc::geteuid() } == 0 {
                anyhow::bail!("run the Linux GUI as a regular user, not root");
            }
            let addr = ipc_addr.unwrap_or_else(ipc::default_address);
            gui::run(addr, VERSION.to_string(), page, mode, start_hidden)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_cli_rejects_demo_fixture_and_auto_connect_flags() {
        assert!(Cli::try_parse_from([
            "auroraops-client-rs",
            "service",
            "--nearby-fixture",
            "/tmp/fake.json"
        ])
        .is_err());
        assert!(Cli::try_parse_from([
            "auroraops-client-rs",
            "gui",
            "--auto-connect-url",
            "https://127.0.0.1:8443"
        ])
        .is_err());
        assert!(
            Cli::try_parse_from(["auroraops-client-rs", "gui", "--auto-token", "etok_demo"])
                .is_err()
        );

        // Normal production flags remain accepted.
        assert!(Cli::try_parse_from([
            "auroraops-client-rs",
            "service",
            "--state-dir",
            "/tmp/state",
            "--ipc-addr",
            "/tmp/rs.sock"
        ])
        .is_ok());
        assert!(Cli::try_parse_from([
            "auroraops-client-rs",
            "gui",
            "--ipc-addr",
            "/tmp/rs.sock",
            "--page",
            "home",
            "--mode",
            "manual"
        ])
        .is_ok());
        assert!(Cli::try_parse_from([
            "auroraops-client-rs",
            "windows-service",
            "--state-dir",
            r"C:\ProgramData\AuroraOps\service-state",
            "--helper-addr",
            "127.0.0.1:1701"
        ])
        .is_ok());
        assert!(Cli::try_parse_from([
            "auroraops-client-rs",
            "desktop-helper",
            "--bind",
            "127.0.0.1:1701"
        ])
        .is_ok());
        assert!(Cli::try_parse_from(["auroraops-client-rs", "install-service"]).is_ok());
        assert!(Cli::try_parse_from(["auroraops-client-rs", "uninstall-service"]).is_ok());
    }
}
