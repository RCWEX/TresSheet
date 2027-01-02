use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::UNIX_EPOCH;
use tauri::{Emitter, Manager};
use walkdir::{DirEntry, WalkDir};

struct CloseGuardState {
    frontend_ready: AtomicBool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedGdFile {
    pub res_path: String,
    pub abs_path: String,
    pub content: String,
    pub mtime_ms: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedTresHeader {
    pub res_path: String,
    pub abs_path: String,
    pub first_line: String,
    pub mtime_ms: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedCsvFile {
    pub res_path: String,
    pub abs_path: String,
    pub content: String,
    pub mtime_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileStamp {
    pub res_path: String,
    pub mtime_ms: u64,
    pub size: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GodotProjectScanResult {
    pub project_root: String,
    pub project_name: String,
    pub gd_files: Vec<ScannedGdFile>,
    pub uid_map: HashMap<String, String>,
    pub project_files: Vec<String>,
    pub tres_headers: Vec<ScannedTresHeader>,
    pub csv_files: Vec<ScannedCsvFile>,
    pub registered_translations: Vec<String>,
    pub file_stamps: Vec<ProjectFileStamp>,
    pub read_errors: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TresFileEntry {
    pub res_path: String,
    pub abs_path: String,
    pub rel_to_dir: String,
    pub file_name: String,
    pub content: String,
    pub mtime_ms: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileReadResult {
    pub abs_path: String,
    pub content: String,
    pub mtime_ms: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileRequest {
    pub abs_path: String,
    pub content: String,
    pub expected_mtime_ms: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictEntry {
    pub abs_path: String,
    pub expected_mtime_ms: u64,
    pub actual_mtime_ms: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrittenFileInfo {
    pub abs_path: String,
    pub mtime_ms: u64,
    pub size: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchWriteResult {
    pub ok: bool,
    pub conflicts: Vec<ConflictEntry>,
    pub written: Vec<WrittenFileInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MtimeCheckItem {
    pub abs_path: String,
    pub expected_mtime_ms: u64,
}

fn is_ignored_dir(entry: &DirEntry) -> bool {
    if !entry.file_type().is_dir() {
        return false;
    }
    let name = entry.file_name().to_string_lossy();
    matches!(
        name.as_ref(),
        ".godot" | ".git" | ".import" | "node_modules" | ".vscode" | ".idea" | "addons"
    )
}

fn file_mtime_and_size(path: &Path) -> (u64, u64) {
    match fs::metadata(path) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            (mtime, m.len())
        }
        Err(_) => (0, 0),
    }
}

fn file_mtime_ms(path: &Path) -> u64 {
    file_mtime_and_size(path).0
}

fn is_tracked_stamp_file(res_path: &str, ext: &str, size: u64) -> bool {
    if res_path == "res://project.godot" {
        return true;
    }
    match ext {
        "gd" | "uid" | "tres" => true,
        "csv" => size <= 16 * 1024 * 1024,
        _ => false,
    }
}

/// Returns true for transient I/O errors (e.g. Windows sharing/lock violations or
/// mid-rename NotFound while Godot is writing), while excluding permanent UTF-8
/// decoding errors (`ErrorKind::InvalidData`) so unrelated non-UTF-8 files never
/// permanently block auto-refresh.
fn is_transient_io_error(err: &std::io::Error) -> bool {
    err.kind() != std::io::ErrorKind::InvalidData
}

fn to_res_path(root: &Path, full: &Path) -> Option<String> {
    let rel = full.strip_prefix(root).ok()?;
    let norm = rel.to_string_lossy().replace('\\', "/");
    Some(format!("res://{}", norm))
}

fn extract_uid_from_text(text: &str) -> Option<String> {
    let start = text.find("uid://")?;
    let rest = &text[start..];
    let end = rest
        .find(|c: char| !c.is_ascii_alphanumeric() && c != ':' && c != '/')
        .unwrap_or(rest.len());
    Some(rest[..end].to_string())
}

fn parse_project_name(project_godot_content: &str) -> String {
    for line in project_godot_content.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("config/name=") {
            return rest.trim().trim_matches('"').to_string();
        }
    }
    "Godot Project".to_string()
}

fn extract_quoted_res_paths(expr: &str, out: &mut Vec<String>) {
    let bytes = expr.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            i += 1;
            let mut val = String::new();
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    let next = bytes[i + 1] as char;
                    val.push(next);
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                if let Some(ch) = expr[i..].chars().next() {
                    val.push(ch);
                    i += ch.len_utf8();
                } else {
                    break;
                }
            }
            if val.starts_with("res://") && !out.contains(&val) {
                out.push(val);
            }
        } else {
            i += 1;
        }
    }
}

fn count_unquoted_delimiters(text: &str, open: char, close: char) -> i32 {
    let mut delta: i32 = 0;
    let mut in_quotes = false;
    let mut escaped = false;
    for ch in text.chars() {
        if in_quotes {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_quotes = false;
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == open {
            delta += 1;
        } else if ch == close {
            delta -= 1;
        }
    }
    delta
}

fn parse_registered_translations(project_godot_content: &str) -> Vec<String> {
    let mut results = Vec::new();
    let mut in_i18n_section = false;
    let mut collecting_expr: Option<(String, char, char, i32)> = None;

    for raw_line in project_godot_content.lines() {
        let trimmed = raw_line.trim();

        if let Some((mut buf, open_ch, close_ch, mut depth)) = collecting_expr.take() {
            if trimmed.starts_with('[') && trimmed.ends_with(']') {
                extract_quoted_res_paths(&buf, &mut results);
                in_i18n_section = trimmed == "[internationalization]";
                continue;
            }
            buf.push('\n');
            buf.push_str(raw_line);
            depth += count_unquoted_delimiters(raw_line, open_ch, close_ch);
            if depth <= 0 {
                extract_quoted_res_paths(&buf, &mut results);
            } else {
                collecting_expr = Some((buf, open_ch, close_ch, depth));
            }
            continue;
        }

        if trimmed.is_empty() || trimmed.starts_with(';') || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_i18n_section = trimmed == "[internationalization]";
            continue;
        }
        if !in_i18n_section {
            continue;
        }
        let Some((lhs, rhs)) = trimmed.split_once('=') else {
            continue;
        };
        let key = lhs.trim();
        if key != "locale/translations" && key != "translations" {
            continue;
        }
        let value = rhs.trim();
        let paren_depth = count_unquoted_delimiters(value, '(', ')');
        let bracket_depth = count_unquoted_delimiters(value, '[', ']');
        if paren_depth > 0 {
            collecting_expr = Some((value.to_string(), '(', ')', paren_depth));
        } else if bracket_depth > 0 {
            collecting_expr = Some((value.to_string(), '[', ']', bracket_depth));
        } else {
            extract_quoted_res_paths(value, &mut results);
        }
    }

    if let Some((buf, _, _, _)) = collecting_expr {
        extract_quoted_res_paths(&buf, &mut results);
    }

    results
}

fn validate_path_in_project(project_root: &Path, target: &Path) -> Result<(), String> {
    let canon_root = fs::canonicalize(project_root)
        .map_err(|e| format!("Failed to access project directory ({}): {}", project_root.display(), e))?;

    if target.exists() {
        let canon_target = fs::canonicalize(target)
            .map_err(|e| format!("Failed to canonicalize target path ({}): {}", target.display(), e))?;
        if !canon_target.starts_with(&canon_root) {
            return Err(format!("Refusing to write outside project directory: {}", target.display()));
        }
        return Ok(());
    }

    // For non-existent files (e.g. newly cloned .tres), find nearest existing ancestor,
    // verify no `..` traversal in the remaining tail, and compare canonicalized paths.
    let mut existing_ancestor: Option<&Path> = None;
    let mut current = target;
    let mut tail_parts: Vec<&std::ffi::OsStr> = Vec::new();
    while let Some(parent) = current.parent() {
        if let Some(name) = current.file_name() {
            tail_parts.push(name);
        }
        if parent.exists() {
            existing_ancestor = Some(parent);
            break;
        }
        current = parent;
    }

    let ancestor = existing_ancestor
        .ok_or_else(|| format!("No valid parent directory for target path: {}", target.display()))?;

    // Reject any `..` components in the target path relative to existing ancestor
    if let Ok(rel_tail) = target.strip_prefix(ancestor) {
        for comp in rel_tail.components() {
            if matches!(comp, Component::ParentDir) {
                return Err(format!("Refusing to write via parent directory traversal: {}", target.display()));
            }
        }
    } else if tail_parts.is_empty() {
        return Err(format!("Invalid target path: {}", target.display()));
    }

    let canon_ancestor = fs::canonicalize(ancestor)
        .map_err(|e| format!("Failed to canonicalize target parent directory ({}): {}", ancestor.display(), e))?;
    if !canon_ancestor.starts_with(&canon_root) {
        return Err(format!("Refusing to write outside project directory: {}", target.display()));
    }
    Ok(())
}

fn portable_config_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("Failed to resolve executable path: {}", e))?;
    let exe_dir = exe
        .parent()
        .ok_or_else(|| "Failed to resolve executable directory".to_string())?;
    let data_dir = exe_dir.join("data");
    fs::create_dir_all(&data_dir).map_err(|e| format!("Failed to create data directory: {}", e))?;
    Ok(data_dir.join("workspace.json"))
}

fn atomic_write_text(path: &Path, content: &str) -> Result<(u64, u64), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory ({}): {}", parent.display(), e))?;
    }

    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let tmp_path = path.with_file_name(format!(".{}.tressheet.tmp", file_name));

    {
        let mut f = fs::File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temporary file ({}): {}", tmp_path.display(), e))?;
        f.write_all(content.as_bytes())
            .map_err(|e| format!("Failed to write temporary file ({}): {}", tmp_path.display(), e))?;
        f.sync_all().ok();
    }

    // Replace target safely on Windows (fs::rename fails if target exists)
    if path.exists() {
        if let Err(_rename_err) = fs::rename(&tmp_path, path) {
            let bak_path = path.with_file_name(format!(".{}.tressheet.bak", file_name));
            let _ = fs::remove_file(&bak_path);
            fs::rename(path, &bak_path).map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("Failed to back up original file ({}): {}", path.display(), e)
            })?;
            if let Err(e) = fs::rename(&tmp_path, path) {
                // Rollback backup
                let _ = fs::rename(&bak_path, path);
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("Failed to replace target file ({}): {}", path.display(), e));
            }
            let _ = fs::remove_file(&bak_path);
        }
    } else {
        fs::rename(&tmp_path, path).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("Failed to write new file ({}): {}", path.display(), e)
        })?;
    }

    Ok(file_mtime_and_size(path))
}

