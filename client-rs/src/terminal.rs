use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

use base64::Engine;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use tokio::sync::mpsc;

use crate::channel::AgentFrame;

struct TermSession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send>,
}

#[derive(Clone, Default)]
pub struct TerminalManager {
    sessions: Arc<Mutex<HashMap<String, Arc<Mutex<TermSession>>>>>,
}

impl TerminalManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn handle_frame(&self, tx: mpsc::Sender<AgentFrame>, frame: AgentFrame) {
        let sid = frame.session_id.clone().unwrap_or_default();
        if sid.is_empty() {
            return;
        }
        match frame.frame_type.as_str() {
            "term_open" => {
                let rows = frame.rows.unwrap_or(24).clamp(1, 500) as u16;
                let cols = frame.cols.unwrap_or(80).clamp(1, 500) as u16;
                self.open_session(sid, rows, cols, tx);
            }
            "term_input" => {
                if let Some(b64) = frame.data {
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                        self.write_input(&sid, &bytes);
                    }
                }
            }
            "term_resize" => {
                let rows = frame.rows.unwrap_or(0);
                let cols = frame.cols.unwrap_or(0);
                if rows > 0 && cols > 0 {
                    self.resize(&sid, rows as u16, cols as u16);
                }
            }
            "term_close" => {
                self.close_session(&sid);
            }
            _ => {}
        }
    }

    fn open_session(
        &self,
        sid: String,
        rows: u16,
        cols: u16,
        tx: mpsc::Sender<AgentFrame>,
    ) {
        let mgr = self.clone();
        std::thread::spawn(move || {
            let pty_system = native_pty_system();
            let pair = match pty_system.openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            }) {
                Ok(p) => p,
                Err(e) => {
                    let _ = tx.blocking_send(AgentFrame {
                        frame_type: "term_exit".into(),
                        session_id: Some(sid),
                        error: Some(format!("failed to open PTY: {e}")),
                        ..Default::default()
                    });
                    return;
                }
            };

            let mut cmd = default_shell_command();
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");

            let child = match pair.slave.spawn_command(cmd) {
                Ok(c) => c,
                Err(e) => {
                    let _ = tx.blocking_send(AgentFrame {
                        frame_type: "term_exit".into(),
                        session_id: Some(sid),
                        error: Some(format!("failed to start shell: {e}")),
                        ..Default::default()
                    });
                    return;
                }
            };
            drop(pair.slave);

            let mut reader = match pair.master.try_clone_reader() {
                Ok(r) => r,
                Err(e) => {
                    let _ = tx.blocking_send(AgentFrame {
                        frame_type: "term_exit".into(),
                        session_id: Some(sid),
                        error: Some(format!("failed to clone PTY reader: {e}")),
                        ..Default::default()
                    });
                    return;
                }
            };
            let writer = match pair.master.take_writer() {
                Ok(w) => w,
                Err(e) => {
                    let _ = tx.blocking_send(AgentFrame {
                        frame_type: "term_exit".into(),
                        session_id: Some(sid),
                        error: Some(format!("failed to open PTY writer: {e}")),
                        ..Default::default()
                    });
                    return;
                }
            };

            let session = Arc::new(Mutex::new(TermSession {
                master: pair.master,
                writer,
                child,
            }));
            {
                let mut map = mgr.sessions.lock().unwrap();
                if let Some(old) = map.insert(sid.clone(), session) {
                    if let Ok(mut g) = old.lock() {
                        let _ = g.child.kill();
                    }
                }
            }

            let mut buf = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                        if tx
                            .blocking_send(AgentFrame {
                                frame_type: "term_output".into(),
                                session_id: Some(sid.clone()),
                                data: Some(b64),
                                ..Default::default()
                            })
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }

            mgr.close_session(&sid);
            let _ = tx.blocking_send(AgentFrame {
                frame_type: "term_exit".into(),
                session_id: Some(sid),
                ..Default::default()
            });
        });
    }

    fn write_input(&self, sid: &str, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        let sess = self.sessions.lock().unwrap().get(sid).cloned();
        if let Some(s) = sess {
            if let Ok(mut g) = s.lock() {
                let _ = g.writer.write_all(data);
                let _ = g.writer.flush();
            }
        }
    }

    fn resize(&self, sid: &str, rows: u16, cols: u16) {
        let sess = self.sessions.lock().unwrap().get(sid).cloned();
        if let Some(s) = sess {
            if let Ok(g) = s.lock() {
                let _ = g.master.resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
        }
    }

    pub fn close_session(&self, sid: &str) {
        let removed = self.sessions.lock().unwrap().remove(sid);
        if let Some(s) = removed {
            if let Ok(mut g) = s.lock() {
                let _ = g.child.kill();
            }
        }
    }

    pub fn close_all(&self) {
        let all: Vec<_> = {
            let mut map = self.sessions.lock().unwrap();
            map.drain().map(|(_, v)| v).collect()
        };
        for s in all {
            if let Ok(mut g) = s.lock() {
                let _ = g.child.kill();
            }
        }
    }
}

fn default_shell_command() -> CommandBuilder {
    #[cfg(windows)]
    {
        let shell = std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".into());
        let mut cmd = CommandBuilder::new(shell);
        if let Ok(home) = std::env::var("USERPROFILE") {
            cmd.cwd(home);
        }
        cmd
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.trim().is_empty() && std::path::Path::new(s).exists())
            .or_else(|| {
                ["/bin/bash", "/usr/bin/bash", "/bin/sh"]
                    .into_iter()
                    .find(|p| std::path::Path::new(p).exists())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| "/bin/sh".into());
        let mut cmd = CommandBuilder::new(shell);
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                cmd.cwd(home);
            }
        }
        cmd
    }
}
