// 桌面壳后端（Tauri 2）。只服务桌面客户端：原生文件对话框、离线音频缓存、版本更新检测、打开外部链接。
// 网页端不会编译也不会调用这里的任何代码，两边共用同一份静态前端。
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const REPO: &str = "aunger01/Ausic";
const RELEASES_PAGE: &str = "https://github.com/aunger01/Ausic/releases";
const DEFAULT_LIMIT: u64 = 2 * 1024 * 1024 * 1024; // 默认缓存上限 2 GB
const MIN_LIMIT: u64 = 128 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 120 * 1024 * 1024; // 单曲超过 120 MB 不缓存
const MEDIA_EXTS: [&str; 15] = [
    "mp3", "flac", "m4a", "wav", "ogg", "oga", "aac", "opus", "wma", "ape", "aiff", "aif",
    "lrc", "txt", "mp4",
];

fn default_limit() -> u64 {
    DEFAULT_LIMIT
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheEntry {
    key: String,
    file: String,
    size: u64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    added: u64,
    #[serde(default)]
    used: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexFile {
    #[serde(default = "default_limit")]
    limit: u64,
    #[serde(default)]
    entries: HashMap<String, CacheEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheStats {
    count: usize,
    bytes: u64,
    limit: u64,
    dir: String,
    entries: Vec<CacheEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    current: String,
    latest: String,
    has_update: bool,
    url: String,
    notes: String,
}

struct CacheState {
    dir: PathBuf,
    index: Mutex<IndexFile>,
    http: reqwest::Client,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// FNV-1a 64 位：把曲目 key 映射成安全的缓存文件名（不引入额外依赖，跨版本稳定）
fn fnv_hex(s: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{:016x}", h)
}

fn index_path(dir: &Path) -> PathBuf {
    dir.join("index.json")
}

fn load_index(dir: &Path) -> IndexFile {
    let mut idx: IndexFile = fs::read_to_string(index_path(dir))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| IndexFile {
            limit: DEFAULT_LIMIT,
            entries: HashMap::new(),
        });
    if idx.limit < MIN_LIMIT {
        idx.limit = DEFAULT_LIMIT;
    }
    // 丢掉磁盘上已经不存在的记录（用户手动删了缓存目录之类）
    idx.entries
        .retain(|_, e| e.size > 0 && dir.join(&e.file).is_file());
    idx
}

fn save_index(dir: &Path, idx: &IndexFile) {
    let _ = fs::create_dir_all(dir);
    if let Ok(s) = serde_json::to_string(idx) {
        let tmp = dir.join("index.json.tmp");
        if fs::write(&tmp, s).is_ok() {
            let _ = fs::rename(&tmp, index_path(dir));
        }
    }
}

/// 按「最久未使用」淘汰，直到总量不超过上限；`protect` 是刚写入的那首，尽量不淘汰它
fn evict(idx: &mut IndexFile, dir: &Path, protect: &str) {
    let mut total: u64 = idx.entries.values().map(|e| e.size).sum();
    if total <= idx.limit {
        return;
    }
    let mut list: Vec<(String, u64)> = idx
        .entries
        .iter()
        .filter(|(k, _)| k.as_str() != protect)
        .map(|(k, e)| (k.clone(), e.used))
        .collect();
    list.sort_by_key(|x| x.1);
    for (k, _) in list {
        if total <= idx.limit {
            break;
        }
        if let Some(e) = idx.entries.remove(&k) {
            total = total.saturating_sub(e.size);
            let _ = fs::remove_file(dir.join(&e.file));
        }
    }
}

fn build_stats(state: &CacheState) -> CacheStats {
    let idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
    let mut entries: Vec<CacheEntry> = idx.entries.values().cloned().collect();
    entries.sort_by(|a, b| b.used.cmp(&a.used).then_with(|| a.key.cmp(&b.key)));
    CacheStats {
        count: entries.len(),
        bytes: entries.iter().map(|e| e.size).sum(),
        limit: idx.limit,
        dir: state.dir.to_string_lossy().to_string(),
        entries,
    }
}

fn has_valid_entry(state: &CacheState, key: &str) -> bool {
    let idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
    idx.entries
        .get(key)
        .map(|e| state.dir.join(&e.file).is_file())
        .unwrap_or(false)
}

/* ---------------- 原生文件对话框 ---------------- */

#[cfg(desktop)]
#[tauri::command]
async fn pick_files(app: AppHandle, kind: String, multiple: bool) -> Result<Vec<String>, String> {
    let handle = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut d = handle.dialog().file();
        d = match kind.as_str() {
            "audio" => d
                .add_filter(
                    "音频与歌词",
                    &[
                        "mp3", "flac", "m4a", "wav", "ogg", "oga", "aac", "opus", "wma", "ape",
                        "aiff", "aif", "lrc", "txt",
                    ],
                )
                .add_filter("所有文件", &["*"]),
            "lyrics" => d
                .add_filter("歌词", &["lrc", "txt"])
                .add_filter("所有文件", &["*"]),
            "script" => d
                .add_filter("洛雪脚本", &["js"])
                .add_filter("所有文件", &["*"]),
            "json" => d
                .add_filter("JSON 备份", &["json"])
                .add_filter("所有文件", &["*"]),
            "m3u" => d
                .add_filter("M3U 播放列表", &["m3u", "m3u8"])
                .add_filter("所有文件", &["*"]),
            _ => d.add_filter("所有文件", &["*"]),
        };
        if multiple {
            d.blocking_pick_files()
        } else {
            d.blocking_pick_file().map(|p| vec![p])
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().to_string())
        .collect())
}

#[cfg(desktop)]
fn collect_media(dir: &Path, depth: u8, out: &mut Vec<String>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for ent in rd.flatten() {
        let p = ent.path();
        let name = ent.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if p.is_dir() {
            if depth > 0 {
                collect_media(&p, depth - 1, out);
            }
            continue;
        }
        if !p.is_file() {
            continue;
        }
        let ok = p
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| MEDIA_EXTS.contains(&s.to_ascii_lowercase().as_str()))
            .unwrap_or(false);
        if ok {
            out.push(p.to_string_lossy().to_string());
        }
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn pick_folder(app: AppHandle) -> Result<Vec<String>, String> {
    let handle = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        handle.dialog().file().blocking_pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(fp) = picked else {
        return Ok(Vec::new());
    };
    let dir = fp.into_path().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    collect_media(&dir, 3, &mut out);
    out.sort();
    Ok(out)
}

// Android / iOS 壳：桌面桥接不启用，真被调用时明确报错（移动端文件选择走页面自己的 <input type=file>）
#[cfg(mobile)]
#[tauri::command]
async fn pick_files(_app: AppHandle, _kind: String, _multiple: bool) -> Result<Vec<String>, String> {
    Err("仅桌面客户端支持原生文件对话框".into())
}

#[cfg(mobile)]
#[tauri::command]
async fn pick_folder(_app: AppHandle) -> Result<Vec<String>, String> {
    Err("仅桌面客户端支持原生文件夹对话框".into())
}

#[tauri::command]
fn read_file_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = fs::read(&path).map_err(|e| format!("读取失败：{}", e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("只允许打开 http(s) 链接".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

/* ---------------- 离线音频缓存 ---------------- */

#[tauri::command]
fn cache_stats(state: State<'_, CacheState>) -> CacheStats {
    build_stats(&state)
}

/// 命中返回音频字节（IPC 原始 ArrayBuffer）；未命中返回空 buffer
#[tauri::command]
fn cache_get(state: State<'_, CacheState>, key: String) -> Result<tauri::ipc::Response, String> {
    let file = {
        let idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        idx.entries.get(&key).map(|e| e.file.clone())
    };
    let Some(file) = file else {
        return Ok(tauri::ipc::Response::new(Vec::new()));
    };
    match fs::read(state.dir.join(&file)) {
        Ok(bytes) if !bytes.is_empty() => {
            {
                let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(e) = idx.entries.get_mut(&key) {
                    e.used = now_secs();
                }
                save_index(&state.dir, &idx);
            }
            Ok(tauri::ipc::Response::new(bytes))
        }
        _ => {
            let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(e) = idx.entries.remove(&key) {
                let _ = fs::remove_file(state.dir.join(&e.file));
            }
            save_index(&state.dir, &idx);
            Ok(tauri::ipc::Response::new(Vec::new()))
        }
    }
}

/// 后台下载一首歌到缓存目录并写入索引；同一首已缓存则直接返回
#[tauri::command]
async fn cache_put(
    state: State<'_, CacheState>,
    key: String,
    url: String,
    title: String,
    artist: String,
) -> Result<CacheStats, String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("只缓存 http(s) 音频地址".into());
    }
    if has_valid_entry(&state, &key) {
        return Ok(build_stats(&state));
    }
    let client = state.http.clone();
    let resp = client
        .get(&url)
        .header("User-Agent", "Ausic-Desktop")
        .send()
        .await
        .map_err(|e| format!("下载失败：{}", e))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_FILE_BYTES {
            return Err("文件过大，不缓存".into());
        }
    }
    let bytes = resp.bytes().await.map_err(|e| format!("读取失败：{}", e))?;
    if bytes.is_empty() {
        return Err("空文件".into());
    }
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("文件过大，不缓存".into());
    }

    fs::create_dir_all(&state.dir).map_err(|e| e.to_string())?;
    let file = format!("{}.aud", fnv_hex(&key));
    let target = state.dir.join(&file);
    let tmp = state.dir.join(format!("{}.{}.part", file, now_secs()));
    fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &target).map_err(|e| e.to_string())?;

    let now = now_secs();
    let size = bytes.len() as u64;
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        idx.entries.insert(
            key.clone(),
            CacheEntry {
                key: key.clone(),
                file: file.clone(),
                size,
                title,
                artist,
                added: now,
                used: now,
            },
        );
        evict(&mut idx, &state.dir, &key);
        // 上限被调得比单曲还小之类：连刚写入的这首也放不下就删掉它
        let self_over = idx
            .entries
            .get(&key)
            .map(|e| e.size > idx.limit)
            .unwrap_or(false);
        if self_over {
            idx.entries.remove(&key);
            let _ = fs::remove_file(&target);
        }
        save_index(&state.dir, &idx);
    }
    Ok(build_stats(&state))
}