#[tauri::command]
fn fingerprint_godot_project(project_root: String) -> Result<Vec<ProjectFileStamp>, String> {
    let root = PathBuf::from(&project_root);
    let project_file = root.join("project.godot");
    if !project_file.is_file() {
        return Err(format!(
            "Not a valid Godot project (project.godot not found): {}",
            project_root
        ));
    }

    let mut file_stamps = Vec::new();
    let walker = WalkDir::new(&root)
        .into_iter()
        .filter_entry(|e| !is_ignored_dir(e));

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let Some(res_path) = to_res_path(&root, path) else {
            continue;
        };
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "import" {
            continue;
        }
        let (mtime_ms, size) = file_mtime_and_size(path);
        if is_tracked_stamp_file(&res_path, &ext, size) {
            file_stamps.push(ProjectFileStamp {
                res_path,
                mtime_ms,
                size,
            });
        }
    }

    file_stamps.sort_by(|a, b| a.res_path.cmp(&b.res_path));
    Ok(file_stamps)
}

#[tauri::command]
fn scan_godot_project(project_root: String) -> Result<GodotProjectScanResult, String> {
    let root = PathBuf::from(&project_root);
    let project_file = root.join("project.godot");
    if !project_file.is_file() {
        return Err(format!(
            "Not a valid Godot project (project.godot not found): {}",
            project_root
        ));
    }

    let mut read_errors = Vec::new();
    let project_godot_text = match fs::read_to_string(&project_file) {
        Ok(text) => text,
        Err(err) => {
            if is_transient_io_error(&err) {
                read_errors.push("res://project.godot".to_string());
            }
            String::new()
        }
    };
    let project_name = parse_project_name(&project_godot_text);
    let registered_translations = parse_registered_translations(&project_godot_text);

    let mut gd_files = Vec::new();
    let mut uid_map: HashMap<String, String> = HashMap::new();
    let mut project_files = Vec::new();
    let mut tres_headers = Vec::new();
    let mut csv_files = Vec::new();
    let mut file_stamps = Vec::new();

    let walker = WalkDir::new(&root)
        .into_iter()
        .filter_entry(|e| !is_ignored_dir(e));

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let Some(res_path) = to_res_path(&root, path) else {
            continue;
        };
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if ext == "import" {
            continue;
        }

        let (mtime_ms, size) = file_mtime_and_size(path);
        if is_tracked_stamp_file(&res_path, &ext, size) {
            file_stamps.push(ProjectFileStamp {
                res_path: res_path.clone(),
                mtime_ms,
                size,
            });
        }

        if ext == "uid" {
            match fs::read_to_string(path) {
                Ok(content) => {
                    if let Some(uid) = extract_uid_from_text(&content) {
                        if let Some(target_res) = res_path.strip_suffix(".uid") {
                            uid_map.insert(target_res.to_string(), uid);
                        }
                    }
                }
                Err(err) => {
                    if is_transient_io_error(&err) {
                        read_errors.push(res_path);
                    }
                }
            }
            continue;
        }

        project_files.push(res_path.clone());

        if ext == "gd" {
            match fs::read_to_string(path) {
                Ok(content) => {
                    gd_files.push(ScannedGdFile {
                        res_path,
                        abs_path: path.to_string_lossy().to_string(),
                        content,
                        mtime_ms,
                    });
                }
                Err(err) => {
                    if is_transient_io_error(&err) {
                        read_errors.push(res_path);
                    }
                }
            }
        } else if ext == "tres" {
            match fs::read_to_string(path) {
                Ok(content) => {
                    let first_line = content
                        .trim_start_matches('\u{feff}')
                        .lines()
                        .next()
                        .unwrap_or("")
                        .to_string();
                    if let Some(uid) = extract_uid_from_text(&first_line) {
                        uid_map.insert(res_path.clone(), uid);
                    }
                    tres_headers.push(ScannedTresHeader {
                        res_path,
                        abs_path: path.to_string_lossy().to_string(),
                        first_line,
                        mtime_ms,
                    });
                }
                Err(err) => {
                    if is_transient_io_error(&err) {
                        read_errors.push(res_path);
                    }
                }
            }
        } else if ext == "csv" {
            if size <= 16 * 1024 * 1024 {
                match fs::read_to_string(path) {
                    Ok(content) => {
                        csv_files.push(ScannedCsvFile {
                            res_path,
                            abs_path: path.to_string_lossy().to_string(),
                            content,
                            mtime_ms,
                        });
                    }
                    Err(err) => {
                        if is_transient_io_error(&err) {
                            read_errors.push(res_path);
                        }
                    }
                }
            }
        }
    }

    project_files.sort();
    gd_files.sort_by(|a, b| a.res_path.cmp(&b.res_path));
    tres_headers.sort_by(|a, b| a.res_path.cmp(&b.res_path));
    csv_files.sort_by(|a, b| a.res_path.cmp(&b.res_path));
    file_stamps.sort_by(|a, b| a.res_path.cmp(&b.res_path));
    read_errors.sort();
    read_errors.dedup();

    Ok(GodotProjectScanResult {
        project_root,
        project_name,
        gd_files,
        uid_map,
        project_files,
        tres_headers,
        csv_files,
        registered_translations,
        file_stamps,
        read_errors,
    })
}

