use std::collections::{HashMap, VecDeque};
use std::io::{self, Read as StdRead, Write as StdWrite};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::UNIX_EPOCH;

use base64::Engine;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use russh_sftp::protocol::{
    Attrs, Data, File as SftpFile, FileAttributes, Handle, Name, OpenFlags, Status, StatusCode,
    Version,
};
use russh_sftp::server::{Config as SftpConfig, Handler as SftpHandler};
use serde_json::json;
use tokio::fs::{self, File, OpenOptions};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command as TokioCommand;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use crate::channel::AgentFrame;

#[derive(Debug)]
enum SshInput {
    Data(Vec<u8>),
    Resize { cols: u16, rows: u16 },
    StdinClose,
    Close,
}

#[derive(Debug)]
enum ForwardInput {
    Data(Vec<u8>),
    Close,
}

#[derive(Clone, Default)]
pub struct SshGatewayManager {
    sessions: Arc<Mutex<HashMap<String, mpsc::Sender<SshInput>>>>,
    forwards: Arc<Mutex<HashMap<String, mpsc::Sender<ForwardInput>>>>,
    listeners: Arc<Mutex<HashMap<String, tokio::task::JoinHandle<()>>>>,
}

impl SshGatewayManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn handle_frame(&self, tx: mpsc::Sender<AgentFrame>, frame: AgentFrame) {
        let sid = frame.session_id.clone().unwrap_or_default();
        if sid.is_empty() {
            return;
        }
        match frame.frame_type.as_str() {
            "ssh_open" => {
                let payload = frame.payload.unwrap_or_else(|| json!({}));
                let command = payload
                    .get("command")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let subsystem = payload
                    .get("subsystem")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let pty = payload
                    .get("pty")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let term = payload
                    .get("term")
                    .and_then(|v| v.as_str())
                    .unwrap_or("xterm-256color")
                    .to_string();
                let cols = payload
                    .get("cols")
                    .and_then(|v| v.as_u64())
                    .or_else(|| frame.cols.map(|c| c as u64))
                    .unwrap_or(80)
                    .clamp(1, 500) as u16;
                let rows = payload
                    .get("rows")
                    .and_then(|v| v.as_u64())
                    .or_else(|| frame.rows.map(|r| r as u64))
                    .unwrap_or(24)
                    .clamp(1, 500) as u16;
                let env: Vec<String> = payload
                    .get("env")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                self.open_ssh_session(sid, command, subsystem, pty, term, cols, rows, env, tx);
            }
            "ssh_data" => {
                if let Some(b64) = frame.data {
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                        self.send_ssh_input(&sid, SshInput::Data(bytes));
                    }
                }
            }
            "ssh_resize" => {
                let cols = frame.cols.unwrap_or(0).clamp(0, 500) as u16;
                let rows = frame.rows.unwrap_or(0).clamp(0, 500) as u16;
                if cols > 0 && rows > 0 {
                    self.send_ssh_input(&sid, SshInput::Resize { cols, rows });
                }
            }
            "ssh_stdin_close" => {
                self.send_ssh_input(&sid, SshInput::StdinClose);
            }
            "ssh_close" => {
                self.close_ssh_session(&sid);
            }
            "tcp_connect" => {
                let payload = frame.payload.unwrap_or_else(|| json!({}));
                let host = payload
                    .get("host")
                    .and_then(|v| v.as_str())
                    .unwrap_or("127.0.0.1")
                    .to_string();
                let port = payload
                    .get("port")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as u16;
                let mgr = self.clone();
                tokio::spawn(async move {
                    mgr.connect_tcp(sid, host, port, tx).await;
                });
            }
            "tcp_data" => {
                if let Some(b64) = frame.data {
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                        self.send_forward_input(&sid, ForwardInput::Data(bytes));
                    }
                }
            }
            "tcp_close" => {
                self.close_forward(&sid);
            }
            "tcp_listen" => {
                let payload = frame.payload.unwrap_or_else(|| json!({}));
                let host = payload
                    .get("host")
                    .and_then(|v| v.as_str())
                    .unwrap_or("127.0.0.1")
                    .to_string();
                let port = payload
                    .get("port")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as u16;
                let mgr = self.clone();
                tokio::spawn(async move {
                    mgr.listen_tcp(sid, host, port, tx).await;
                });
            }
            "tcp_listen_close" => {
                self.close_listener(&sid);
            }
            _ => {}
        }
    }

    pub fn close_all(&self) {
        let sessions: Vec<_> = self
            .sessions
            .lock()
            .unwrap()
            .drain()
            .map(|(_, tx)| tx)
            .collect();
        for tx in sessions {
            let _ = tx.try_send(SshInput::Close);
        }
        let forwards: Vec<_> = self
            .forwards
            .lock()
            .unwrap()
            .drain()
            .map(|(_, tx)| tx)
            .collect();
        for tx in forwards {
            let _ = tx.try_send(ForwardInput::Close);
        }
        let listeners: Vec<_> = self
            .listeners
            .lock()
            .unwrap()
            .drain()
            .map(|(_, h)| h)
            .collect();
        for handle in listeners {
            handle.abort();
        }
    }

    fn send_ssh_input(&self, sid: &str, input: SshInput) {
        let tx = self.sessions.lock().unwrap().get(sid).cloned();
        if let Some(tx) = tx {
            let _ = tx.try_send(input);
        }
    }

    fn close_ssh_session(&self, sid: &str) {
        let tx = self.sessions.lock().unwrap().remove(sid);
        if let Some(tx) = tx {
            let _ = tx.try_send(SshInput::Close);
        }
    }

    fn send_forward_input(&self, fid: &str, input: ForwardInput) {
        let tx = self.forwards.lock().unwrap().get(fid).cloned();
        if let Some(tx) = tx {
            let _ = tx.try_send(input);
        }
    }

    fn close_forward(&self, fid: &str) {
        let tx = self.forwards.lock().unwrap().remove(fid);
        if let Some(tx) = tx {
            let _ = tx.try_send(ForwardInput::Close);
        }
    }

    fn close_listener(&self, lid: &str) {
        if let Some(handle) = self.listeners.lock().unwrap().remove(lid) {
            handle.abort();
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn open_ssh_session(
        &self,
        sid: String,
        command: String,
        subsystem: String,
        pty: bool,
        term: String,
        cols: u16,
        rows: u16,
        env: Vec<String>,
        tx: mpsc::Sender<AgentFrame>,
    ) {
        let (in_tx, in_rx) = mpsc::channel::<SshInput>(1024);
        self.sessions.lock().unwrap().insert(sid.clone(), in_tx);
        let mgr = self.clone();

        if subsystem.eq_ignore_ascii_case("sftp") {
            tokio::spawn(async move {
                let code = match run_sftp_session(sid.clone(), in_rx, tx.clone()).await {
                    Ok(()) => 0,
                    Err(_) => 1,
                };
                mgr.sessions.lock().unwrap().remove(&sid);
                send_ssh_exit_and_close(&tx, &sid, code).await;
            });
            return;
        }

        if pty && command.trim().is_empty() {
            std::thread::spawn(move || {
                run_pty_session(mgr, sid, term, cols, rows, env, in_rx, tx);
            });
            return;
        }

        tokio::spawn(async move {
            let code = run_exec_session(sid.clone(), command, env, in_rx, tx.clone()).await;
            mgr.sessions.lock().unwrap().remove(&sid);
            send_ssh_exit_and_close(&tx, &sid, code).await;
        });
    }

    async fn connect_tcp(&self, fid: String, host: String, port: u16, tx: mpsc::Sender<AgentFrame>) {
        let addr = format!("{host}:{port}");
        match TcpStream::connect(&addr).await {
            Ok(stream) => {
                let (in_tx, in_rx) = mpsc::channel::<ForwardInput>(1024);
                self.forwards.lock().unwrap().insert(fid.clone(), in_tx);
                let _ = tx
                    .send(AgentFrame {
                        frame_type: "tcp_open".into(),
                        session_id: Some(fid.clone()),
                        ..Default::default()
                    })
                    .await;
                self.spawn_tcp_bridge(fid, stream, in_rx, tx);
            }
            Err(err) => {
                let _ = tx
                    .send(AgentFrame {
                        frame_type: "tcp_fail".into(),
                        session_id: Some(fid),
                        error: Some(err.to_string()),
                        ..Default::default()
                    })
                    .await;
            }
        }
    }

    async fn listen_tcp(&self, lid: String, host: String, port: u16, tx: mpsc::Sender<AgentFrame>) {
        let bind_host = if host.trim().is_empty() {
            "127.0.0.1"
        } else {
            host.trim()
        };
        let bind = format!("{bind_host}:{port}");
        match TcpListener::bind(&bind).await {
            Ok(listener) => {
                let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
                let _ = tx
                    .send(AgentFrame {
                        frame_type: "tcp_listen_ok".into(),
                        session_id: Some(lid.clone()),
                        payload: Some(json!({ "port": bound_port })),
                        ..Default::default()
                    })
                    .await;
                let mgr = self.clone();
                let lid_task = lid.clone();
                let handle = tokio::spawn(async move {
                    loop {
                        match listener.accept().await {
                            Ok((stream, peer)) => {
                                mgr.accept_reverse_conn(&lid_task, stream, peer, tx.clone())
                                    .await;
                            }
                            Err(_) => break,
                        }
                    }
                });
                if let Some(old) = self.listeners.lock().unwrap().insert(lid, handle) {
                    old.abort();
                }
            }
            Err(err) => {
                let _ = tx
                    .send(AgentFrame {
                        frame_type: "tcp_listen_ok".into(),
                        session_id: Some(lid),
                        payload: Some(json!({ "port": 0, "error": err.to_string() })),
                        error: Some(err.to_string()),
                        ..Default::default()
                    })
                    .await;
            }
        }
    }

    async fn accept_reverse_conn(
        &self,
        listen_id: &str,
        stream: TcpStream,
        peer: SocketAddr,
        tx: mpsc::Sender<AgentFrame>,
    ) {
        let fid = Uuid::new_v4().simple().to_string();
        let (in_tx, in_rx) = mpsc::channel::<ForwardInput>(1024);
        self.forwards.lock().unwrap().insert(fid.clone(), in_tx);
        let _ = tx
            .send(AgentFrame {
                frame_type: "tcp_accept".into(),
                session_id: Some(fid.clone()),
                payload: Some(json!({
                    "listenId": listen_id,
                    "sourceAddr": peer.to_string(),
                })),
                ..Default::default()
            })
            .await;
        self.spawn_tcp_bridge(fid, stream, in_rx, tx);
    }

    fn spawn_tcp_bridge(
        &self,
        fid: String,
        stream: TcpStream,
        mut in_rx: mpsc::Receiver<ForwardInput>,
        tx: mpsc::Sender<AgentFrame>,
    ) {
        let mgr = self.clone();
        tokio::spawn(async move {
            let (mut reader, mut writer) = stream.into_split();
            let (done_tx, mut done_rx) = mpsc::channel::<()>(1);
            let read_fid = fid.clone();
            let read_tx = tx.clone();
            let read_task = tokio::spawn(async move {
                let mut buf = vec![0u8; 32 * 1024];
                loop {
                    match reader.read(&mut buf).await {
                        Ok(0) => break,
                        Ok(n) => {
                            let encoded =
                                base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                            if read_tx
                                .send(AgentFrame {
                                    frame_type: "tcp_data".into(),
                                    session_id: Some(read_fid.clone()),
                                    data: Some(encoded),
                                    ..Default::default()
                                })
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                let _ = done_tx.send(()).await;
            });

            loop {
                tokio::select! {
                    item = in_rx.recv() => {
                        match item {
                            Some(ForwardInput::Data(data)) => {
                                if writer.write_all(&data).await.is_err() {
                                    break;
                                }
                            }
                            Some(ForwardInput::Close) | None => break,
                        }
                    }
                    _ = done_rx.recv() => break,
                }
            }
            read_task.abort();
            mgr.forwards.lock().unwrap().remove(&fid);
            let _ = tx
                .send(AgentFrame {
                    frame_type: "tcp_close".into(),
                    session_id: Some(fid),
                    ..Default::default()
                })
                .await;
        });
    }
}

async fn send_ssh_exit_and_close(tx: &mpsc::Sender<AgentFrame>, sid: &str, code: i32) {
    let _ = tx
        .send(AgentFrame {
            frame_type: "ssh_exit".into(),
            session_id: Some(sid.to_string()),
            payload: Some(json!({ "exitCode": code })),
            ..Default::default()
        })
        .await;
    let _ = tx
        .send(AgentFrame {
            frame_type: "ssh_close".into(),
            session_id: Some(sid.to_string()),
            ..Default::default()
        })
        .await;
}

fn default_shell_builder() -> CommandBuilder {
    #[cfg(target_os = "windows")]
    {
        if let Ok(comspec) = std::env::var("COMSPEC") {
            if !comspec.is_empty() {
                return CommandBuilder::new(comspec);
            }
        }
        CommandBuilder::new("cmd.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        for candidate in ["/bin/bash", "/usr/bin/bash", "/bin/zsh", "/bin/sh"] {
            if Path::new(candidate).exists() {
                let mut cmd = CommandBuilder::new(candidate);
                cmd.arg("-l");
                return cmd;
            }
        }
        CommandBuilder::new("/bin/sh")
    }
}

fn run_pty_session(
    mgr: SshGatewayManager,
    sid: String,
    term: String,
    cols: u16,
    rows: u16,
    env: Vec<String>,
    mut in_rx: mpsc::Receiver<SshInput>,
    tx: mpsc::Sender<AgentFrame>,
) {
    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(p) => p,
        Err(e) => {
            let msg = format!("failed to open PTY: {e}\r\n");
            let _ = tx.blocking_send(AgentFrame {
                frame_type: "ssh_stderr".into(),
                session_id: Some(sid.clone()),
                data: Some(base64::engine::general_purpose::STANDARD.encode(msg.as_bytes())),
                ..Default::default()
            });
            let _ = tx.blocking_send(AgentFrame {
                frame_type: "ssh_exit".into(),
                session_id: Some(sid.clone()),
                payload: Some(json!({ "exitCode": 1 })),
                ..Default::default()
            });
            let _ = tx.blocking_send(AgentFrame {
                frame_type: "ssh_close".into(),
                session_id: Some(sid.clone()),
                ..Default::default()
            });
            mgr.sessions.lock().unwrap().remove(&sid);
            return;
        }
    };

    let mut cmd = default_shell_builder();
    let term_val = if term.trim().is_empty() {
        "xterm-256color"
    } else {
        term.trim()
    };
    cmd.env("TERM", term_val);
    for kv in env {
        if let Some((k, v)) = kv.split_once('=') {
            if !k.is_empty() {
                cmd.env(k, v);
            }
        }
    }

    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("failed to spawn shell: {e}\r\n");
            let _ = tx.blocking_send(AgentFrame {
                frame_type: "ssh_stderr".into(),
                session_id: Some(sid.clone()),
                data: Some(base64::engine::general_purpose::STANDARD.encode(msg.as_bytes())),
                ..Default::default()
            });
            let _ = tx.blocking_send(AgentFrame {
                frame_type: "ssh_exit".into(),
                session_id: Some(sid.clone()),
                payload: Some(json!({ "exitCode": 1 })),
                ..Default::default()
            });
            let _ = tx.blocking_send(AgentFrame {
                frame_type: "ssh_close".into(),
                session_id: Some(sid.clone()),
                ..Default::default()
            });
            mgr.sessions.lock().unwrap().remove(&sid);
            return;
        }
    };
    drop(pair.slave);

    let mut reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(_) => {
            let _ = child.kill();
            mgr.sessions.lock().unwrap().remove(&sid);
            return;
        }
    };
    let mut writer: Box<dyn StdWrite + Send> = match pair.master.take_writer() {
        Ok(w) => w,
        Err(_) => {
            let _ = child.kill();
            mgr.sessions.lock().unwrap().remove(&sid);
            return;
        }
    };
    let master: Box<dyn MasterPty + Send> = pair.master;

    let tx_out = tx.clone();
    let sid_out = sid.clone();
    let read_thread = std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let encoded = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                    if tx_out
                        .blocking_send(AgentFrame {
                            frame_type: "ssh_data".into(),
                            session_id: Some(sid_out.clone()),
                            data: Some(encoded),
                            ..Default::default()
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
    });

    while let Some(ev) = in_rx.blocking_recv() {
        match ev {
            SshInput::Data(data) => {
                if writer.write_all(&data).is_err() {
                    break;
                }
                let _ = writer.flush();
            }
            SshInput::Resize { cols, rows } => {
                let _ = master.resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
            SshInput::StdinClose => {}
            SshInput::Close => {
                let _ = child.kill();
                break;
            }
        }
    }

    drop(writer);
    drop(master);
    let exit_code = child
        .wait()
        .map(|s| s.exit_code() as i32)
        .unwrap_or(0);
    let _ = read_thread.join();
    mgr.sessions.lock().unwrap().remove(&sid);

    let _ = tx.blocking_send(AgentFrame {
        frame_type: "ssh_exit".into(),
        session_id: Some(sid.clone()),
        payload: Some(json!({ "exitCode": exit_code })),
        ..Default::default()
    });
    let _ = tx.blocking_send(AgentFrame {
        frame_type: "ssh_close".into(),
        session_id: Some(sid),
        ..Default::default()
    });
}

async fn run_exec_session(
    sid: String,
    command: String,
    env: Vec<String>,
    mut in_rx: mpsc::Receiver<SshInput>,
    tx: mpsc::Sender<AgentFrame>,
) -> i32 {
    let mut cmd = {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let mut c = TokioCommand::new("cmd.exe");
            if command.trim().is_empty() {
                c.arg("/Q");
            } else {
                c.args(["/C", &command]);
            }
            c.creation_flags(CREATE_NO_WINDOW);
            c
        }
        #[cfg(not(target_os = "windows"))]
        {
            let shell = if Path::new("/bin/bash").exists() {
                "/bin/bash"
            } else {
                "/bin/sh"
            };
            let mut c = TokioCommand::new(shell);
            if !command.trim().is_empty() {
                c.args(["-c", &command]);
            }
            c
        }
    };
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    for kv in env {
        if let Some((k, v)) = kv.split_once('=') {
            if !k.is_empty() {
                cmd.env(k, v);
            }
        }
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("auroraops: failed to spawn command: {e}\n");
            let _ = tx
                .send(AgentFrame {
                    frame_type: "ssh_stderr".into(),
                    session_id: Some(sid),
                    data: Some(base64::engine::general_purpose::STANDARD.encode(msg.as_bytes())),
                    ..Default::default()
                })
                .await;
            return 127;
        }
    };

    let mut stdin_opt = child.stdin.take();
    let stdout_opt = child.stdout.take();
    let stderr_opt = child.stderr.take();

    let out_tx = tx.clone();
    let out_sid = sid.clone();
    let stdout_task = tokio::spawn(async move {
        if let Some(mut stdout) = stdout_opt {
            let mut buf = vec![0u8; 32 * 1024];
            loop {
                match stdout.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let encoded = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                        if out_tx
                            .send(AgentFrame {
                                frame_type: "ssh_data".into(),
                                session_id: Some(out_sid.clone()),
                                data: Some(encoded),
                                ..Default::default()
                            })
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }
        }
    });

    let err_tx = tx.clone();
    let err_sid = sid.clone();
    let stderr_task = tokio::spawn(async move {
        if let Some(mut stderr) = stderr_opt {
            let mut buf = vec![0u8; 16 * 1024];
            loop {
                match stderr.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let encoded = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                        if err_tx
                            .send(AgentFrame {
                                frame_type: "ssh_stderr".into(),
                                session_id: Some(err_sid.clone()),
                                data: Some(encoded),
                                ..Default::default()
                            })
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }
        }
    });

    let exit_code = loop {
        tokio::select! {
            status = child.wait() => {
                break status.ok().and_then(|s| s.code()).unwrap_or(1);
            }
            ev = in_rx.recv() => {
                match ev {
                    Some(SshInput::Data(data)) => {
                        if let Some(stdin) = stdin_opt.as_mut() {
                            if stdin.write_all(&data).await.is_err() {
                                stdin_opt = None;
                            }
                        }
                    }
                    Some(SshInput::StdinClose) => {
                        if let Some(mut stdin) = stdin_opt.take() {
                            let _ = stdin.shutdown().await;
                        }
                    }
                    Some(SshInput::Resize { .. }) => {}
                    Some(SshInput::Close) | None => {
                        let _ = child.kill().await;
                        break child.wait().await.ok().and_then(|s| s.code()).unwrap_or(1);
                    }
                }
            }
        }
    };

    let _ = stdout_task.await;
    let _ = stderr_task.await;
    exit_code
}

