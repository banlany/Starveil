//! 同步包与同步接口的 gzip 压缩：WebDAV 文件、局域网 HTTP 收发共用。
use std::io::{Read, Write};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;

/// 按魔数判断是否为 gzip 数据（旧版 v2 明文 JSON 没有这两个字节）。
pub(crate) fn is_gzip(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b
}

pub(crate) fn gzip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(bytes)
        .map_err(|error| format!("压缩失败：{error}"))?;
    encoder.finish().map_err(|error| format!("压缩失败：{error}"))
}

pub(crate) fn gunzip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = GzDecoder::new(bytes);
    let mut out = Vec::new();
    decoder
        .read_to_end(&mut out)
        .map_err(|error| format!("解压失败：{error}"))?;
    Ok(out)
}

/// 旧版明文 JSON 原样读出，gzip 数据先解压，统一按 UTF-8 文本返回。
pub(crate) fn decode_text(bytes: &[u8]) -> Result<String, String> {
    let raw = if is_gzip(bytes) {
        gunzip(bytes)?
    } else {
        bytes.to_vec()
    };
    String::from_utf8(raw).map_err(|_| "内容不是 UTF-8 文本".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gzip_roundtrip_and_plain_passthrough() {
        let text = r#"{"v":3,"f":[["bilibili","1"]]}"#;
        let compressed = gzip(text.as_bytes()).expect("压缩");
        assert!(is_gzip(&compressed));
        assert_ne!(compressed.len(), text.len());
        assert_eq!(decode_text(&compressed).expect("解压"), text);
        assert_eq!(decode_text(text.as_bytes()).expect("明文"), text);
    }
}