#[tauri::command]
fn cache_remove(state: State<'_, CacheState>, key: String) -> CacheStats {
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(e) = idx.entries.remove(&key) {
            let _ = fs::remove_file(state.dir.join(&e.file));
        }
        save_index(&state.dir, &idx);
    }
    build_stats(&state)
}

#[tauri::command]
fn cache_clear(state: State<'_, CacheState>) -> CacheStats {
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        for (_, e) in idx.entries.drain() {
            let _ = fs::remove_file(state.dir.join(&e.file));
        }
        save_index(&state.dir, &idx);
    }
    build_stats(&state)
}

#[tauri::command]
fn cache_set_limit(state: State<'_, CacheState>, limit: u64) -> CacheStats {
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        idx.limit = limit.max(MIN_LIMIT);
        evict(&mut idx, &state.dir, "");
        save_index(&state.dir, &idx);
    }
    build_stats(&state)
}

/* ---------------- 版本更新检测（比对 GitHub 最新正式 Release） ---------------- */

fn ver_parts(v: &str) -> Vec<u64> {
    let base = v.trim().trim_start_matches(&['v', 'V'][..]);
    let base = base.split(['-', '+']).next().unwrap_or(base);
    base.split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .take(4)
        .filter_map(|s| s.parse::<u64>().ok())
        .collect()
}