#[tauri::command]
fn read_tres_files_in_dir(
    project_root: String,
    dir_rel_path: String,
) -> Result<Vec<TresFileEntry>, String> {
    let root = PathBuf::from(&project_root);
    let clean_rel = dir_rel_path
        .trim()
        .trim_start_matches("res://")
        .trim_matches(|c| c == '/' || c == '\\');
    let scan_dir = if clean_rel.is_empty() {
        root.clone()
    } else {
        root.join(clean_rel)
    };

    if !scan_dir.is_dir() {
        return Err(format!("Scan directory does not exist: {}", scan_dir.display()));
    }

    let mut entries = Vec::new();
    let walker = WalkDir::new(&scan_dir)
        .into_iter()
        .filter_entry(|e| !is_ignored_dir(e));

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let is_tres = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("tres"))
            .unwrap_or(false);
        if !is_tres {
            continue;
        }
        let Ok(content) = fs::read_to_string(path) else {
            continue;
        };
        let Some(res_path) = to_res_path(&root, path) else {
            continue;
        };
        let rel_to_dir = path
            .strip_prefix(&scan_dir)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| res_path.clone());
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        entries.push(TresFileEntry {
            res_path,
            abs_path: path.to_string_lossy().to_string(),
            rel_to_dir,
            file_name,
            content,
            mtime_ms: file_mtime_ms(path),
        });
    }

    entries.sort_by(|a, b| a.rel_to_dir.cmp(&b.rel_to_dir));
    Ok(entries)
}

