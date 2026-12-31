// 桌面壳后端（Tauri 2）。只服务桌面客户端：原生文件对话框、离线音频缓存、版本更新检测、打开外部链接。
// 网页端不会编译也不会调用这里的任何代码，两边共用同一份静态前端。
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[cfg(windows)]
mod taskbar;
#[cfg(windows)]
mod smtc;

const REPO: &str = "aunger01/Ausic";
const RELEASES_PAGE: &str = "https://github.com/aunger01/Ausic/releases";
/// GitHub 安装包加速镜像（仅「加速下载」使用，按顺序尝试，前面的失败自动换下一个；
/// 第一顺位是圣上自建的 testing.cc.cd，后面两个是公共镜像兜底；直链下载始终走 GitHub 原始地址）
const UPDATE_MIRRORS: &[&str] = &[
    "https://github.testing.cc.cd/",
    "https://gh-proxy.org/",
    "https://ghproxy.net/",
];
const DEFAULT_LIMIT: u64 = 2 * 1024 * 1024 * 1024; // 默认缓存上限 2 GB
const MIN_LIMIT: u64 = 128 * 1024 * 1024;
/// 缓存上限封顶 128 GB：上限是预算，不能任由大磁盘把缓存放到让用户吃一惊
const MAX_LIMIT: u64 = 128 * 1024 * 1024 * 1024;
// 单曲缓存上限：桌面 120 MB；手机壳收紧到 40 MB——缓存命中时整首会读进内存交给 WebView 播放，
// 单曲太大容易让 App 内存峰值过高，被 iOS 系统按内存压力杀掉（杀后台），与磁盘缓存总量无关。
#[cfg(not(mobile))]
const MAX_FILE_BYTES: u64 = 120 * 1024 * 1024;
#[cfg(mobile)]
const MAX_FILE_BYTES: u64 = 40 * 1024 * 1024;
const FREE_RESERVE: u64 = 256 * 1024 * 1024; // 缓存所在磁盘至少保留的余量，低于此值不再写入
const DIR_CONFIG_FILE: &str = "cache-dir.txt";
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
    /// 原音频真实格式后缀（老缓存为空，导出时按文件头嗅探）
    #[serde(default)]
    ext: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexFile {
    #[serde(default = "default_limit")]
    limit: u64,
    /// 离线缓存总开关：默认关闭（老 index.json 没有此字段也按关闭处理）
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    entries: HashMap<String, CacheEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheStats {
    count: usize,
    bytes: u64,
    limit: u64,
    /// 离线缓存总开关当前状态
    enabled: bool,
    dir: String,
    default_dir: String,
    /// 缓存目录所在磁盘的可用空间（字节，查不到为 0）
    free: u64,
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
    /// 匹配当前平台的安装包（文件名 / 下载地址 / 字节数）；没匹配到则为空串
    asset_name: String,
    asset_url: String,
    asset_size: u64,
    /// 安装包 SHA-256（取自 GitHub Release 资产的 digest 字段，形如 "sha256:..."；没有则为空）
    asset_sha256: String,
}

/// 应用内更新：流式下载安装包与取消标记
struct UpdateState {
    http: reqwest::Client,
    downloading: AtomicBool,
    cancel: AtomicBool,
}

/// 系统媒体控制（Windows SMTC）展示信息：由前端在切歌 / 播放暂停 / 拖动进度时推送
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    #[serde(default)]
    pub playing: bool,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub cover: String,
    /// 总时长（秒）
    #[serde(default)]
    pub duration: f64,
    /// 当前进度（秒）
    #[serde(default)]
    pub position: f64,
}

/// 按当前平台从 Release 资产里挑安装包：Windows 优先 NSIS setup.exe，macOS 取 dmg，Linux 取 AppImage，手机取 apk / ipa
fn pick_update_asset(v: &serde_json::Value) -> (String, String, u64, String) {
    let assets = match v.get("assets").and_then(|a| a.as_array()) {
        Some(a) => a,
        None => return (String::new(), String::new(), 0, String::new()),
    };
    let pats: &[&str] = if cfg!(target_os = "windows") {
        &["setup.exe", ".msi"]
    } else if cfg!(target_os = "macos") {
        &["-mac.dmg", ".dmg"]
    } else if cfg!(target_os = "android") {
        &[".apk"]
    } else if cfg!(target_os = "ios") {
        &[".ipa"]
    } else {
        &[".appimage", ".deb", ".rpm"]
    };
    for pat in pats {
        for a in assets {
            let name = a.get("name").and_then(|x| x.as_str()).unwrap_or("");
            let low = name.to_ascii_lowercase();
            if !low.ends_with(pat) {
                continue;
            }
            let url = a
                .get("browser_download_url")
                .and_then(|x| x.as_str())
                .unwrap_or("");
            if !url.starts_with("https://") {
                continue;
            }
            let size = a.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
            let digest = a
                .get("digest")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            return (name.to_string(), url.to_string(), size, digest);
        }
    }
    (String::new(), String::new(), 0, String::new())
}