// --- SFTP v3 subsystem powered by russh-sftp (ported from rdev-client-rs) ---

async fn run_sftp_session(
    session_id: String,
    rx: mpsc::Receiver<SshInput>,
    tx: mpsc::Sender<AgentFrame>,
) -> io::Result<()> {
    let (done_tx, done_rx) = oneshot::channel();
    let stream = AuroraSftpStream {
        session_id,
        rx,
        tx,
        read_buf: VecDeque::new(),
        done_tx: Some(done_tx),
    };
    russh_sftp::server::run_with_config(
        stream,
        FilesystemSftp::default(),
        SftpConfig {
            max_client_packet_len: 12 * 1024 * 1024,
        },
    )
    .await;
    let _ = done_rx.await;
    Ok(())
}

struct AuroraSftpStream {
    session_id: String,
    rx: mpsc::Receiver<SshInput>,
    tx: mpsc::Sender<AgentFrame>,
    read_buf: VecDeque<u8>,
    done_tx: Option<oneshot::Sender<()>>,
}

impl AuroraSftpStream {
    fn signal_done(&mut self) {
        if let Some(done_tx) = self.done_tx.take() {
            let _ = done_tx.send(());
        }
    }

    fn fill_read_buf(&mut self, dst: &mut ReadBuf<'_>) {
        while dst.remaining() > 0 {
            let Some(byte) = self.read_buf.pop_front() else {
                break;
            };
            dst.put_slice(&[byte]);
        }
    }
}