#[tauri::command]
fn read_text_file(abs_path: String) -> Result<FileReadResult, String> {
    let path = PathBuf::from(&abs_path);
    let content = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read file ({}): {}", abs_path, e))?;
    Ok(FileReadResult {
        abs_path,
        content,
        mtime_ms: file_mtime_ms(&path),
    })
}

#[tauri::command]
fn check_file_mtimes(items: Vec<MtimeCheckItem>) -> Vec<ConflictEntry> {
    let mut conflicts = Vec::new();
    for item in items {
        let path = PathBuf::from(&item.abs_path);
        if path.exists() {
            let actual = file_mtime_ms(&path);
            if actual != item.expected_mtime_ms {
                conflicts.push(ConflictEntry {
                    abs_path: item.abs_path,
                    expected_mtime_ms: item.expected_mtime_ms,
                    actual_mtime_ms: actual,
                });
            }
        }
    }
    conflicts
}

#[tauri::command]
fn write_files_atomic(
    files: Vec<WriteFileRequest>,
    force_overwrite: bool,
    project_root: Option<String>,
) -> BatchWriteResult {
    // 0. Project root boundary validation
    if let Some(root_str) = project_root.as_deref().filter(|s| !s.trim().is_empty()) {
        let root_path = PathBuf::from(root_str);
        for req in &files {
            if let Err(err) = validate_path_in_project(&root_path, Path::new(&req.abs_path)) {
                return BatchWriteResult {
                    ok: false,
                    conflicts: Vec::new(),
                    written: Vec::new(),
                    error: Some(err),
                };
            }
        }
    }

    // 1. Pre-flight mtime conflict check
    if !force_overwrite {
        let mut conflicts = Vec::new();
        for req in &files {
            if let Some(expected) = req.expected_mtime_ms {
                let p = PathBuf::from(&req.abs_path);
                if p.exists() {
                    let actual = file_mtime_ms(&p);
                    if actual != expected {
                        conflicts.push(ConflictEntry {
                            abs_path: req.abs_path.clone(),
                            expected_mtime_ms: expected,
                            actual_mtime_ms: actual,
                        });
                    }
                }
            }
        }
        if !conflicts.is_empty() {
            return BatchWriteResult {
                ok: false,
                conflicts,
                written: Vec::new(),
                error: Some("Files were modified externally on disk (e.g. by Godot). Confirm overwrite.".to_string()),
            };
        }
    }

    // 2. Atomic write each file
    let mut written = Vec::new();
    for req in files {
        let path = PathBuf::from(&req.abs_path);
        match atomic_write_text(&path, &req.content) {
            Ok((new_mtime, new_size)) => written.push(WrittenFileInfo {
                abs_path: req.abs_path,
                mtime_ms: new_mtime,
                size: new_size,
            }),
            Err(err) => {
                return BatchWriteResult {
                    ok: false,
                    conflicts: Vec::new(),
                    written,
                    error: Some(err),
                };
            }
        }
    }

    BatchWriteResult {
        ok: true,
        conflicts: Vec::new(),
        written,
        error: None,
    }
}