/// 桌面壳：关闭窗口行为（每次询问 / 最小化到托盘 / 直接退出）与托盘状态
struct ShellState {
    /// "ask" | "tray" | "quit"
    close_action: Mutex<String>,
    close_file: PathBuf,
    /// 真正要退出时置位，让 CloseRequested 放行（托盘「退出」/ 设置里选直接退出）
    quitting: AtomicBool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellInfo {
    close_action: String,
    /// 是否带托盘（仅桌面壳）
    tray: bool,
}

struct CacheState {
    dir: Mutex<PathBuf>,
    config_file: PathBuf,
    default_dir: PathBuf,
    index: Mutex<IndexFile>,
    http: reqwest::Client,
}

/* ---------------- 桌面壳：关闭拦截 / 托盘 / 任务栏缩略图按钮 ---------------- */

const CLOSE_ACTIONS: [&str; 3] = ["ask", "tray", "quit"];

fn read_close_action(file: &Path) -> String {
    match fs::read_to_string(file).map(|s| s.trim().to_string()) {
        Ok(s) if s == "tray" || s == "quit" => s,
        _ => "ask".into(),
    }
}

fn shell_info(state: &ShellState) -> ShellInfo {
    ShellInfo {
        close_action: state.close_action.lock().unwrap_or_else(|e| e.into_inner()).clone(),
        tray: cfg!(desktop),
    }
}

#[tauri::command]
fn shell_state(state: State<'_, ShellState>) -> ShellInfo {
    shell_info(&state)
}

/// 设置关闭窗口时的行为：ask = 每次弹窗询问；tray = 记住最小化到托盘；quit = 记住直接退出
#[tauri::command]
fn shell_set_close_action(state: State<'_, ShellState>, action: String) -> Result<ShellInfo, String> {
    let act = action.as_str();
    if !CLOSE_ACTIONS.contains(&act) {
        return Err("未知的关闭方式".into());
    }
    if act == "ask" {
        let _ = fs::remove_file(&state.close_file);
    } else {
        if let Some(p) = state.close_file.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        fs::write(&state.close_file, act.as_bytes()).map_err(|e| e.to_string())?;
    }
    *state.close_action.lock().unwrap_or_else(|e| e.into_inner()) = act.to_string();
    Ok(shell_info(&state))
}

/// 用户确认「最小化到托盘」：隐藏窗口，音乐继续在后台播放
#[tauri::command]
fn shell_hide_to_tray(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        if let Some(w) = app.get_webview_window("main") {
            w.hide().map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err("仅桌面客户端支持最小化到托盘".into())
    }
}

/// 真正退出：先放行关闭拦截，再结束事件循环
#[tauri::command]
fn shell_quit(app: AppHandle) {
    #[cfg(desktop)]
    {
        app.state::<ShellState>().quitting.store(true, Ordering::SeqCst);
    }
    app.exit(0);
}

/// 前端播放状态变化时同步任务栏缩略图按钮图标（仅 Windows 有效）
#[tauri::command]
fn shell_set_playing(playing: bool) {
    #[cfg(windows)]
    taskbar::set_playing(playing);
    #[cfg(not(windows))]
    let _ = playing;
}

/// 前端更新桌面窗口标题（标题带版本号：空闲「Ausic Player vX.Y.Z」，播放时「歌名 - 歌手 · Ausic vX.Y.Z」）
#[tauri::command]
fn shell_set_title(app: AppHandle, title: String) {
    #[cfg(desktop)]
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_title(&title);
    }
    #[cfg(not(desktop))]
    let _ = (app, title);
}

/// 前端把当前曲目信息推给系统媒体控制（仅 Windows SMTC 有效；其它平台空实现）
#[tauri::command]
fn shell_set_media(info: MediaInfo) {
    #[cfg(windows)]
    smtc::update(info);
    #[cfg(not(windows))]
    let _ = info;
}

#[cfg(desktop)]
fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[cfg(desktop)]
fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
    use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
    #[cfg(not(windows))]
    use tauri::tray::MouseButtonState;
    use tauri::Emitter;

    let show = MenuItemBuilder::with_id("show", "显示主界面").build(app)?;
    let prev = MenuItemBuilder::with_id("prev", "上一首").build(app)?;
    let playpause = MenuItemBuilder::with_id("playpause", "播放 / 暂停").build(app)?;
    let next = MenuItemBuilder::with_id("next", "下一首").build(app)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出 Ausic").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&show)
        .item(&prev)
        .item(&playpause)
        .item(&next)
        .item(&sep)
        .item(&quit)
        .build()?;

    let mut builder = TrayIconBuilder::with_id("ausic-tray")
        .menu(&menu)
        .tooltip("Ausic")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "prev" => {
                let _ = app.emit("shell://action", "prev");
            }
            "playpause" => {
                let _ = app.emit("shell://action", "playpause");
            }
            "next" => {
                let _ = app.emit("shell://action", "next");
            }
            "quit" => {
                app.state::<ShellState>().quitting.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Windows 双击托盘图标恢复主界面；macOS 等没有双击事件，左键单击即可恢复
            #[cfg(windows)]
            {
                if let TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } = event {
                    show_main_window(tray.app_handle());
                }
            }
            #[cfg(not(windows))]
            {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_main_window(tray.app_handle());
                }
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    #[cfg(debug_assertions)]
    eprintln!("[shell] tray ready");
    Ok(())
}

