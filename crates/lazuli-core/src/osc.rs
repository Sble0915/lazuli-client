use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LazuliOscEvent {
    Ready {
        id: String,
        app: String,
        port: u16,
    },
    Closed {
        id: String,
        code: i32,
    },
}

/// Percent-decodes minimal OSC 777 field values produced by `lazuli-app`.
pub fn osc_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Parses an OSC 777 payload emitted by `lazuli-app`, e.g.:
/// `lazuli;ready;id=123;app=gedit%20test.txt;port=3389`
/// `lazuli;closed;id=123;code=0`
pub fn parse_osc_777(payload: &str) -> Option<LazuliOscEvent> {
    let mut parts = payload.split(';');
    if parts.next()? != "lazuli" {
        return None;
    }
    let kind = parts.next()?;

    let mut id = String::new();
    let mut app = String::new();
    let mut port: u16 = 3389;
    let mut code: i32 = 0;

    for kv in parts {
        if let Some((k, v)) = kv.split_once('=') {
            match k {
                "id" => id = osc_decode(v),
                "app" => app = osc_decode(v),
                "port" => {
                    if let Ok(p) = v.parse::<u16>() {
                        port = p;
                    }
                }
                "code" => {
                    if let Ok(c) = v.parse::<i32>() {
                        code = c;
                    }
                }
                _ => {}
            }
        }
    }

    match kind {
        "ready" if !id.is_empty() => Some(LazuliOscEvent::Ready { id, app, port }),
        "closed" if !id.is_empty() => Some(LazuliOscEvent::Closed { id, code }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ready_event_with_encoded_app() {
        let raw = "lazuli;ready;id=1700000000-42-99;app=gedit%20my%20file%3B1.txt;port=3389";
        let ev = parse_osc_777(raw).expect("should parse ready");
        assert_eq!(
            ev,
            LazuliOscEvent::Ready {
                id: "1700000000-42-99".to_string(),
                app: "gedit my file;1.txt".to_string(),
                port: 3389,
            }
        );
    }

    #[test]
    fn parses_closed_event() {
        let raw = "lazuli;closed;id=abc-1;code=7";
        let ev = parse_osc_777(raw).expect("should parse closed");
        assert_eq!(
            ev,
            LazuliOscEvent::Closed {
                id: "abc-1".to_string(),
                code: 7,
            }
        );
    }

    #[test]
    fn ignores_non_lazuli_osc_payloads() {
        assert_eq!(parse_osc_777("notify;Title;Body"), None);
    }
}