#[tauri::command]
fn load_workspace_config() -> Result<Option<String>, String> {
    let path = portable_config_path()?;
    if !path.is_file() {
        return Ok(None);
    }
    let content = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read workspace config: {}", e))?;
    Ok(Some(content))
}

#[tauri::command]
fn save_workspace_config(config_json: String) -> Result<(), String> {
    let path = portable_config_path()?;
    atomic_write_text(&path, &config_json)?;
    Ok(())
}

#[tauri::command]
fn list_subdirectories(project_root: String) -> Result<Vec<String>, String> {
    let root = PathBuf::from(&project_root);
    if !root.is_dir() {
        return Err("Project root directory does not exist".to_string());
    }
    let mut dirs = vec!["".to_string()];
    let walker = WalkDir::new(&root)
        .into_iter()
        .filter_entry(|e| !is_ignored_dir(e));
    for entry in walker.flatten() {
        if entry.file_type().is_dir() {
            if let Ok(rel) = entry.path().strip_prefix(&root) {
                let norm = rel.to_string_lossy().replace('\\', "/");
                if !norm.is_empty() {
                    dirs.push(norm);
                }
            }
        }
    }
    dirs.sort();
    Ok(dirs)
}

#[tauri::command]
fn set_webview_zoom(webview: tauri::Webview, scale: f64) -> Result<(), String> {
    let clamped = scale.clamp(0.5, 2.5);
    webview
        .set_zoom(clamped)
        .map_err(|e| format!("Failed to set zoom: {}", e))
}