fn dir_of(state: &CacheState) -> PathBuf {
    state.dir.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn read_custom_dir(config_file: &Path) -> Option<PathBuf> {
    let s = fs::read_to_string(config_file).ok()?;
    let s = s.trim().trim_matches('"').trim_matches('\'');
    if s.is_empty() {
        return None;
    }
    let p = PathBuf::from(s);
    if p.is_absolute() {
        Some(p)
    } else {
        None
    }
}

fn write_custom_dir(config_file: &Path, dir: Option<&Path>) -> Result<(), String> {
    if let Some(d) = dir {
        if let Some(parent) = config_file.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::write(config_file, d.to_string_lossy().as_bytes()).map_err(|e| e.to_string())
    } else {
        let _ = fs::remove_file(config_file);
        Ok(())
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 嗅探音频真实格式：先看文件头，再看 Content-Type，最后看 URL 后缀；判不出回退 aud
fn detect_ext(bytes: &[u8], url: &str, content_type: &str) -> String {
    if bytes.starts_with(b"ID3")
        || (bytes.len() > 1 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0 && (bytes[1] & 0x06) != 0x00)
    {
        return "mp3".into();
    }
    if bytes.starts_with(b"fLaC") { return "flac".into(); }
    if bytes.starts_with(b"OggS") { return "ogg".into(); }
    if bytes.len() > 11 && &bytes[4..8] == b"ftyp" { return "m4a".into(); }
    if bytes.len() > 11 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE" { return "wav".into(); }
    if bytes.len() > 1 && bytes[0] == 0xFF && (bytes[1] & 0xF6) == 0xF0 { return "aac".into(); }
    if bytes.starts_with(b"MAC ") { return "ape".into(); }
    let ct = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let from_ct = match ct.as_str() {
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/flac" | "application/x-flac" => "flac",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/ogg" => "ogg",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/aac" => "aac",
        _ => "",
    };
    if !from_ct.is_empty() {
        return from_ct.into();
    }
    let path = url.split('?').next().unwrap_or(url).split('#').next().unwrap_or(url);
    if let Some(ext) = path.rsplit('/').next().and_then(|s| s.rsplit_once('.')).map(|(_, e)| e.to_ascii_lowercase()) {
        if ext.len() >= 2 && ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric())
            && MEDIA_EXTS.contains(&ext.as_str()) && ext != "lrc" && ext != "txt"
        {
            return ext;
        }
    }
    "aud".into()
}

/// 清洗导出文件名：去掉 Windows 非法字符、控制字符、保留名与过长片段
fn safe_name(s: &str) -> String {
    let mut out: String = s
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\r' | '\n' => '_',
            c if (c as u32) < 32 => '_',
            c => c,
        })
        .take(80)
        .collect();
    out = out.trim().trim_matches('.').to_string();
    let upper = out.to_ascii_uppercase();
    if matches!(upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "COM1" | "COM2" | "COM3" | "COM4" | "COM5"
        | "COM6" | "COM7" | "COM8" | "COM9" | "LPT1" | "LPT2" | "LPT3" | "LPT4"
        | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9")
    {
        out.insert(0, '_');
    }
    if out.is_empty() { "未命名".into() } else { out }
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
            enabled: false,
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
    let dir_path = dir_of(state);
    CacheStats {
        count: entries.len(),
        bytes: entries.iter().map(|e| e.size).sum(),
        limit: idx.limit,
        enabled: idx.enabled,
        dir: dir_path.to_string_lossy().to_string(),
        default_dir: state.default_dir.to_string_lossy().to_string(),
        free: fs2::available_space(&dir_path).unwrap_or(0),
        entries,
    }
}

fn has_valid_entry(state: &CacheState, key: &str) -> bool {
    let idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
    idx.entries
        .get(key)
        .map(|e| dir_of(state).join(&e.file).is_file())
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

/// 通用「选一个目录」：供缓存目录自定义与批量导出目标使用，不扫描目录内容
#[cfg(desktop)]
#[tauri::command]
async fn pick_dir(app: AppHandle) -> Result<Option<String>, String> {
    let handle = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        handle.dialog().file().blocking_pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(fp) = picked else {
        return Ok(None);
    };
    let dir = fp.into_path().map_err(|e| e.to_string())?;
    Ok(Some(dir.to_string_lossy().to_string()))
}

#[cfg(mobile)]
#[tauri::command]
async fn pick_dir(_app: AppHandle) -> Result<Option<String>, String> {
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
    match fs::read(dir_of(&state).join(&file)) {
        Ok(bytes) if !bytes.is_empty() => {
            {
                let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(e) = idx.entries.get_mut(&key) {
                    e.used = now_secs();
                }
                save_index(&dir_of(&state), &idx);
            }
            Ok(tauri::ipc::Response::new(bytes))
        }
        _ => {
            let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(e) = idx.entries.remove(&key) {
                let _ = fs::remove_file(dir_of(&state).join(&e.file));
            }
            save_index(&dir_of(&state), &idx);
            Ok(tauri::ipc::Response::new(Vec::new()))
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResolvedStream {
    url: String,
    ext: String,
    size: u64,
    quality: String,
    source: String,
}

/// jfjt 的体积字段实测有 "75.62MB" / "79,288,122 B" / 数字三种形态。
fn jfjt_size_bytes(v: &serde_json::Value) -> u64 {
    if let Some(n) = v.as_u64() {
        return n;
    }
    let raw = v.as_str().unwrap_or("").trim().to_ascii_uppercase().replace(',', "");
    let split = raw.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(raw.len());
    let (num, unit) = raw.split_at(split);
    let n: f64 = num.parse().unwrap_or(0.0);
    let mul = match unit.trim() {
        "GB" | "G" => 1024.0 * 1024.0 * 1024.0,
        "MB" | "M" => 1024.0 * 1024.0,
        "KB" | "K" => 1024.0,
        _ => 1.0,
    };
    (n * mul) as u64
}

/// 解析 jfjt 的歌曲详情响应；业务码不是 200 或没有直链都按失败处理。
fn parse_jfjt_response(body: &str) -> Result<ResolvedStream, String> {
    let root: serde_json::Value = serde_json::from_str(body).map_err(|e| format!("jfjt 响应解析失败：{}", e))?;
    if root.get("status").and_then(|v| v.as_i64()) != Some(200) {
        let msg = root.get("message").and_then(|v| v.as_str()).unwrap_or("未授权或歌曲不可用");
        return Err(format!("jfjt 取链失败：{}", msg));
    }
    let data = root.get("data").and_then(|v| v.as_object()).ok_or_else(|| "jfjt 未返回歌曲数据".to_string())?;
    let mut url = data.get("url").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    // 接口仍可能回 http CDN 链；客户端与网页播放统一升级到 https。
    if let Some(rest) = url.strip_prefix("http://") {
        url = format!("https://{}", rest);
    }
    if !url.starts_with("https://") {
        return Err("jfjt 未返回可用直链".into());
    }
    let ext = data
        .get("type")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "flac".into());
    let quality = data
        .get("quality_name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "FLAC 无损".into());
    Ok(ResolvedStream {
        url,
        ext,
        size: jfjt_size_bytes(data.get("size").unwrap_or(&serde_json::Value::Null)),
        quality,
        source: "netease".into(),
    })
}

/// 桌面端原生无损取链：浏览器不能伪造 jfjt 要求的 Referer，由 Rust 侧携带官网 Referer 请求。
/// 当前仅接网易云；拿到直链后仍交给现有 cache_put / 播放链路，不另起一套下载器。
#[tauri::command]
async fn resolve_lossless(state: State<'_, CacheState>, source: String, id: String) -> Result<ResolvedStream, String> {
    if source != "netease" {
        return Err("原生无损取链暂只支持网易云".into());
    }
    let id = id.trim();
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("歌曲 ID 无效".into());
    }
    let resp = state
        .http
        .post("https://dm.jfjt.cc/Song_V1")
        .timeout(Duration::from_secs(15))
        .header("Referer", "https://dm.jfjt.cc/")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36")
        .body(format!("url={}&level=jymaster&type=json", id))
        .send()
        .await
        .map_err(|e| format!("jfjt 请求失败：{}", e))?;
    if !resp.status().is_success() {
        return Err(format!("jfjt 返回 HTTP {}", resp.status().as_u16()));
    }
    let body = resp.text().await.map_err(|e| format!("jfjt 读取响应失败：{}", e))?;
    parse_jfjt_response(&body)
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
    {
        // 总开关关闭时不落盘（已有缓存保留，照常可读 / 管理）
        let idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        if !idx.enabled {
            return Err("离线缓存已关闭".into());
        }
    }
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
    let declared = resp.content_length();
    if let Some(len) = declared {
        if len > MAX_FILE_BYTES {
            return Err("文件过大，不缓存".into());
        }
    }
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let dir = dir_of(&state);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // 磁盘保护：上限是预算，物理剩余是硬约束；余量不足时放弃本次缓存，绝不给磁盘写满
    if let Ok(free) = fs2::available_space(&dir) {
        let need = declared.unwrap_or(0);
        if free < need.saturating_add(FREE_RESERVE) {
            return Err("磁盘剩余空间不足，已跳过缓存".into());
        }
    }
    // 边下边写临时文件，不在内存里攒整首：手机端内存吃紧时整首驻留会被系统杀后台
    let tmp = dir.join(format!("{}.{}-{}.part", fnv_hex(&key), now_secs(), std::process::id()));
    let mut f = match fs::File::create(&tmp) {
        Ok(f) => f,
        Err(e) => return Err(format!("写入缓存失败（磁盘可能已满）：{}", e)),
    };
    let mut head: Vec<u8> = Vec::with_capacity(64);
    let mut total: u64 = 0;
    let mut body = resp.bytes_stream();
    loop {
        match body.next().await {
            None => break,
            Some(Err(e)) => {
                drop(f);
                let _ = fs::remove_file(&tmp);
                return Err(format!("读取失败：{}", e));
            }
            Some(Ok(chunk)) => {
                total += chunk.len() as u64;
                if total > MAX_FILE_BYTES {
                    drop(f);
                    let _ = fs::remove_file(&tmp);
                    return Err("文件过大，不缓存".into());
                }
                if head.len() < 64 {
                    let take = (64 - head.len()).min(chunk.len());
                    head.extend_from_slice(&chunk[..take]);
                }
                if let Err(e) = f.write_all(&chunk) {
                    drop(f);
                    let _ = fs::remove_file(&tmp);
                    return Err(format!("写入缓存失败（磁盘可能已满）：{}", e));
                }
            }
        }
    }
    drop(f);
    if total == 0 {
        let _ = fs::remove_file(&tmp);
        return Err("空文件".into());
    }

    let ext = detect_ext(&head, &url, &content_type);
    let file = format!("{}.{}", fnv_hex(&key), ext);
    let target = dir.join(&file);
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入缓存失败：{}", e));
    }

    let now = now_secs();
    let size = total;
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        if dir_of(&state) != dir {
            // 下载途中用户切换了缓存目录，本次放弃入库，避免索引指向错目录
            let _ = fs::remove_file(&target);
            drop(idx);
            return Ok(build_stats(&state));
        }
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
                ext: ext.clone(),
            },
        );
        evict(&mut idx, &dir, &key);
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
        save_index(&dir, &idx);
    }
    Ok(build_stats(&state))
}