impl Drop for AuroraSftpStream {
    fn drop(&mut self) {
        self.signal_done();
    }
}

impl AsyncRead for AuroraSftpStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        dst: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if !self.read_buf.is_empty() {
            self.fill_read_buf(dst);
            return Poll::Ready(Ok(()));
        }
        loop {
            match self.rx.poll_recv(cx) {
                Poll::Ready(Some(SshInput::Data(data))) => {
                    self.read_buf.extend(data);
                    self.fill_read_buf(dst);
                    return Poll::Ready(Ok(()));
                }
                Poll::Ready(Some(SshInput::Resize { .. })) => continue,
                Poll::Ready(Some(SshInput::StdinClose | SshInput::Close)) | Poll::Ready(None) => {
                    self.signal_done();
                    return Poll::Ready(Ok(()));
                }
                Poll::Pending => return Poll::Pending,
            }
        }
    }
}

impl AsyncWrite for AuroraSftpStream {
    fn poll_write(
        self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let encoded = base64::engine::general_purpose::STANDARD.encode(buf);
        self.tx
            .try_send(AgentFrame {
                frame_type: "ssh_data".into(),
                session_id: Some(self.session_id.clone()),
                data: Some(encoded),
                ..Default::default()
            })
            .map_err(|err| io::Error::new(io::ErrorKind::BrokenPipe, err))?;
        Poll::Ready(Ok(buf.len()))
    }

    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.signal_done();
        Poll::Ready(Ok(()))
    }
}

