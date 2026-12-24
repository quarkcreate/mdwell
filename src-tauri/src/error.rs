use serde::ser::{Serialize, Serializer, SerializeMap};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),
    #[error("路径不可用: {0}")]
    BadPath(String),
    #[error("编码无法表示新增字符: {0}")]
    Unencodable(String),
    #[error("拒绝用空内容覆盖非空文件")]
    EmptyOverwrite,
    #[error("文件已被外部修改")]
    Conflict,
    #[error("文件过大: {0} 字节")]
    TooLarge(u64),
    #[error("其他错误: {0}")]
    Other(String),
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let (kind, message) = match self {
            AppError::Io(e) => ("io", e.to_string()),
            AppError::BadPath(p) => ("badPath", p.clone()),
            AppError::Unencodable(e) => ("unencodable", e.clone()),
            AppError::EmptyOverwrite => ("emptyOverwrite", self.to_string()),
            AppError::Conflict => ("conflict", self.to_string()),
            AppError::TooLarge(n) => ("tooLarge", n.to_string()),
            AppError::Other(m) => ("other", m.clone()),
        };
        let mut map = serializer.serialize_map(Some(2))?;
        map.serialize_entry("kind", kind)?;
        map.serialize_entry("message", &message)?;
        map.end()
    }
}
