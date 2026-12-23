//! Optional session guards: prevent screen sleep during remote assistance
//! and lock workstation on disconnect (opt-in toggles).

#[cfg(target_os = "linux")]
use std::process::{Child, Command};

/// Holds an optional display/idle sleep inhibition lease until dropped or released.
#[derive(Default)]
pub struct PowerInhibitLease {
    #[cfg(target_os = "linux")]
    child: Option<Child>,
    active: bool,
}

impl PowerInhibitLease {
    pub fn acquire(reason: &str) -> Self {
        let why = if reason.is_empty() {
            "AuroraOps remote desktop session"
        } else {
            reason
        };
        #[cfg(target_os = "linux")]
        {
            if let Ok(child) = Command::new("systemd-inhibit")
                .args([
                    "--what=idle:sleep",
                    "--who=AuroraOps",
                    &format!("--why={why}"),
                    "--mode=block",
                    "sleep",
                    "infinity",
                ])
                .spawn()
            {
                return Self {
                    child: Some(child),
                    active: true,
                };
            }
            Self::default()
        }
        #[cfg(windows)]
        {
            const ES_CONTINUOUS: u32 = 0x8000_0000;
            const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
            const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;
            extern "system" {
                fn SetThreadExecutionState(es_flags: u32) -> u32;
            }
            let _ = why;
            let prev = unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)
            };
            Self { active: prev != 0 }
        }
        #[cfg(not(any(target_os = "linux", windows)))]
        {
            let _ = why;
            Self::default()
        }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn release(&mut self) {
        if !self.active {
            return;
        }
        self.active = false;
        #[cfg(target_os = "linux")]
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        #[cfg(windows)]
        {
            const ES_CONTINUOUS: u32 = 0x8000_0000;
            extern "system" {
                fn SetThreadExecutionState(es_flags: u32) -> u32;
            }
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        }
    }
}

impl Drop for PowerInhibitLease {
    fn drop(&mut self) {
        self.release();
    }
}

/// Locks the active desktop session (best effort, called only when `lockOnDisconnect` is enabled).
pub fn lock_workstation() {
    #[cfg(target_os = "linux")]
    {
        if Command::new("loginctl")
            .arg("lock-session")
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
        {
            return;
        }
        let _ = Command::new("xdg-screensaver").arg("lock").status();
    }
    #[cfg(windows)]
    {
        extern "system" {
            fn LockWorkStation() -> i32;
        }
        unsafe {
            LockWorkStation();
        }
    }
}