fn ver_cmp(a: &str, b: &str) -> i32 {
    let pa = ver_parts(a);
    let pb = ver_parts(b);
    for i in 0..4 {
        let x = *pa.get(i).unwrap_or(&0);
        let y = *pb.get(i).unwrap_or(&0);
        if x != y {
            return if x > y { 1 } else { -1 };
        }
    }
    0
}

#[tauri::command]
async fn check_update(app: AppHandle, state: State<'_, CacheState>) -> Result<UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    let resp = state
        .http
        .get(format!(
            "https://api.github.com/repos/{}/releases/latest",
            REPO
        ))
        .header("User-Agent", "Ausic-Desktop")
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "连接 GitHub 超时".to_string()
            } else {
                "连不上 GitHub（网络不可用或被拦截）".to_string()
            }
        })?;
    let status = resp.status();
    if status.as_u16() == 404 || status.as_u16() == 403 || status.as_u16() == 429 {
        // 还没有已发布正式版 / 匿名接口限流：当作「没有可提示的新版本」
        return Ok(UpdateInfo {
            current: current.clone(),
            latest: current,
            has_update: false,
            url: RELEASES_PAGE.to_string(),
            notes: String::new(),
        });
    }
    if !status.is_success() {
        return Err(format!("GitHub 返回 HTTP {}", status.as_u16()));
    }
    let text = resp
        .text()
        .await
        .map_err(|_| "读取更新信息失败".to_string())?;
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| "更新信息无法解析".to_string())?;
    let latest = v
        .get("tag_name")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .trim_start_matches(&['v', 'V'][..])
        .to_string();
    let url = v
        .get("html_url")
        .and_then(|x| x.as_str())
        .filter(|s| s.starts_with("https://"))
        .unwrap_or(RELEASES_PAGE)
        .to_string();
    let notes: String = v
        .get("body")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .chars()
        .take(1000)
        .collect();
    if latest.is_empty() {
        return Ok(UpdateInfo {
            current: current.clone(),
            latest: current,
            has_update: false,
            url,
            notes: String::new(),
        });
    }
    let has_update = ver_cmp(&latest, &current) > 0;
    Ok(UpdateInfo {
        current,
        latest,
        has_update,
        url,
        notes,
    })
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app
                .path()
                .app_cache_dir()
                .map(|d| d.join("audio-cache"))
                .unwrap_or_else(|_| std::env::temp_dir().join("ausic-audio-cache"));
            let _ = fs::create_dir_all(&dir);
            let index = load_index(&dir);
            save_index(&dir, &index);
            let http = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(90))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());
            app.manage(CacheState {
                dir,
                index: Mutex::new(index),
                http,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pick_files,
            pick_folder,
            read_file_bytes,
            open_url,
            cache_stats,
            cache_get,
            cache_put,
            cache_remove,
            cache_clear,
            cache_set_limit,
            check_update,
            app_version
        ])
        .run(tauri::generate_context!())
        .expect("error while running Ausic");
}