#[tauri::command]
fn read_project_image_data_url(
    project_root: String,
    res_path: String,
) -> Result<String, String> {
    let rel = res_path
        .trim()
        .strip_prefix("res://")
        .unwrap_or(res_path.trim())
        .trim_start_matches(|c| c == '/' || c == '\\');
    if rel.is_empty() {
        return Err("Image path is empty".to_string());
    }

    let root = PathBuf::from(&project_root);
    let candidate = root.join(rel);

    // Ensure canonical path stays within project_root
    let canon_root = fs::canonicalize(&root)
        .map_err(|e| format!("Failed to access project directory: {}", e))?;
    let canon_file = fs::canonicalize(&candidate)
        .map_err(|e| format!("Image not found ({}): {}", res_path, e))?;
    if !canon_file.starts_with(&canon_root) {
        return Err("Refusing to access file outside project directory".to_string());
    }

    let ext = canon_file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let mime = match ext.as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => return Err(format!("Unsupported image format: .{}", ext)),
    };

    let meta = fs::metadata(&canon_file)
        .map_err(|e| format!("Failed to read image metadata: {}", e))?;
    if meta.len() > 16 * 1024 * 1024 {
        return Err("Image exceeds 16MB preview limit".to_string());
    }

    let bytes = fs::read(&canon_file)
        .map_err(|e| format!("Failed to read image: {}", e))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{};base64,{}", mime, encoded))
}

#[tauri::command]
fn set_close_guard_ready(
    state: tauri::State<'_, CloseGuardState>,
    ready: bool,
) {
    state.frontend_ready.store(ready, Ordering::SeqCst);
}

