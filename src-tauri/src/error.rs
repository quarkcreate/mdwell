use serde::ser::{Serialize, SerializeMap, Serializer};
use serde_json::{json, Value};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid path")]
    BadPath(String),
    #[error("unencodable")]
    Unencodable(String),
    #[error("empty overwrite")]
    EmptyOverwrite,
    #[error("conflict")]
    Conflict,
    #[error("too large")]
    TooLarge(u64),
    #[error("error: {0}")]
    Other(String),
    #[error("error {0}: {1}")]
    OtherDetail(String, String),
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // 返回稳定 code + 参数，由前端按当前语言渲染；不要在 Rust 里拼用户可见句子。
        let (kind, code, params): (&str, &str, Value) = match self {
            AppError::Io(e) => ("io", "io", json!({ "detail": e.to_string() })),
            AppError::BadPath(p) => ("badPath", "badPath", json!({ "path": p })),
            AppError::Unencodable(enc) => (
                "unencodable",
                "unencodable",
                json!({ "encoding": enc }),
            ),
            AppError::EmptyOverwrite => ("emptyOverwrite", "emptyOverwrite", json!({})),
            AppError::Conflict => ("conflict", "conflict", json!({})),
            AppError::TooLarge(n) => ("tooLarge", "tooLarge", json!({ "size": n })),
            AppError::Other(c) => ("other", c.as_str(), json!({})),
            AppError::OtherDetail(c, d) => ("other", c.as_str(), json!({ "detail": d })),
        };
        let mut map = serializer.serialize_map(Some(3))?;
        map.serialize_entry("kind", kind)?;
        map.serialize_entry("code", code)?;
        map.serialize_entry("params", &params)?;
        map.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_stable_code_and_params() {
        let v = serde_json::to_value(AppError::Unencodable("GB18030".into())).unwrap();
        assert_eq!(v["kind"], "unencodable");
        assert_eq!(v["code"], "unencodable");
        assert_eq!(v["params"]["encoding"], "GB18030");
        assert!(v.get("message").is_none(), "不应再返回拼接好的文案");

        let v = serde_json::to_value(AppError::OtherDetail(
            "base64Decode".into(),
            "bad input".into(),
        ))
        .unwrap();
        assert_eq!(v["kind"], "other");
        assert_eq!(v["code"], "base64Decode");
        assert_eq!(v["params"]["detail"], "bad input");

        let v = serde_json::to_value(AppError::Conflict).unwrap();
        assert_eq!(v["code"], "conflict");
        assert!(v["params"].as_object().unwrap().is_empty());
    }
}