#[tauri::command]
fn cache_remove(state: State<'_, CacheState>, key: String) -> CacheStats {
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(e) = idx.entries.remove(&key) {
            let _ = fs::remove_file(dir_of(&state).join(&e.file));
        }
        save_index(&dir_of(&state), &idx);
    }
    build_stats(&state)
}

#[tauri::command]
fn cache_clear(state: State<'_, CacheState>) -> CacheStats {
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        for (_, e) in idx.entries.drain() {
            let _ = fs::remove_file(dir_of(&state).join(&e.file));
        }
        save_index(&dir_of(&state), &idx);
    }
    build_stats(&state)
}

#[tauri::command]
fn cache_set_enabled(state: State<'_, CacheState>, enabled: bool) -> CacheStats {
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        idx.enabled = enabled;
        save_index(&dir_of(&state), &idx);
    }
    build_stats(&state)
}

#[tauri::command]
fn cache_set_limit(state: State<'_, CacheState>, limit: u64) -> CacheStats {
    {
        let mut idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
        idx.limit = limit.clamp(MIN_LIMIT, MAX_LIMIT);
        evict(&mut idx, &dir_of(&state), "");
        save_index(&dir_of(&state), &idx);
    }
    build_stats(&state)
}

/// 切换缓存目录（空路径 = 恢复默认）：先复制旧缓存并校验，再切配置，最后才清旧文件；失败回滚不改动
#[tauri::command]
fn cache_set_dir(state: State<'_, CacheState>, path: String) -> Result<CacheStats, String> {
    let arg = path.trim().trim_matches('"').trim_matches('\'').trim();
    let is_default = arg.is_empty();
    let target = if is_default {
        state.default_dir.clone()
    } else {
        let p = PathBuf::from(arg);
        if !p.is_absolute() {
            return Err("请选择绝对路径".into());
        }
        if state.config_file.parent() == Some(p.as_path()) {
            return Err("不能把缓存目录设为程序配置目录".into());
        }
        p
    };
    fs::create_dir_all(&target).map_err(|e| format!("无法创建目录：{}", e))?;
    let probe = target.join(format!(".ausic-wtest-{}", now_secs()));
    fs::write(&probe, b"ok").map_err(|e| format!("目录不可写：{}", e))?;
    let _ = fs::remove_file(&probe);

    let old = dir_of(&state);
    if target == old {
        write_custom_dir(&state.config_file, if is_default { None } else { Some(target.as_path()) })?;
        return Ok(build_stats(&state));
    }

    let idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
    let total_need: u64 = idx.entries.values().map(|e| e.size).sum();
    if let Ok(free) = fs2::available_space(&target) {
        if free < total_need.saturating_add(FREE_RESERVE) {
            let mib = |n: u64| n / (1024 * 1024);
            return Err(format!(
                "目标磁盘空间不足：迁移需要约 {} MB（含 256 MB 余量），可用仅 {} MB",
                mib(total_need + FREE_RESERVE),
                mib(free)
            ));
        }
    }
    let mut copied: Vec<PathBuf> = Vec::new();
    let rollback = |files: &[PathBuf]| {
        for f in files {
            let _ = fs::remove_file(f);
        }
    };
    for e in idx.entries.values() {
        let src = old.join(&e.file);
        let dst = target.join(&e.file);
        match fs::copy(&src, &dst) {
            Ok(n) if n == e.size => copied.push(dst),
            Ok(_) => {
                let _ = fs::remove_file(&dst);
                rollback(&copied);
                return Err(format!("迁移校验失败：{}", e.title));
            }
            Err(err) => {
                rollback(&copied);
                return Err(format!("迁移失败：{}", err));
            }
        }
    }
    let idx_json = match serde_json::to_string(&*idx) {
        Ok(s) => s,
        Err(err) => {
            rollback(&copied);
            return Err(format!("索引写入失败：{}", err));
        }
    };
    let idx_dst = index_path(&target);
    if fs::write(&idx_dst, idx_json).is_err() {
        rollback(&copied);
        return Err("新目录索引写入失败".into());
    }
    copied.push(idx_dst.clone());
    if let Err(err) = write_custom_dir(&state.config_file, if is_default { None } else { Some(target.as_path()) }) {
        rollback(&copied);
        return Err(err);
    }
    let old_files: Vec<PathBuf> = idx.entries.values().map(|e| old.join(&e.file)).collect();
    let old_idx = index_path(&old);
    *state.dir.lock().unwrap_or_else(|e| e.into_inner()) = target;
    drop(idx);
    // 迁移全部成功后才删旧目录里已搬走的文件，不动用户自己的其他文件
    for f in old_files {
        let _ = fs::remove_file(f);
    }
    let _ = fs::remove_file(old_idx);
    let _ = fs::remove_dir(&old);
    Ok(build_stats(&state))
}

