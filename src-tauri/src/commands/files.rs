use crate::error::AppError;
use crate::services::encoding::{decode, encode, Eol, Warning};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::Manager;

const MAX_READ_SIZE: u64 = 10 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileStamp {
    pub mtime_ms: u64,
    pub size: u64,
    pub sha256: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FilePayload {
    pub path: String,
    pub content: String,
    pub encoding: String,
    pub bom: bool,
    pub eol: Eol,
    pub stamp: FileStamp,
    pub size: u64,
    pub warnings: Vec<Warning>,
    /// 解码出现替换字符：前端应暂停自动保存并要求手动确认
    pub lossy: bool,
}

/// 严格校验 expected：文件不存在按冲突处理，其它读取/元数据错误原样返回。
fn verify_expected(path: &Path, expected: &FileStamp) -> Result<(), AppError> {
    let bytes = match fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(AppError::Conflict),
        Err(e) => return Err(AppError::Io(e)),
    };
    let meta = fs::metadata(path).map_err(AppError::Io)?;
    if &compute_stamp(&bytes, &meta) != expected {
        return Err(AppError::Conflict);
    }
    Ok(())
}

fn compute_stamp(bytes: &[u8], meta: &fs::Metadata) -> FileStamp {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let sha = hex::encode(hasher.finalize());
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    FileStamp {
        mtime_ms,
        size: meta.len(),
        sha256: sha,
    }
}

#[tauri::command]
pub fn read_text_file(
    path: String,
    forced_encoding: Option<String>,
) -> Result<FilePayload, AppError> {
    let p = PathBuf::from(&path);
    let meta = fs::metadata(&p)?;
    if meta.len() > MAX_READ_SIZE {
        return Err(AppError::TooLarge(meta.len()));
    }
    let bytes = fs::read(&p)?;

    // 二进制粗检（UTF-16 BOM 除外）
    let has_utf16_bom = bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]);
    if !has_utf16_bom && bytes.iter().take(8192).any(|&b| b == 0) {
        return Err(AppError::Other("binaryFile".into()));
    }

    let decoded = decode(&bytes, forced_encoding.as_deref())?;
    let stamp = compute_stamp(&bytes, &meta);

    Ok(FilePayload {
        path: p.to_string_lossy().to_string(),
        content: decoded.text,
        encoding: decoded.encoding,
        bom: decoded.bom,
        eol: decoded.eol,
        stamp,
        size: meta.len(),
        warnings: decoded.warnings,
        lossy: decoded.lossy,
    })
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileRequest {
    pub path: String,
    pub content: String,
    pub encoding: String,
    pub bom: bool,
    pub eol: Eol,
    pub expected: Option<FileStamp>,
    #[serde(default)]
    pub allow_empty: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub stamp: FileStamp,
    pub bytes_written: u64,
}

#[tauri::command]
pub fn write_text_file(req: WriteFileRequest) -> Result<WriteResult, AppError> {
    let p = PathBuf::from(&req.path);
    // 目标是符号链接时写到它指向的真实文件，保留链接本身不被 rename 替换
    let target = match fs::symlink_metadata(&p) {
        Ok(m) if m.file_type().is_symlink() => fs::canonicalize(&p)
            .map_err(|_| AppError::Other("symlinkUnresolved".into()))?,
        _ => p.clone(),
    };

    // 冲突检测：带 expected 时读取/元数据失败不能跳过（缺失=冲突，其它错误原样返回）
    let old_meta = fs::metadata(&target).ok();
    if let Some(expected) = &req.expected {
        verify_expected(&target, expected)?;
    }

    // 空内容覆盖保护
    if req.content.is_empty() && !req.allow_empty {
        if let Some(meta) = &old_meta {
            if meta.len() > 0 {
                return Err(AppError::EmptyOverwrite);
            }
        }
    }

    let bytes = encode(&req.content, &req.encoding, req.bom, req.eol)?;

    // 原子写：同目录临时文件 + fsync + rename
    let dir = target
        .parent()
        .ok_or_else(|| AppError::BadPath(req.path.clone()))?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(&bytes)?;
    // 继承原文件权限：NamedTempFile 默认 0600，直接 rename 会把 0644 等权限收窄。
    // 只设置为原文件权限，绝不比原文件更宽。
    if let Some(meta) = &old_meta {
        tmp.as_file().set_permissions(meta.permissions())?;
    }
    tmp.as_file().sync_all()?;
    // rename 前再核对一次版本，缩短并发覆盖窗口
    if let Some(expected) = &req.expected {
        verify_expected(&target, expected)?;
    }
    tmp.persist(&target).map_err(|e| AppError::Io(e.error))?;

    let meta = fs::metadata(&target)?;
    let stamp = compute_stamp(&bytes, &meta);
    Ok(WriteResult {
        stamp,
        bytes_written: bytes.len() as u64,
    })
}

