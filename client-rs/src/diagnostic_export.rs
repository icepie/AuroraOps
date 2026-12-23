//! One-click sanitized diagnostic bundle exporter for offline troubleshooting.

use std::collections::BTreeMap;

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticBundle {
    pub generated_at: String,
    pub version: String,
    pub os: &'static str,
    pub arch: &'static str,
    pub metadata: BTreeMap<String, String>,
    pub log_lines: Vec<String>,
}

/// Redacts bearer tokens, passwords, secrets, and JWTs from a single text line.
pub fn sanitize_diagnostic_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for token in input.split_inclusive(|c: char| c.is_whitespace() || c == ',' || c == ';') {
        let trimmed = token.trim_matches(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | '{' | '}'));
        if trimmed.starts_with("eyJ") && trimmed.matches('.').count() == 2 && trimmed.len() > 20 {
            out.push_str(&token.replace(trimmed, "[REDACTED_JWT]"));
            continue;
        }
        let lower = token.to_ascii_lowercase();
        if let Some(eq_idx) = token.find(['=', ':']) {
            let key_part = &lower[..eq_idx];
            if key_part.contains("password")
                || key_part.contains("token")
                || key_part.contains("secret")
                || key_part.contains("authorization")
                || key_part.contains("api_key")
            {
                let suffix_ws: String = token
                    .chars()
                    .rev()
                    .take_while(|c| c.is_whitespace() || *c == ',' || *c == ';' || *c == '}')
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect();
                out.push_str(&token[..=eq_idx]);
                out.push_str("[REDACTED]");
                out.push_str(&suffix_ws);
                continue;
            }
        }
        out.push_str(token);
    }
    // Also redact "Bearer <token>" patterns.
    let mut final_out = Vec::new();
    let mut prev_bearer = false;
    for part in out.split(' ') {
        if prev_bearer && !part.is_empty() {
            final_out.push("[REDACTED]");
            prev_bearer = false;
        } else {
            prev_bearer = part.eq_ignore_ascii_case("bearer");
            final_out.push(part);
        }
    }
    final_out.join(" ")
}

pub fn build_sanitized_diagnostic_bundle(
    version: &str,
    metadata: BTreeMap<String, String>,
    log_lines: &[String],
) -> anyhow::Result<String> {
    let mut clean_meta = BTreeMap::new();
    for (k, v) in metadata {
        let lk = k.to_ascii_lowercase();
        if lk.contains("token") || lk.contains("password") || lk.contains("secret") {
            clean_meta.insert(k, "[REDACTED]".to_string());
        } else {
            clean_meta.insert(k, sanitize_diagnostic_text(&v));
        }
    }
    let clean_logs = log_lines
        .iter()
        .map(|line| sanitize_diagnostic_text(line))
        .collect();
    let bundle = DiagnosticBundle {
        generated_at: chrono::Utc::now().to_rfc3339(),
        version: version.to_string(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        metadata: clean_meta,
        log_lines: clean_logs,
    };
    Ok(serde_json::to_string_pretty(&bundle)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_secrets_and_jwts_while_keeping_safe_fields() {
        let mut meta = BTreeMap::new();
        meta.insert("serverUrl".into(), "https://ops.lan:8000".into());
        meta.insert("devicePassword".into(), "top-secret-pw".into());

        let logs = vec![
            "Authorization: Bearer tok_live_999".into(),
            "jwt eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOjF9.sig_secret_value".into(),
            "password=raw_pass_value status=ok".into(),
        ];
        let json = build_sanitized_diagnostic_bundle("0.2.4", meta, &logs).unwrap();
        assert!(!json.contains("top-secret-pw"));
        assert!(!json.contains("tok_live_999"));
        assert!(!json.contains("sig_secret_value"));
        assert!(!json.contains("raw_pass_value"));
        assert!(json.contains("https://ops.lan:8000"));
    }
}