#[derive(Default)]
struct FilesystemSftp {
    handles: HashMap<String, OpenHandle>,
    next_handle: u64,
}

enum OpenHandle {
    File(File),
    Dir { entries: Vec<SftpFile>, sent: bool },
}

impl FilesystemSftp {
    fn next_handle(&mut self) -> String {
        self.next_handle += 1;
        format!("h{}", self.next_handle)
    }

    fn status(id: u32, status_code: StatusCode, message: impl Into<String>) -> Status {
        Status {
            id,
            status_code,
            error_message: message.into(),
            language_tag: "en-US".into(),
        }
    }
}

impl SftpHandler for FilesystemSftp {
    type Error = StatusCode;

    fn unimplemented(&self) -> Self::Error {
        StatusCode::OpUnsupported
    }

    async fn init(
        &mut self,
        _version: u32,
        _extensions: HashMap<String, String>,
    ) -> Result<Version, Self::Error> {
        Ok(Version::new())
    }

    async fn open(
        &mut self,
        id: u32,
        filename: String,
        pflags: OpenFlags,
        _attrs: FileAttributes,
    ) -> Result<Handle, Self::Error> {
        let path = sftp_path_to_local(&filename);
        let mut opts = OpenOptions::new();
        opts.read(pflags.contains(OpenFlags::READ))
            .write(pflags.intersects(OpenFlags::WRITE | OpenFlags::APPEND))
            .append(pflags.contains(OpenFlags::APPEND))
            .create(pflags.contains(OpenFlags::CREATE))
            .truncate(pflags.contains(OpenFlags::TRUNCATE))
            .create_new(pflags.contains(OpenFlags::EXCLUDE));
        let file = opts.open(path).await.map_err(status_from_io)?;
        let handle = self.next_handle();
        self.handles.insert(handle.clone(), OpenHandle::File(file));
        Ok(Handle { id, handle })
    }