/// 批量导出所选缓存：按「歌手 - 歌名.真实后缀」命名，重名自动补 (2)
#[tauri::command]
fn cache_export(
    state: State<'_, CacheState>,
    keys: Vec<String>,
    dir: String,
) -> Result<Vec<String>, String> {
    let target = PathBuf::from(dir.trim().trim_matches('"').trim());
    if !target.is_absolute() {
        return Err("请选择导出目录".into());
    }
    fs::create_dir_all(&target).map_err(|e| format!("无法创建导出目录：{}", e))?;
    let idx = state.index.lock().unwrap_or_else(|e| e.into_inner());
    let base = dir_of(&state);
    let mut out = Vec::new();
    for key in keys {
        let Some(e) = idx.entries.get(&key) else { continue; };
        let Ok(bytes) = fs::read(base.join(&e.file)) else { continue; };
        let raw_ext = if e.ext.is_empty() {
            detect_ext(&bytes, "", "")
        } else {
            e.ext.clone()
        };
        let ext: String = raw_ext.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        let ext = if ext.is_empty() { "aud".to_string() } else { ext };
        let stem = if e.artist.trim().is_empty() {
            safe_name(&e.title)
        } else {
            format!("{} - {}", safe_name(&e.artist), safe_name(&e.title))
        };
        let mut name = format!("{}.{}", stem, ext);
        let mut n = 2;
        while target.join(&name).exists() && n < 100 {
            name = format!("{} ({}).{}", stem, n, ext);
            n += 1;
        }
        fs::write(target.join(&name), &bytes).map_err(|e| format!("导出失败：{}", e))?;
        out.push(name);
    }
    Ok(out)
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
            asset_name: String::new(),
            asset_url: String::new(),
            asset_size: 0,
            asset_sha256: String::new(),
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
        .take(6000)
        .collect();
    if latest.is_empty() {
        return Ok(UpdateInfo {
            current: current.clone(),
            latest: current,
            has_update: false,
            url,
            notes: String::new(),
            asset_name: String::new(),
            asset_url: String::new(),
            asset_size: 0,
            asset_sha256: String::new(),
        });
    }
    let mut has_update = ver_cmp(&latest, &current) > 0;
    let (asset_name, asset_url, asset_size, asset_sha256) = if has_update {
        pick_update_asset(&v)
    } else {
        (String::new(), String::new(), 0, String::new())
    };
    // 最新 Release 里没有本平台的安装包：说明该平台这一版没有改动、直接沿用旧包（发版工作流会跳过无改动的平台），
    // 对本平台不算有更新；等下次真正出了本平台的包再提示。
    if has_update && asset_url.is_empty() {
        has_update = false;
    }
    Ok(UpdateInfo {
        current,
        latest,
        has_update,
        url,
        notes,
        asset_name,
        asset_url,
        asset_size,
        asset_sha256,
    })
}

/* ---------------- 应用内更新：下载安装包 / 启动安装 ---------------- */

/// 安装包 SHA-256（小写十六进制），用于校验下载结果（含第三方加速镜像）
fn file_sha256(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = fs::File::open(path).map_err(|e| format!("无法读取安装包：{}", e))?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| format!("读取安装包失败：{}", e))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for b in h.finalize() {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    Ok(out)
}

/// 从单个地址把安装包流式写入临时文件（只写内容 / 发进度，不重命名）；失败时删掉临时文件
async fn stream_asset(
    app: &AppHandle,
    ustate: &UpdateState,
    url: &str,
    tmp: &Path,
) -> Result<u64, String> {
    let resp = ustate
        .http
        .get(url)
        .header("User-Agent", "Ausic-Desktop")
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "连接下载服务器超时".to_string()
            } else {
                format!("连接下载服务器失败：{}", e)
            }
        })?;
    if !resp.status().is_success() {
        return Err(format!("下载失败：HTTP {}", resp.status().as_u16()));
    }
    if let Some(ct) = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        if ct.trim().to_ascii_lowercase().starts_with("text/html") {
            return Err("下载地址返回了网页而不是安装包".to_string());
        }
    }
    let total = resp.content_length().unwrap_or(0);
    // 磁盘余量检查：留 200MB
    if let Some(dir) = tmp.parent() {
        if let Ok(free) = fs2::available_space(dir) {
            if free < total.saturating_add(200 * 1024 * 1024) {
                return Err("磁盘剩余空间不足，无法下载更新".into());
            }
        }
    }
    let mut f = fs::File::create(tmp).map_err(|e| format!("无法写入下载文件：{}", e))?;
    let mut body = resp.bytes_stream();
    let mut done: u64 = 0;
    let mut last_emit: u64 = 0;
    loop {
        if ustate.cancel.load(Ordering::SeqCst) {
            drop(f);
            let _ = fs::remove_file(tmp);
            return Err("已取消下载".into());
        }
        match body.next().await {
            None => break,
            Some(Err(e)) => {
                drop(f);
                let _ = fs::remove_file(tmp);
                return Err(format!("下载中断：{}", e));
            }
            Some(Ok(chunk)) => {
                if let Err(e) = f.write_all(&chunk) {
                    drop(f);
                    let _ = fs::remove_file(tmp);
                    return Err(format!("写入失败：{}", e));
                }
                done += chunk.len() as u64;
                if done - last_emit >= 256 * 1024 || (total > 0 && done >= total) {
                    last_emit = done;
                    let _ = app.emit(
                        "update://progress",
                        serde_json::json!({ "downloaded": done, "total": total }),
                    );
                }
            }
        }
    }
    drop(f);
    if total > 0 && done < total {
        let _ = fs::remove_file(tmp);
        return Err("下载不完整".into());
    }
    Ok(done)
}

