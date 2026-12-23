//! Per-user GUI single-instance lock & activation signaler.

use std::path::{Path, PathBuf};

#[cfg(unix)]
pub struct SingleInstanceGuard {
    sock_path: PathBuf,
    _listener: std::os::unix::net::UnixListener,
}

#[cfg(not(unix))]
pub struct SingleInstanceGuard;

pub fn default_instance_socket_path() -> PathBuf {
    #[cfg(unix)]
    {
        if let Ok(dir) = std::env::var("XDG_RUNTIME_DIR") {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("auroraops-gui-rs.sock");
            }
        }
        let uid = unsafe { libc::geteuid() };
        std::env::temp_dir().join(format!("auroraops-gui-rs-{uid}.sock"))
    }
    #[cfg(not(unix))]
    {
        std::env::temp_dir().join("auroraops-gui-rs.lock")
    }
}

/// Attempts to acquire the per-user GUI single-instance lock.
/// Returns `Ok(None)` if an existing instance is already running (after signaling it to activate).
#[cfg(unix)]
pub fn acquire_single_instance<F>(
    sock_path: &Path,
    on_activate: F,
) -> std::io::Result<Option<SingleInstanceGuard>>
where
    F: Fn() + Send + 'static,
{
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::time::Duration;

    if let Ok(mut stream) = UnixStream::connect(sock_path) {
        let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
        let _ = stream.write_all(b"ACTIVATE\n");
        return Ok(None);
    }

    let _ = std::fs::remove_file(sock_path);
    let listener = UnixListener::bind(sock_path)?;
    let _ = std::fs::set_permissions(sock_path, std::fs::Permissions::from_mode(0o600));
    let accept_clone = listener.try_clone()?;

    std::thread::Builder::new()
        .name("auroraops-gui-activate".into())
        .spawn(move || {
            for conn in accept_clone.incoming() {
                let Ok(stream) = conn else { break };
                let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                let mut line = String::new();
                if BufReader::new(stream).read_line(&mut line).is_ok()
                    && line.trim() == "ACTIVATE"
                {
                    on_activate();
                }
            }
        })?;

    Ok(Some(SingleInstanceGuard {
        sock_path: sock_path.to_path_buf(),
        _listener: listener,
    }))
}

#[cfg(unix)]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.sock_path);
    }
}

#[cfg(not(unix))]
pub fn acquire_single_instance<F>(
    _sock_path: &Path,
    _on_activate: F,
) -> std::io::Result<Option<SingleInstanceGuard>>
where
    F: Fn() + Send + 'static,
{
    Ok(Some(SingleInstanceGuard))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    #[test]
    fn secondary_instance_signals_primary_and_exits() {
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("gui.sock");
        let activated = Arc::new(AtomicBool::new(false));
        let flag = activated.clone();

        let primary = acquire_single_instance(&sock, move || {
            flag.store(true, Ordering::SeqCst);
        })
        .unwrap();
        assert!(primary.is_some());

        let secondary = acquire_single_instance(&sock, || {}).unwrap();
        assert!(secondary.is_none());

        let deadline = Instant::now() + Duration::from_secs(1);
        while !activated.load(Ordering::SeqCst) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(activated.load(Ordering::SeqCst));
    }
}