    async fn close(&mut self, id: u32, handle: String) -> Result<Status, Self::Error> {
        self.handles.remove(&handle);
        Ok(Self::status(id, StatusCode::Ok, "OK"))
    }

    async fn read(
        &mut self,
        id: u32,
        handle: String,
        offset: u64,
        len: u32,
    ) -> Result<Data, Self::Error> {
        let Some(OpenHandle::File(file)) = self.handles.get_mut(&handle) else {
            return Err(StatusCode::NoSuchFile);
        };
        file.seek(io::SeekFrom::Start(offset))
            .await
            .map_err(status_from_io)?;
        let mut data = vec![0; (len as usize).min(256 * 1024)];
        let n = file.read(&mut data).await.map_err(status_from_io)?;
        if n == 0 {
            return Err(StatusCode::Eof);
        }
        data.truncate(n);
        Ok(Data { id, data })
    }

    async fn write(
        &mut self,
        id: u32,
        handle: String,
        offset: u64,
        data: Vec<u8>,
    ) -> Result<Status, Self::Error> {
        let Some(OpenHandle::File(file)) = self.handles.get_mut(&handle) else {
            return Err(StatusCode::NoSuchFile);
        };
        file.seek(io::SeekFrom::Start(offset))
            .await
            .map_err(status_from_io)?;
        file.write_all(&data).await.map_err(status_from_io)?;
        Ok(Self::status(id, StatusCode::Ok, "OK"))
    }