#[tauri::command]
fn force_close_window(
    window: tauri::Window,
    state: tauri::State<'_, CloseGuardState>,
) -> Result<(), String> {
    state.frontend_ready.store(false, Ordering::SeqCst);
    window
        .destroy()
        .map_err(|e| format!("Failed to close window: {}", e))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(CloseGuardState {
            frontend_ready: AtomicBool::new(false),
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<CloseGuardState>();
                if state.frontend_ready.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("tressheet://close-requested", ());
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            fingerprint_godot_project,
            scan_godot_project,
            read_tres_files_in_dir,
            read_text_file,
            check_file_mtimes,
            write_files_atomic,
            load_workspace_config,
            save_workspace_config,
            list_subdirectories,
            set_webview_zoom,
            read_project_image_data_url,
            set_close_guard_ready,
            force_close_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_internationalization_translations_strictly_and_ignores_pot_files() {
        let content = r#"
[application]
config/name="Demo"

[internationalization]
locale/translations_pot_files=PackedStringArray("res://i18n/should_ignore.pot")
locale/translations=PackedStringArray(
    "res://localization/units.zh_CN.translation",
    "res://localization/units.en.translation"
)
translations=PackedStringArray("res://localization/ui.ja.translation")

[rendering]
locale/translations=PackedStringArray("res://wrong_section.en.translation")
"#;
        let parsed = parse_registered_translations(content);
        assert_eq!(
            parsed,
            vec![
                "res://localization/units.zh_CN.translation",
                "res://localization/units.en.translation",
                "res://localization/ui.ja.translation",
            ]
        );
    }

    #[test]
    fn validates_paths_inside_project_root_consistently_on_windows() {
        let base = std::env::temp_dir().join(format!(
            "tressheet_path_check_{}",
            std::process::id()
        ));
        let sub = base.join("localization");
        fs::create_dir_all(&sub).unwrap();
        let existing_csv = sub.join("units.csv");
        fs::write(&existing_csv, "keys,en\n").unwrap();

        assert!(validate_path_in_project(&base, &existing_csv).is_ok());
        assert!(validate_path_in_project(&base, &sub.join("new_sub/new.tres")).is_ok());
        assert!(validate_path_in_project(&base, &base.join("../outside.csv")).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn fingerprint_filters_ignored_dirs_tracks_changes_and_matches_scan() {
        let base = std::env::temp_dir().join(format!(
            "tressheet_fp_check_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("data/items")).unwrap();
        fs::create_dir_all(base.join("scripts")).unwrap();
        fs::create_dir_all(base.join("localization")).unwrap();
        fs::create_dir_all(base.join(".godot")).unwrap();
        fs::create_dir_all(base.join("addons/third_party")).unwrap();
        fs::create_dir_all(base.join("legacy")).unwrap();

        fs::write(base.join("project.godot"), "[application]\nconfig/name=\"FP\"\n").unwrap();
        fs::write(base.join("scripts/item.gd"), "class_name ItemData\nextends Resource\n").unwrap();
        fs::write(
            base.join("data/items/sword.tres"),
            "[gd_resource type=\"Resource\" script_class=\"ItemData\" format=3]\n\n[resource]\n",
        )
        .unwrap();
        fs::write(base.join("localization/ui.csv"), "keys,en\nHELLO,Hello\n").unwrap();
        // Ignored directories & ignored extensions
        fs::write(base.join(".godot/cache.tres"), "[gd_resource]\n").unwrap();
        fs::write(base.join("addons/third_party/ignored.gd"), "extends Node\n").unwrap();
        fs::write(base.join("data/items/icon.png"), [0u8, 1, 2, 3]).unwrap();
        // Non-UTF-8 CSV in unrelated dir must NOT populate read_errors
        fs::write(base.join("legacy/gbk.csv"), [0xFFu8, 0xFE, 0xD6, 0xD0]).unwrap();

        let root_str = base.to_string_lossy().to_string();
        let fp1 = fingerprint_godot_project(root_str.clone()).unwrap();
        let scan1 = scan_godot_project(root_str.clone()).unwrap();

        let paths: Vec<&str> = fp1.iter().map(|s| s.res_path.as_str()).collect();
        assert!(paths.contains(&"res://project.godot"));
        assert!(paths.contains(&"res://scripts/item.gd"));
        assert!(paths.contains(&"res://data/items/sword.tres"));
        assert!(paths.contains(&"res://localization/ui.csv"));
        assert!(paths.contains(&"res://legacy/gbk.csv"));
        assert!(!paths.iter().any(|p| p.starts_with("res://.godot/")));
        assert!(!paths.iter().any(|p| p.starts_with("res://addons/")));
        assert!(!paths.iter().any(|p| p.ends_with(".png")));

        assert_eq!(fp1, scan1.file_stamps);
        assert!(scan1.read_errors.is_empty());

        // Modify sword.tres size -> fingerprint changes
        fs::write(
            base.join("data/items/sword.tres"),
            "[gd_resource type=\"Resource\" script_class=\"ItemData\" format=3]\n\n[resource]\nname = \"Sword\"\n",
        )
        .unwrap();
        let fp2 = fingerprint_godot_project(root_str).unwrap();
        assert_ne!(fp1, fp2);

        let _ = fs::remove_dir_all(&base);
    }
}
