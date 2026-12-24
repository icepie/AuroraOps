//! Airhand remote desktop protocol & engine for AuroraOps `client-rs`.
//!
//! Wire-compatible with `sqlpxc/airhand`'s 24-byte LE media packet format,
//! 9-byte QUIC session stream headers (`session_id u64 LE | lane u8`),
//! 9-byte QUIC datagram headers (`session_id u64 LE | kind u8`),
//! Ack-based congestion control, and OpenH264 low-latency screen encoding.

pub mod audio;
pub mod encoder;
pub mod flow;
pub mod proto;
pub mod service;
pub mod tunnel;

use std::net::SocketAddr;

/// Derive the loopback Airhand local service port from the Weylus helper address
/// (e.g. `127.0.0.1:1701` -> `127.0.0.1:1901`), staying clear of Weylus (`1701..=1720`)
/// and JPEG helper capture (`1801`).
pub fn helper_airhand_addr(weylus_addr: SocketAddr) -> SocketAddr {
    let port = if weylus_addr.port() <= u16::MAX - 200 {
        weylus_addr.port() + 200
    } else {
        weylus_addr.port().saturating_sub(200).max(1024)
    };
    SocketAddr::new(weylus_addr.ip(), port)
}