    async fn lstat(&mut self, id: u32, path: String) -> Result<Attrs, Self::Error> {
        let meta = fs::symlink_metadata(sftp_path_to_local(&path))
            .await
            .map_err(status_from_io)?;
        Ok(Attrs {
            id,
            attrs: attrs_from_meta(&meta),
        })
    }

    async fn stat(&mut self, id: u32, path: String) -> Result<Attrs, Self::Error> {
        let meta = fs::metadata(sftp_path_to_local(&path))
            .await
            .map_err(status_from_io)?;
        Ok(Attrs {
            id,
            attrs: attrs_from_meta(&meta),
        })
    }

    async fn fstat(&mut self, id: u32, handle: String) -> Result<Attrs, Self::Error> {
        let Some(OpenHandle::File(file)) = self.handles.get_mut(&handle) else {
            return Err(StatusCode::NoSuchFile);
        };
        let meta = file.metadata().await.map_err(status_from_io)?;
        Ok(Attrs {
            id,
            attrs: attrs_from_meta(&meta),
        })
    }

    async fn setstat(
        &mut self,
        id: u32,
        _path: String,
        _attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        Ok(Self::status(id, StatusCode::Ok, "OK"))
    }

    async fn fsetstat(
        &mut self,
        id: u32,
        _handle: String,
        _attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        Ok(Self::status(id, StatusCode::Ok, "OK"))
    }