/// 更新安装包的保存目录：桌面 / Android 在 App 缓存目录；iOS 放在沙盒 Documents/updates，
/// 配合 Info.plist 的 UIFileSharingEnabled / LSSupportsOpeningDocumentsInPlace，下载完能在系统「文件」App 里看到（和浏览器下载一样）
fn updates_dir(app: &AppHandle) -> PathBuf {
    #[cfg(target_os = "ios")]
    {
        if let Ok(home) = std::env::var("HOME") {
            if !home.is_empty() {
                return PathBuf::from(home).join("Documents").join("updates");
            }
        }
    }
    app.path()
        .app_cache_dir()
        .map(|d| d.join("updates"))
        .unwrap_or_else(|_| std::env::temp_dir().join("ausic-updates"))
}

async fn download_update(
    app: &AppHandle,
    ustate: &UpdateState,
    url: &str,
    sha256: &str,
    mode: &str,
) -> Result<String, String> {
    if !url.starts_with("https://github.com/") {
        return Err("下载地址不合法".into());
    }
    let raw = url
        .split('?')
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("");
    let name: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .collect();
    if name.is_empty() || name.starts_with('.') {
        return Err("无法识别安装包文件名".into());
    }
    let dir = updates_dir(app);
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建下载目录：{}", e))?;
    // 清掉旧版本安装包，避免多个大文件堆积
    if let Ok(rd) = fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.is_file() && p.file_name().and_then(|s| s.to_str()) != Some(name.as_str()) {
                let _ = fs::remove_file(p);
            }
        }
    }
    let direct = mode == "direct";
    // 直链：只走 GitHub 原始地址；加速：按顺序尝试各加速镜像（某个挂了自动换下一个）
    let candidates: Vec<String> = if direct {
        vec![url.to_string()]
    } else {
        UPDATE_MIRRORS.iter().map(|m| format!("{}{}", m, url)).collect()
    };
    let dest = dir.join(&name);
    let tmp = dir.join(format!("{}.part", name));
    let mut done: u64 = 0;
    let mut ok = false;
    let mut last_err = String::new();
    for cand in &candidates {
        if ustate.cancel.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&tmp);
            return Err("已取消下载".into());
        }
        // 每次换线路前把进度归零，避免界面停在上一线路的旧进度
        let _ = app.emit(
            "update://progress",
            serde_json::json!({ "downloaded": 0, "total": 0 }),
        );
        match stream_asset(app, ustate, cand, &tmp).await {
            Ok(n) => {
                done = n;
                ok = true;
                break;
            }
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                if e == "已取消下载" {
                    return Err(e);
                }
                last_err = e;
            }
        }
    }
    if !ok {
        return Err(if direct {
            format!("{}（直链下载失败，可改用「加速下载」）", last_err)
        } else {
            format!("{}（加速通道均不可用，可改用「直链下载」）", last_err)
        });
    }
    // 校验安装包 SHA-256（下载可能经过第三方加速镜像，校验值来自 GitHub API）
    let want = sha256
        .trim()
        .strip_prefix("sha256:")
        .unwrap_or(sha256.trim())
        .to_ascii_lowercase();
    if want.len() == 64 && want.bytes().all(|b| b.is_ascii_hexdigit()) {
        match file_sha256(&tmp) {
            Ok(got) if got == want => {}
            Ok(_) => {
                let _ = fs::remove_file(&tmp);
                return Err("安装包校验失败（SHA-256 不一致），已丢弃；请换另一个下载通道重试".into());
            }
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(e);
            }
        }
    }
    if ustate.cancel.load(Ordering::SeqCst) {
        let _ = fs::remove_file(&tmp);
        return Err("已取消下载".into());
    }
    if let Err(e) = fs::rename(&tmp, &dest) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("保存安装包失败：{}", e));
    }
    let _ = app.emit(
        "update://progress",
        serde_json::json!({ "downloaded": done, "total": if done > 0 { done } else { 1 }, "done": true }),
    );
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
async fn update_download(
    app: AppHandle,
    ustate: State<'_, UpdateState>,
    url: String,
    sha256: Option<String>,
    mode: Option<String>,
) -> Result<String, String> {
    if ustate.downloading.swap(true, Ordering::SeqCst) {
        return Err("已有更新正在下载".into());
    }
    ustate.cancel.store(false, Ordering::SeqCst);
    let mode = if mode.as_deref() == Some("direct") { "direct" } else { "mirror" };
    let r = download_update(&app, &ustate, &url, sha256.as_deref().unwrap_or(""), mode).await;
    ustate.downloading.store(false, Ordering::SeqCst);
    r
}

#[tauri::command]
fn update_cancel(ustate: State<'_, UpdateState>) {
    ustate.cancel.store(true, Ordering::SeqCst);
}

