use crate::error::AppError;
use encoding_rs::Encoding;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
    Cr,
}

impl Eol {
    pub fn as_str(&self) -> &'static str {
        match self {
            Eol::Lf => "\n",
            Eol::Crlf => "\r\n",
            Eol::Cr => "\r",
        }
    }
}

/// 返回给前端的稳定 warning code + 参数，由前端按当前语言渲染。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub code: String,
    pub params: serde_json::Value,
}

impl Warning {
    fn new(code: &str, params: serde_json::Value) -> Self {
        Self {
            code: code.to_string(),
            params,
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Decoded {
    pub text: String,
    pub encoding: String,
    pub bom: bool,
    pub eol: Eol,
    pub warnings: Vec<Warning>,
    /// 解码过程中出现无法还原的字节（内容含替换字符），保存前必须让用户确认
    pub lossy: bool,
}

pub fn detect_eol(s: &str) -> Eol {
    let (mut crlf, mut lf, mut cr) = (0usize, 0usize, 0usize);
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\r' => {
                if i + 1 < b.len() && b[i + 1] == b'\n' {
                    crlf += 1;
                    i += 1;
                } else {
                    cr += 1;
                }
            }
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    if crlf >= lf && crlf >= cr && crlf > 0 {
        Eol::Crlf
    } else if lf >= cr && lf > 0 {
        Eol::Lf
    } else if cr > 0 {
        Eol::Cr
    } else {
        Eol::Lf
    }
}

/// 统一内部换行为 \n。
pub fn normalize_eol(s: &str) -> String {
    s.replace("\r\n", "\n").replace('\r', "\n")
}

pub fn decode(bytes: &[u8], forced: Option<&str>) -> Result<Decoded, AppError> {
    let mut warnings = Vec::new();

    // BOM 优先
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let rest = &bytes[3..];
        let (s, had_errors) = match std::str::from_utf8(rest) {
            Ok(s) => (s.to_string(), false),
            Err(_) => {
                warnings.push(Warning::new("utf8BomInvalid", serde_json::json!({})));
                (String::from_utf8_lossy(rest).to_string(), true)
            }
        };
        return Ok(finish(s, "UTF-8", true, &mut warnings, had_errors));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        // 已手工去掉 BOM：不再让 encoding_rs 探测/剥离正文开头的 U+FEFF
        let (cow, had_errors) = encoding_rs::UTF_16LE.decode_without_bom_handling(&bytes[2..]);
        if had_errors {
            warnings.push(Warning::new(
                "utf16DecodeErrors",
                serde_json::json!({ "encoding": "UTF-16LE" }),
            ));
        }
        return Ok(finish(cow.to_string(), "UTF-16LE", true, &mut warnings, had_errors));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, had_errors) = encoding_rs::UTF_16BE.decode_without_bom_handling(&bytes[2..]);
        if had_errors {
            warnings.push(Warning::new(
                "utf16DecodeErrors",
                serde_json::json!({ "encoding": "UTF-16BE" }),
            ));
        }
        return Ok(finish(cow.to_string(), "UTF-16BE", true, &mut warnings, had_errors));
    }

    if let Some(label) = forced {
        let enc = Encoding::for_label(label.as_bytes()).ok_or_else(|| {
            AppError::OtherDetail("unknownEncoding".into(), label.to_string())
        })?;
        let (cow, used, had_errors) = enc.decode(bytes);
        if had_errors {
            warnings.push(Warning::new(
                "forcedDecodeErrors",
                serde_json::json!({ "encoding": label }),
            ));
        }
        let name = canonical_name(used.name());
        return Ok(finish(cow.to_string(), &name, false, &mut warnings, had_errors));
    }

    // 无 BOM：先试 UTF-8
    if let Ok(s) = std::str::from_utf8(bytes) {
        return Ok(finish(s.to_string(), "UTF-8", false, &mut warnings, false));
    }