#[tauri::command]
pub fn file_metadata(path: String) -> Result<Option<FileStamp>, AppError> {
    let p = PathBuf::from(&path);
    match fs::read(&p) {
        Ok(bytes) => {
            let meta = fs::metadata(&p)?;
            Ok(Some(compute_stamp(&bytes, &meta)))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::Io(e)),
    }
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// 允许 asset 协议读取指定目录（图片等本地资源）。
#[tauri::command]
pub fn allow_asset_path(app: tauri::AppHandle, dir: String) -> Result<(), AppError> {
    app.asset_protocol_scope()
        .allow_directory(PathBuf::from(dir), true)
        .map_err(|e| AppError::OtherDetail("assetScope".into(), e.to_string()))
}

// ── 目录树 ──

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[tauri::command]
pub fn list_directory(path: String, show_hidden: Option<bool>) -> Result<Vec<DirEntryInfo>, AppError> {
    let show_hidden = show_hidden.unwrap_or(false);
    let mut out = Vec::new();
    for entry in fs::read_dir(&path)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        if !show_hidden && name.starts_with('.') {
            continue;
        }
        let meta = entry.metadata();
        let (is_dir, size) = meta.map(|m| (m.is_dir(), m.len())).unwrap_or((false, 0));
        out.push(DirEntryInfo {
            name,
            path: entry.path().to_string_lossy().to_string(),
            is_dir,
            size,
        });
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

// ── 图片落盘 ──

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedImage {
    pub relative_path: String,
    pub absolute_path: String,
    pub bytes: u64,
}

pub fn assets_dir_for(doc_path: Option<&str>) -> PathBuf {
    match doc_path {
        Some(p) => PathBuf::from(p)
            .parent()
            .map(|d| d.join("assets"))
            .unwrap_or_else(|| PathBuf::from("assets")),
        None => PathBuf::from("assets"),
    }
}

fn unique_image_name(ext: &str) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!(
        "img-{}-{:03}-{:06x}.{}",
        now.as_secs(),
        now.subsec_millis(),
        (now.subsec_nanos() ^ std::process::id()) & 0xffffff,
        ext
    )
}

fn save_bytes_as_image(
    doc_path: Option<String>,
    bytes: &[u8],
    original_name: Option<String>,
) -> Result<SavedImage, AppError> {
    let ext = original_name
        .as_deref()
        .and_then(|n| n.rsplit('.').next())
        .filter(|e| e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .map(|s| s.to_lowercase())
        .or_else(|| {
            image::guess_format(bytes)
                .ok()
                .and_then(|f| f.extensions_str().first().map(|s| s.to_string()))
        })
        .unwrap_or_else(|| "png".to_string());

    let dir = assets_dir_for(doc_path.as_deref());
    fs::create_dir_all(&dir)?;
    let name = unique_image_name(&ext);
    let abs = dir.join(&name);
    fs::write(&abs, bytes)?;
    Ok(SavedImage {
        relative_path: format!("assets/{name}"),
        absolute_path: abs.to_string_lossy().to_string(),
        bytes: bytes.len() as u64,
    })
}

#[tauri::command]
pub fn save_image_bytes(
    doc_path: Option<String>,
    data_base64: String,
    original_name: Option<String>,
) -> Result<SavedImage, AppError> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| AppError::OtherDetail("base64Decode".into(), e.to_string()))?;
    save_bytes_as_image(doc_path, &bytes, original_name)
}

#[tauri::command]
pub fn copy_image_to_assets(
    doc_path: Option<String>,
    source_path: String,
) -> Result<SavedImage, AppError> {
    let src = PathBuf::from(&source_path);
    let bytes = fs::read(&src)?;
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().to_string());
    save_bytes_as_image(doc_path, &bytes, name)
}

// ── 导出写盘 ──

#[tauri::command]
pub fn write_export_file(path: String, content: String) -> Result<u64, AppError> {
    fs::write(&path, content.as_bytes())?;
    Ok(content.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn make_req(path: &Path, content: &str) -> WriteFileRequest {
        WriteFileRequest {
            path: path.to_string_lossy().to_string(),
            content: content.to_string(),
            encoding: "UTF-8".to_string(),
            bom: false,
            eol: Eol::Lf,
            expected: None,
            allow_empty: false,
        }
    }

    #[cfg(unix)]
    #[test]
    fn preserves_original_file_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.md");
        fs::write(&file, "old").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();

        write_text_file(make_req(&file, "new")).unwrap();

        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o640, "保存后权限不应收窄或放宽");
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
    }

    #[test]
    fn expected_with_missing_file_is_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("missing.md");
        let mut req = make_req(&file, "new");
        req.expected = Some(FileStamp {
            mtime_ms: 0,
            size: 0,
            sha256: String::new(),
        });
        match write_text_file(req) {
            Err(AppError::Conflict) => {}
            other => panic!("缺失文件带 expected 应报 Conflict，实际：{other:?}"),
        }
        assert!(!file.exists(), "冲突时不应创建/覆盖文件");
    }

    #[cfg(unix)]
    #[test]
    fn expected_with_read_error_returns_io_not_conflict() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("denied.md");
        fs::write(&file, "old").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();

        let mut req = make_req(&file, "new");
        req.expected = Some(FileStamp {
            mtime_ms: 0,
            size: 0,
            sha256: String::new(),
        });
        let result = write_text_file(req);
        // 恢复权限以便临时目录清理
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        match result {
            Err(AppError::Io(_)) => {}
            other => panic!("读取失败应原样返回 IO 错误，实际：{other:?}"),
        }
        assert_eq!(fs::read_to_string(&file).unwrap(), "old");
    }

    #[cfg(unix)]
    #[test]
    fn writes_through_symlink_without_replacing_it() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("real.md");
        let link = dir.path().join("link.md");
        fs::write(&target, "old").unwrap();
        symlink(&target, &link).unwrap();

        write_text_file(make_req(&link, "new")).unwrap();

        assert!(
            fs::symlink_metadata(&link).unwrap().file_type().is_symlink(),
            "符号链接本身不应被替换成普通文件"
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert_eq!(fs::read_to_string(&link).unwrap(), "new");
    }
}