/// 下载完成后启动安装：Windows 运行安装程序后退出自身；macOS 打开 dmg；Linux AppImage 自替换 / 其余打开所在文件夹；
/// Android 拉起系统安装界面后延迟退出自身（避免国产 ROM 安装器判定「应用正在运行」而拒绝安装）
#[tauri::command]
fn update_install(app: AppHandle, path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err("安装包不存在，请重新下载".into());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(&p)
            .spawn()
            .map_err(|e| format!("无法启动安装程序：{}", e))?;
        let h = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            h.exit(0);
        });
        return Ok(String::new());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        std::process::Command::new("open")
            .arg(&p)
            .spawn()
            .map_err(|e| format!("无法打开安装镜像：{}", e))?;
        return Ok("已打开 dmg 安装镜像，请把 Ausic 拖入「应用程序」完成更新".into());
    }
    #[cfg(target_os = "linux")]
    {
        let is_appimage = p
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase().ends_with(".appimage"))
            .unwrap_or(false);
        if is_appimage {
            if let Ok(cur) = std::env::current_exe() {
                fs::copy(&p, &cur).map_err(|e| format!("替换程序失败：{}", e))?;
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&cur, fs::Permissions::from_mode(0o755));
                }
                let _ = std::process::Command::new(&cur).spawn();
                let h = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(400));
                    h.exit(0);
                });
                return Ok(String::new());
            }
        }
        if let Some(dir) = p.parent() {
            let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
        }
        return Ok("安装包已保存，请用软件包管理器安装（deb / rpm）".into());
    }
    #[cfg(target_os = "android")]
    {
        let msg = android_install_apk(&p)?;
        if msg.starts_with("已打开系统安装界面") {
            // 拉起 PackageInstaller 后主动退出：部分国产 ROM 在自更新时若发现本应用仍在前台，
            // 会弹「应用正在运行」并直接阻止安装（甚至先强制结束进程）。延迟 600ms 等安装界面
            // 接过 Intent 再退，和 Windows 分支一致；need_permission 分支不退出，用户授权后回来再点。
            let h = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1000));
                h.exit(0);
            });
        }
        return Ok(msg);
    }
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        let _ = path;
        return Ok("IPA 已保存到 App 沙盒的 Documents/updates（文件 App → 我的 iPhone → Ausic）。若看不到（自签 / LiveContainer 等沙盒环境），点「存储到文件」自己选一个位置保存，再用 AltStore / SideStore / Sideloadly 等自签工具安装".into());
    }
}

/// iOS：把已下载的安装包交给系统「存储到文件」面板，由用户自己选保存位置（iCloud Drive / 我的 iPhone 下任意目录）。
/// 用于自签、LiveContainer 等沙盒环境里 App 自己的 Documents 在「文件」App 中看不到的情况；
/// 用移动方式导出（asCopy=false）：用户点「存储」后文件直接移走，App 沙盒里不留副本，不会日积月累占空间；
/// 用户取消面板时文件仍留在沙盒里，可再次点「存储到文件」重试。
#[tauri::command]
fn ios_share_file(app: AppHandle, path: String) -> Result<(), String> {
    #[cfg(target_os = "ios")]
    {
        use objc2::rc::Retained;
        use objc2::MainThreadMarker;
        use objc2_foundation::{NSArray, NSString, NSURL};
        use objc2_ui_kit::{UIApplication, UIDocumentPickerViewController, UIViewController};
        if !std::path::Path::new(&path).is_file() {
            return Err("安装包已导出或已不存在，如需再次导出请重新下载".into());
        }
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        app.run_on_main_thread(move || {
            let r = (|| -> Result<(), String> {
                let mtm = MainThreadMarker::new().ok_or_else(|| "当前不在主线程".to_string())?;
                let ns_path = NSString::from_str(&path);
                let url = NSURL::fileURLWithPath(&ns_path);
                let urls = NSArray::from_retained_slice(&[url]);
                // 移动而非复制：导出成功后 App 沙盒里不再保留这份 IPA
                let picker = UIDocumentPickerViewController::initForExportingURLs_asCopy(
                    mtm.alloc(),
                    &urls,
                    false,
                );
                let app = UIApplication::sharedApplication(mtm);
                #[allow(deprecated)] // windows() 在新 SDK 里标记弃用，但找当前 key window 仍然可靠且不依赖多场景 API
                let wins = app.windows();
                let mut top: Retained<UIViewController> = wins
                    .iter()
                    .find(|w| w.isKeyWindow())
                    .and_then(|w| w.rootViewController())
                    .or_else(|| wins.iter().next().and_then(|w| w.rootViewController()))
                    .ok_or_else(|| "找不到当前窗口，无法打开系统存储面板".to_string())?;
                // 取当前最上层的页面再弹面板，避免被已有的弹层挡住
                while let Some(next) = top.presentedViewController() {
                    top = next;
                }
                top.presentViewController_animated_completion(&picker, true, None);
                Ok(())
            })();
            let _ = tx.send(r);
        })
        .map_err(|e| format!("无法打开系统存储面板：{}", e))?;
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "打开系统存储面板超时".to_string())?
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, path);
        Err("仅 iOS 端支持「存储到文件」".into())
    }
}

/// Android：把下载好的 APK 交给系统自带的安装界面。
/// 安卓 7.0 起不能直接给路径，必须经 FileProvider 包成 content:// 再授予临时读权限，
/// 并声明 REQUEST_INSTALL_PACKAGES（详见 src-tauri/android/AusicInstall.java，由 CI 补进生成的安卓工程）。
#[cfg(target_os = "android")]
fn android_install_apk(p: &Path) -> Result<String, String> {
    use jni::objects::{JObject, JString, JValue};
    use jni::JavaVM;
    let path = p.to_string_lossy().to_string();
    let ctx = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(ctx.vm() as *mut jni::sys::JavaVM) }
        .map_err(|e| format!("无法连接 Android 运行时：{}", e))?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|e| format!("无法连接 Android 运行时：{}", e))?;
    let context = unsafe { JObject::from_raw(ctx.context() as jni::sys::jobject) };
    let jpath = env.new_string(&path).map_err(|e| e.to_string())?;
    let jpath_obj: JObject = jpath.into();
    let ret = env.call_static_method(
        "com/aunger/ausic/AusicInstall",
        "install",
        "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
        &[JValue::Object(&context), JValue::Object(&jpath_obj)],
    );
    let obj = match ret {
        Ok(v) => match v.l() {
            Ok(obj) if !obj.is_null() => obj,
            Ok(_) => {
                let _ = env.exception_clear();
                return Err("系统安装器返回空结果，请重试".into());
            }
            Err(e) => {
                // JNI 出错时 Java 侧可能仍挂起异常；不清掉的话 ART 在线程 detach 时会直接终止进程
                let _ = env.exception_clear();
                return Err(format!("系统安装器返回异常：{}", e));
            }
        },
        Err(e) => {
            // R8 若剥离了 AusicInstall.install，这里会抛 NoSuchMethodError；
            // 必须 exception_clear 后以普通错误返回，绝不能让挂起异常随线程 detach 冲垮进程。
            let _ = env.exception_clear();
            return Err(format!("无法调用系统安装器：{}", e));
        }
    };
    let jstr = JString::from(obj);
    let res: String = match env.get_string(&jstr) {
        Ok(s) => s.into(),
        Err(e) => {
            let _ = env.exception_clear();
            return Err(e.to_string());
        }
    };
    match res.as_str() {
        "ok" => Ok("已打开系统安装界面，按提示完成安装即可".into()),
        "need_permission" => {
            Ok("请先允许 Ausic「安装未知应用」，授权后回到这里再点「立即安装」".into())
        }
        other => Err(other.strip_prefix("err:").unwrap_or(other).to_string()),
    }
}