    async fn opendir(&mut self, id: u32, path: String) -> Result<Handle, Self::Error> {
        let mut read_dir = fs::read_dir(sftp_path_to_local(&path))
            .await
            .map_err(status_from_io)?;
        let mut entries = Vec::new();
        while let Some(entry) = read_dir.next_entry().await.map_err(status_from_io)? {
            let filename = entry.file_name().to_string_lossy().to_string();
            let meta = entry.metadata().await.map_err(status_from_io)?;
            entries.push(SftpFile::new(filename, attrs_from_meta(&meta)));
        }
        let handle = self.next_handle();
        self.handles.insert(
            handle.clone(),
            OpenHandle::Dir {
                entries,
                sent: false,
            },
        );
        Ok(Handle { id, handle })
    }

    async fn readdir(&mut self, id: u32, handle: String) -> Result<Name, Self::Error> {
        let Some(OpenHandle::Dir { entries, sent }) = self.handles.get_mut(&handle) else {
            return Err(StatusCode::NoSuchFile);
        };
        if *sent {
            return Err(StatusCode::Eof);
        }
        *sent = true;
        Ok(Name {
            id,
            files: entries.clone(),
        })
    }

    async fn realpath(&mut self, id: u32, path: String) -> Result<Name, Self::Error> {
        let path = sftp_path_to_local(&path);
        let resolved = std::fs::canonicalize(&path).unwrap_or(path);
        let filename = local_path_to_sftp(&resolved);
        let attrs = std::fs::metadata(&resolved)
            .map(|meta| attrs_from_meta(&meta))
            .unwrap_or_default();
        Ok(Name {
            id,
            files: vec![SftpFile::new(filename, attrs)],
        })
    }

    async fn remove(&mut self, id: u32, filename: String) -> Result<Status, Self::Error> {
        fs::remove_file(sftp_path_to_local(&filename))
            .await
            .map_err(status_from_io)?;
        Ok(Self::status(id, StatusCode::Ok, "OK"))
    }

    async fn mkdir(
        &mut self,
        id: u32,
        path: String,
        _attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        fs::create_dir(sftp_path_to_local(&path))
            .await
            .map_err(status_from_io)?;
        Ok(Self::status(id, StatusCode::Ok, "OK"))
    }

    async fn rmdir(&mut self, id: u32, path: String) -> Result<Status, Self::Error> {
        fs::remove_dir(sftp_path_to_local(&path))
            .await
            .map_err(status_from_io)?;
        Ok(Self::status(id, StatusCode::Ok, "OK"))
    }