    // chardetng 猜测（禁 ISO-2022-JP，允许 UTF-8 结果）
    let mut det = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    det.feed(bytes, true);
    let enc = det.guess(None, chardetng::Utf8Detection::Allow);
    let (cow, used, had_errors) = enc.decode(bytes);
    if had_errors {
        warnings.push(Warning::new("autoDecodeErrors", serde_json::json!({})));
    }
    let name = canonical_name(used.name());
    if name != "UTF-8" {
        warnings.push(Warning::new(
            "nonUtf8Opened",
            serde_json::json!({ "encoding": name }),
        ));
    }
    Ok(finish(cow.to_string(), &name, false, &mut warnings, had_errors))
}

fn canonical_name(name: &str) -> String {
    match name {
        "GBK" | "gbk" | "GB2312" | "gb2312" => "GB18030".to_string(),
        other => other.to_string(),
    }
}

fn finish(
    text: String,
    encoding: &str,
    bom: bool,
    warnings: &mut Vec<Warning>,
    lossy: bool,
) -> Decoded {
    if lossy
        && !warnings
            .iter()
            .any(|w| w.code == "utf8BomInvalid" || w.code.ends_with("DecodeErrors"))
    {
        warnings.push(Warning::new("lossyContent", serde_json::json!({})));
    }
    let eol = detect_eol(&text);
    // 混合换行提示
    let norm = normalize_eol(&text);
    if text != norm && !(eol == Eol::Lf && !text.contains('\r')) {
        // 只有存在多种换行才算混合
        let has_crlf = text.contains("\r\n");
        let has_lf_only = text.replace("\r\n", "").contains('\n');
        let has_cr_only = text.replace("\r\n", "").contains('\r');
        let kinds = has_crlf as u8 + has_lf_only as u8 + has_cr_only as u8;
        if kinds > 1 {
            warnings.push(Warning::new("mixedEol", serde_json::json!({})));
        }
    }
    Decoded {
        text: norm,
        encoding: encoding.to_string(),
        bom,
        eol,
        warnings: warnings.clone(),
        lossy,
    }
}