/// Android：读取系统状态栏高度（dp / WebView CSS px），供前端让出顶部安全区；
/// 非 Android 平台返回 0（iOS / 网页用 env(safe-area-inset-top)）。
#[tauri::command]
fn android_status_bar_height() -> i32 {
    #[cfg(target_os = "android")]
    {
        use jni::objects::{JObject, JValue};
        use jni::JavaVM;
        let ctx = ndk_context::android_context();
        let Ok(vm) = (unsafe { JavaVM::from_raw(ctx.vm() as *mut jni::sys::JavaVM) }) else {
            return 0;
        };
        let Ok(mut env) = vm.attach_current_thread() else {
            return 0;
        };
        let context = unsafe { JObject::from_raw(ctx.context() as jni::sys::jobject) };
        let ret = env.call_static_method(
            "com/aunger/ausic/AusicInstall",
            "statusBarHeight",
            "(Landroid/content/Context;)I",
            &[JValue::Object(&context)],
        );
        match ret {
            Ok(v) => v.i().unwrap_or(0),
            Err(_) => {
                let _ = env.exception_clear();
                0
            }
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        0
    }
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// 清掉客户端壳旧版本遗留的 WebView2 Service Worker 存储（仅 Windows）。
/// 路径与 Tauri 默认 WebView2 数据目录一致：`%LOCALAPPDATA%\<identifier>\EBWebView\Default\Service Worker`，
/// 其中标识符须与 tauri.conf.json 的 `identifier` 保持一致。只删 SW / CacheStorage，不动 localStorage 等数据。
#[cfg(windows)]
fn purge_stale_service_worker() {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let dir = PathBuf::from(local)
            .join("com.aunger.ausic")
            .join("EBWebView")
            .join("Default")
            .join("Service Worker");
        if dir.exists() {
            let _ = fs::remove_dir_all(&dir);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 早期版本在客户端壳里也注册过 Service Worker，WebView2 的旧配置会把页面导航交给 SW，
    // 而 SW 的 fetch 绕过 Tauri 资产拦截、真连到 127.0.0.1:80（本机 80 端口若有 nginx 等服务就会显示成它的页面）。
    // 现在壳里已不再注册 SW，这里在 WebView2 启动前清掉本应用的旧 SW 存储做自愈（只删缓存型数据，不动登录态/设置）。
    #[cfg(windows)]
    purge_stale_service_worker();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // 桌面窗口标题先带上版本号（前端加载后会按播放状态再刷新一次）
            #[cfg(desktop)]
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_title(&format!("Ausic Player v{}", app.package_info().version));
            }
            let default_dir = app
                .path()
                .app_cache_dir()
                .map(|d| d.join("audio-cache"))
                .unwrap_or_else(|_| std::env::temp_dir().join("ausic-audio-cache"));
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| default_dir.clone());
            let config_file = config_dir.join(DIR_CONFIG_FILE);
            let dir = read_custom_dir(&config_file).unwrap_or_else(|| default_dir.clone());
            let _ = fs::create_dir_all(&dir);
            let index = load_index(&dir);
            save_index(&dir, &index);
            let http = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(90))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());
            app.manage(CacheState {
                dir: Mutex::new(dir),
                config_file,
                default_dir,
                index: Mutex::new(index),
                http,
            });
            // 桌面壳：读取「关闭窗口时」偏好，并装好托盘与（Windows）任务栏缩略图按钮
            let close_file = config_dir.join("close-action.txt");
            let close_action = read_close_action(&close_file);
            app.manage(ShellState {
                close_action: Mutex::new(close_action),
                close_file,
                quitting: AtomicBool::new(false),
            });
            let update_http = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .read_timeout(Duration::from_secs(30))
                .timeout(Duration::from_secs(1800))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());
            app.manage(UpdateState {
                http: update_http,
                downloading: AtomicBool::new(false),
                cancel: AtomicBool::new(false),
            });
            #[cfg(desktop)]
            setup_tray(app)?;
            #[cfg(windows)]
            taskbar::setup(app.handle());
            #[cfg(windows)]
            smtc::setup(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let state = app.state::<ShellState>();
                if state.quitting.load(Ordering::SeqCst) {
                    return; // 已确认退出：放行
                }
                let action = state.close_action.lock().unwrap_or_else(|e| e.into_inner()).clone();
                #[cfg(debug_assertions)]
                eprintln!("[shell] CloseRequested action={}", action);
                match action.as_str() {
                    // 记住的选择：最小化到托盘（隐藏窗口继续播放）
                    "tray" => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    // 记住的选择：直接退出
                    "quit" => {
                        state.quitting.store(true, Ordering::SeqCst);
                        api.prevent_close();
                        app.exit(0);
                    }
                    // 未设置：拦下关闭，交给前端弹二次确认（最小化到托盘 / 退出程序 / 记住选择）
                    _ => {
                        api.prevent_close();
                        let _ = app.emit("shell://close-requested", ());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            pick_files,
            pick_folder,
            pick_dir,
            read_file_bytes,
            open_url,
            resolve_lossless,
            cache_stats,
            cache_get,
            cache_put,
            cache_remove,
            cache_clear,
            cache_set_limit,
            cache_set_enabled,
            cache_set_dir,
            cache_export,
            check_update,
            update_download,
            update_cancel,
            update_install,
            android_status_bar_height,
            ios_share_file,
            app_version,
            shell_state,
            shell_set_close_action,
            shell_hide_to_tray,
            shell_quit,
            shell_set_playing,
            shell_set_title,
            shell_set_media
        ])
        .run(tauri::generate_context!())
        .expect("error while running Ausic");
}