    async fn rename(
        &mut self,
        id: u32,
        oldpath: String,
        newpath: String,
    ) -> Result<Status, Self::Error> {
        fs::rename(sftp_path_to_local(&oldpath), sftp_path_to_local(&newpath))
            .await
            .map_err(status_from_io)?;
        Ok(Self::status(id, StatusCode::Ok, "OK"))
    }
}

fn sftp_path_to_local(path: &str) -> PathBuf {
    let path = path.replace('\\', "/");
    if cfg!(windows) {
        if let Some(drive_path) = windows_drive_path_tail(&path) {
            return PathBuf::from(drive_path);
        }
    }
    if path.is_empty() {
        PathBuf::from(".")
    } else {
        PathBuf::from(path)
    }
}

fn local_path_to_sftp(path: &Path) -> String {
    let mut path = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        path = path
            .strip_prefix("//?/")
            .or_else(|| path.strip_prefix("//./"))
            .unwrap_or(&path)
            .to_string();
        if windows_drive_path_tail(&path).is_some() && !path.starts_with('/') {
            path.insert(0, '/');
        }
    }
    path
}

fn windows_drive_path_tail(path: &str) -> Option<&str> {
    let bytes = path.as_bytes();
    let mut found = None;
    for i in 0..bytes.len().saturating_sub(1) {
        if bytes[i].is_ascii_alphabetic()
            && bytes[i + 1] == b':'
            && (i + 2 == bytes.len() || bytes[i + 2] == b'/' || bytes[i + 2] == b'\\')
            && (i == 0 || bytes[i - 1] == b'/' || bytes[i - 1] == b'\\')
        {
            found = Some(&path[i..]);
        }
    }
    found
}

fn status_from_io(err: io::Error) -> StatusCode {
    match err.kind() {
        io::ErrorKind::NotFound => StatusCode::NoSuchFile,
        io::ErrorKind::PermissionDenied => StatusCode::PermissionDenied,
        _ => StatusCode::Failure,
    }
}

fn attrs_from_meta(meta: &std::fs::Metadata) -> FileAttributes {
    FileAttributes {
        size: Some(meta.len()),
        uid: Some(0),
        user: None,
        gid: Some(0),
        group: None,
        permissions: Some(mode_from_meta(meta)),
        atime: meta.accessed().ok().map(unix_secs_u32),
        mtime: meta.modified().ok().map(unix_secs_u32),
    }
}

#[cfg(unix)]
fn mode_from_meta(meta: &std::fs::Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    let kind = if meta.is_dir() { 0o040000 } else { 0o100000 };
    kind | (meta.permissions().mode() & 0o7777)
}

#[cfg(not(unix))]
fn mode_from_meta(meta: &std::fs::Metadata) -> u32 {
    if meta.is_dir() {
        0o040000 | 0o755
    } else if meta.permissions().readonly() {
        0o100000 | 0o444
    } else {
        0o100000 | 0o644
    }
}

fn unix_secs_u32(time: std::time::SystemTime) -> u32 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().min(u32::MAX as u64) as u32)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_drive_path_tail_prefers_embedded_absolute_path() {
        assert_eq!(
            windows_drive_path_tail("//?/C:/Users/Administrator/C:/Windows/Temp"),
            Some("C:/Windows/Temp")
        );
    }

    #[tokio::test]
    async fn exec_session_streams_stdout_and_exit_code() {
        let mgr = SshGatewayManager::new();
        let (tx, mut rx) = mpsc::channel::<AgentFrame>(32);
        mgr.handle_frame(
            tx,
            AgentFrame {
                frame_type: "ssh_open".into(),
                session_id: Some("sess-1".into()),
                payload: Some(json!({
                    "command": "echo aurora-ssh-ok",
                    "pty": false,
                })),
                ..Default::default()
            },
        );
        let mut out = String::new();
        let mut exit_code = -1;
        while let Some(f) = rx.recv().await {
            match f.frame_type.as_str() {
                "ssh_data" => {
                    if let Some(d) = f.data {
                        let raw = base64::engine::general_purpose::STANDARD.decode(&d).unwrap();
                        out.push_str(&String::from_utf8_lossy(&raw));
                    }
                }
                "ssh_exit" => {
                    exit_code = f
                        .payload
                        .and_then(|p| p.get("exitCode").and_then(|v| v.as_i64()))
                        .unwrap_or(-1) as i32;
                }
                "ssh_close" => break,
                _ => {}
            }
        }
        assert_eq!(exit_code, 0);
        assert!(out.contains("aurora-ssh-ok"), "unexpected stdout: {out:?}");
    }
}