/// 将内部文本（\n）按目标编码/EOL/BOM 编码为字节。
pub fn encode(text: &str, encoding: &str, bom: bool, eol: Eol) -> Result<Vec<u8>, AppError> {
    // 先按 EOL 还原
    let with_eol = match eol {
        Eol::Lf => text.to_string(),
        Eol::Crlf => text.replace('\n', "\r\n"),
        Eol::Cr => text.replace('\n', "\r"),
    };

    let (bytes, had_errors) = match encoding {
        "UTF-8" | "utf-8" | "utf8" => (with_eol.as_bytes().to_vec(), false),
        "UTF-16LE" | "utf-16le" => {
            let mut out = Vec::with_capacity(with_eol.len() * 2);
            for u in with_eol.encode_utf16() {
                out.extend_from_slice(&u.to_le_bytes());
            }
            (out, false)
        }
        "UTF-16BE" | "utf-16be" => {
            let mut out = Vec::with_capacity(with_eol.len() * 2);
            for u in with_eol.encode_utf16() {
                out.extend_from_slice(&u.to_be_bytes());
            }
            (out, false)
        }
        name => {
            let enc = Encoding::for_label(name.as_bytes())
                .ok_or_else(|| AppError::OtherDetail("unknownEncoding".into(), name.to_string()))?;
            let (cow, _, had_errors) = enc.encode(&with_eol);
            (cow.into_owned(), had_errors)
        }
    };

    if had_errors {
        return Err(AppError::Unencodable(encoding.to_string()));
    }

    if bom {
        let mut out = Vec::with_capacity(bytes.len() + 3);
        match encoding {
            "UTF-8" | "utf-8" | "utf8" => out.extend_from_slice(&[0xEF, 0xBB, 0xBF]),
            "UTF-16LE" | "utf-16le" => out.extend_from_slice(&[0xFF, 0xFE]),
            "UTF-16BE" | "utf-16be" => out.extend_from_slice(&[0xFE, 0xFF]),
            _ => {}
        }
        out.extend_from_slice(&bytes);
        return Ok(out);
    }

    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eol_detection() {
        assert_eq!(detect_eol("a\r\nb\r\n"), Eol::Crlf);
        assert_eq!(detect_eol("a\nb\n"), Eol::Lf);
        assert_eq!(detect_eol("a\rb\r"), Eol::Cr);
        assert_eq!(detect_eol("plain"), Eol::Lf);
    }

    #[test]
    fn roundtrip_utf8_bom_crlf() {
        let src = "标题\r\n\r\n中文内容\r\n";
        let decoded = decode(src.as_bytes(), None).unwrap();
        assert_eq!(decoded.encoding, "UTF-8");
        assert_eq!(decoded.eol, Eol::Crlf);
        assert_eq!(decoded.text, "标题\n\n中文内容\n");
        let bytes = encode(&decoded.text, "UTF-8", false, decoded.eol).unwrap();
        assert_eq!(bytes, src.as_bytes());
    }

    #[test]
    fn gb18030_roundtrip() {
        let text = "中文测试";
        let enc = Encoding::for_label(b"GB18030").unwrap();
        let (bytes, _, _) = enc.encode(text);
        let decoded = decode(&bytes, None).unwrap();
        assert_eq!(decoded.text, text);
    }

    #[test]
    fn gb18030_can_encode_emoji() {
        // encoding_rs 的 GB18030 使用四字节区，emoji 可编码（与早期假设相反）
        let text = "😀中文";
        let bytes = encode(text, "GB18030", false, Eol::Lf).unwrap();
        let decoded = decode(&bytes, Some("GB18030")).unwrap();
        assert_eq!(decoded.text, text);
    }

    #[test]
    fn unencodable_error() {
        // windows-1252 无法表示中文，encode 必须返回 Unencodable
        let err = encode("中文", "windows-1252", false, Eol::Lf).unwrap_err();
        assert!(matches!(err, AppError::Unencodable(_)));
    }

    #[test]
    fn utf8_bom_crlf_bytes_roundtrip() {
        let mut src = vec![0xEF, 0xBB, 0xBF];
        src.extend_from_slice("标题\r\n第二行\r\n".as_bytes());
        let decoded = decode(&src, None).unwrap();
        assert!(decoded.bom);
        assert_eq!(decoded.encoding, "UTF-8");
        assert_eq!(decoded.eol, Eol::Crlf);
        assert_eq!(decoded.text, "标题\n第二行\n");
        let out = encode(&decoded.text, "UTF-8", true, decoded.eol).unwrap();
        assert_eq!(out, src);
    }

    #[test]
    fn utf16le_bom_bytes_roundtrip() {
        let text = "中文\r\n第二行\r\n";
        let mut src = vec![0xFF, 0xFE];
        for u in text.encode_utf16() {
            src.extend_from_slice(&u.to_le_bytes());
        }
        let decoded = decode(&src, None).unwrap();
        assert!(decoded.bom);
        assert_eq!(decoded.encoding, "UTF-16LE");
        assert_eq!(decoded.eol, Eol::Crlf);
        assert_eq!(decoded.text, "中文\n第二行\n");
        let out = encode(&decoded.text, "UTF-16LE", true, decoded.eol).unwrap();
        assert_eq!(out, src);
    }

    #[test]
    fn gb18030_bytes_roundtrip() {
        let src = encode("中文\n第二行\n", "GB18030", false, Eol::Crlf).unwrap();
        let decoded = decode(&src, Some("GB18030")).unwrap();
        assert_eq!(decoded.eol, Eol::Crlf);
        assert_eq!(decoded.text, "中文\n第二行\n");
        let out = encode(&decoded.text, "GB18030", false, decoded.eol).unwrap();
        assert_eq!(out, src);
    }

    #[test]
    fn utf8_bom_is_preserved_and_not_lossy() {
        let text = "中文\n第二行\n";
        let mut src = vec![0xEF, 0xBB, 0xBF];
        src.extend_from_slice(text.as_bytes());
        let decoded = decode(&src, None).unwrap();
        assert!(decoded.bom);
        assert_eq!(decoded.encoding, "UTF-8");
        assert!(!decoded.lossy);
        assert!(decoded.warnings.is_empty());
        let out = encode(&decoded.text, "UTF-8", true, decoded.eol).unwrap();
        assert_eq!(out, src, "保存时应保留 UTF-8 BOM");
    }

    #[test]
    fn utf16le_double_bom_keeps_content_feff() {
        // BOM + 正文首字符 U+FEFF + 'A'
        let src = vec![0xFF, 0xFE, 0xFF, 0xFE, 0x41, 0x00];
        let decoded = decode(&src, None).unwrap();
        assert!(decoded.bom);
        assert_eq!(decoded.text, "\u{FEFF}A");
        let out = encode(&decoded.text, "UTF-16LE", true, decoded.eol).unwrap();
        assert_eq!(out, src, "双 BOM 往返必须逐字节一致");
    }

    #[test]
    fn utf16be_double_bom_keeps_content_feff() {
        let src = vec![0xFE, 0xFF, 0xFE, 0xFF, 0x00, 0x41];
        let decoded = decode(&src, None).unwrap();
        assert!(decoded.bom);
        assert_eq!(decoded.text, "\u{FEFF}A");
        let out = encode(&decoded.text, "UTF-16BE", true, decoded.eol).unwrap();
        assert_eq!(out, src);
    }

    #[test]
    fn utf8_bom_and_leading_feff_roundtrip() {
        // BOM + 正文首字符 U+FEFF（EF BB BF）+ 'A'
        let src = vec![0xEF, 0xBB, 0xBF, 0xEF, 0xBB, 0xBF, 0x41];
        let decoded = decode(&src, None).unwrap();
        assert!(decoded.bom);
        assert_eq!(decoded.text, "\u{FEFF}A");
        let out = encode(&decoded.text, "UTF-8", true, decoded.eol).unwrap();
        assert_eq!(out, src);
    }

    #[test]
    fn invalid_utf8_bom_is_marked_lossy_with_warning() {
        let src = vec![0xEF, 0xBB, 0xBF, b'f', b'o', 0xFF, 0xFE];
        let decoded = decode(&src, None).unwrap();
        assert!(decoded.lossy, "非法 UTF-8 字节必须标记为有损");
        assert!(decoded.text.contains('\u{FFFD}'));
        assert!(decoded.warnings.iter().any(|w| w.code == "utf8BomInvalid"));
    }

    #[test]
    fn auto_detected_non_utf8_warns_user() {
        // 足够长的中文，确保 chardetng 不会误判为单字节编码
        let text = "这是一段用于编码检测的中文内容，包含若干标点符号与常用汉字。\n第二行内容。\n";
        let src = encode(text, "GB18030", false, Eol::Lf).unwrap();
        let decoded = decode(&src, None).unwrap();
        assert_ne!(decoded.encoding, "UTF-8");
        assert!(
            decoded
                .warnings
                .iter()
                .any(|w| w.code == "nonUtf8Opened"),
            "非 UTF-8 文件打开时必须给出明确提示，warnings={:?}",
            decoded.warnings
        );
    }

    #[test]
    fn warning_serializes_as_code_and_params() {
        let w = Warning::new("nonUtf8Opened", serde_json::json!({ "encoding": "GB18030" }));
        let v = serde_json::to_value(&w).unwrap();
        assert_eq!(v["code"], "nonUtf8Opened");
        assert_eq!(v["params"]["encoding"], "GB18030");
    }
}
