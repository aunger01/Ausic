// Windows 专属：系统媒体传输控件（SMTC，System Media Transport Controls）
// 作用：让 Windows 音量键弹出的媒体卡片 / 操作中心媒体卡 / 锁屏显示「歌名 · 歌手 · 封面 + 上一首 / 播放暂停 / 下一首」，
// 并让键盘媒体键、蓝牙耳机按键在应用位于后台时也能控制 Ausic。
// 实现：桌面 Win32 应用走 ISystemMediaTransportControlsInterop::GetForWindow(hwnd) 拿控件（不是 UWP 的 GetForCurrentView）。
// 控件与事件都在专属 STA 线程里创建，线程循环里泵消息并定时取前端推来的最新状态；
// 系统按下按钮时通过 `shell://action` 事件通知前端走现有播放逻辑（prev / next / playpause）。
use std::ffi::c_void;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};
use windows::core::{factory, HSTRING};
use windows::Foundation::{TimeSpan, TypedEventHandler, Uri};
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, SystemMediaTransportControls,
    SystemMediaTransportControlsButton, SystemMediaTransportControlsButtonPressedEventArgs,
    SystemMediaTransportControlsTimelineProperties,
};
use windows::Storage::Streams::RandomAccessStreamReference;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, PeekMessageW, MSG, PM_REMOVE,
};

use crate::MediaInfo;

static APP: OnceLock<AppHandle> = OnceLock::new();
static TX: OnceLock<Mutex<Option<Sender<MediaInfo>>>> = OnceLock::new();

/// 应用启动后调用一次：起专属线程创建 SMTC 并挂按钮回调
pub fn setup(app: &AppHandle) {
    let _ = APP.set(app.clone());
    if TX.get().is_some() {
        return;
    }
    let (tx, rx) = mpsc::channel::<MediaInfo>();
    let _ = TX.set(Mutex::new(Some(tx)));
    let Some(win) = app.get_webview_window("main") else { return };
    let Ok(hwnd) = win.hwnd() else { return };
    let raw = hwnd.0 as isize;
    let _ = thread::Builder::new()
        .name("ausic-smtc".into())
        .spawn(move || unsafe { worker(raw, rx) });
}

/// 前端推送最新播放信息（歌名 / 歌手 / 封面 / 播放状态 / 进度）；只发消息，不阻塞调用方
pub fn update(info: MediaInfo) {
    if let Some(m) = TX.get() {
        if let Ok(g) = m.lock() {
            if let Some(tx) = g.as_ref() {
                let _ = tx.send(info);
            }
        }
    }
}

fn dbg_log(msg: &str) {
    #[cfg(debug_assertions)]
    eprintln!("[smtc] {}", msg);
    #[cfg(not(debug_assertions))]
    let _ = msg;
}

unsafe fn worker(raw: isize, rx: Receiver<MediaInfo>) {
    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    let hwnd = HWND(raw as *mut c_void);
    let Ok(interop) =
        factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()
    else {
        dbg_log("activation factory unavailable");
        return;
    };
    let smtc: SystemMediaTransportControls = match interop.GetForWindow(hwnd) {
        Ok(s) => s,
        Err(e) => {
            dbg_log(&format!("GetForWindow failed: {}", e.code()));
            return;
        }
    };
    // 只开 播放 / 暂停 / 上一首 / 下一首；停止、快进、快退不提供
    let _ = smtc.SetIsEnabled(true);
    let _ = smtc.SetIsPlayEnabled(true);
    let _ = smtc.SetIsPauseEnabled(true);
    let _ = smtc.SetIsPreviousEnabled(true);
    let _ = smtc.SetIsNextEnabled(true);
    let _ = smtc.SetIsStopEnabled(false);
    let _ = smtc.SetIsFastForwardEnabled(false);
    let _ = smtc.SetIsRewindEnabled(false);

    // 系统媒体键 / 媒体卡片上的按钮 → 通知前端（与托盘、任务栏缩略图按钮共用同一条通道）
    let handler = TypedEventHandler::<
        SystemMediaTransportControls,
        SystemMediaTransportControlsButtonPressedEventArgs,
    >::new(move |_sender, args| {
        let Ok(a) = args.ok() else { return Ok(()) };
        let btn = a.Button()?;
        let act = if btn == SystemMediaTransportControlsButton::Play
            || btn == SystemMediaTransportControlsButton::Pause
        {
            "playpause"
        } else if btn == SystemMediaTransportControlsButton::Next {
            "next"
        } else if btn == SystemMediaTransportControlsButton::Previous {
            "prev"
        } else {
            ""
        };
        if !act.is_empty() {
            dbg_log(&format!("button {}", act));
            if let Some(app) = APP.get() {
                let _ = app.emit("shell://action", act);
            }
        }
        Ok(())
    });
    if let Err(e) = smtc.ButtonPressed(&handler) {
        dbg_log(&format!("ButtonPressed failed: {}", e.code()));
    }
    dbg_log("ready");

    loop {
        // 泵一下线程消息队列（STA 上的 WinRT 回调依赖消息派发）
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = DispatchMessageW(&msg);
        }
        match rx.recv_timeout(Duration::from_millis(40)) {
            Ok(first) => {
                // 合并排队中的连续状态，只按最新一条更新系统卡片
                let mut latest = first;
                while let Ok(n) = rx.try_recv() {
                    latest = n;
                }
                apply(&smtc, &latest);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    let _ = smtc.SetIsEnabled(false);
}

unsafe fn apply(smtc: &SystemMediaTransportControls, info: &MediaInfo) {
    #[cfg(debug_assertions)]
    dbg_log(&format!("apply playing={} title={} dur={} pos={}", info.playing, info.title, info.duration, info.position));
    if let Ok(upd) = smtc.DisplayUpdater() {
        // 先整体清掉上一首的标题 / 封面，再填这一首；每次切歌或进度变化都重建一遍最简单可靠
        let _ = upd.ClearAll();
        let _ = upd.SetType(MediaPlaybackType::Music);
        if let Ok(mp) = upd.MusicProperties() {
            let _ = mp.SetTitle(&HSTRING::from(info.title.as_str()));
            let _ = mp.SetArtist(&HSTRING::from(info.artist.as_str()));
            if !info.album.is_empty() {
                let _ = mp.SetAlbumTitle(&HSTRING::from(info.album.as_str()));
            }
        }
        // 封面交给系统按 URL 自取（只认 http/https；取不到时系统卡片显示默认音符图标，不影响其它信息）
        let cover = info.cover.as_str();
        if cover.starts_with("https://") || cover.starts_with("http://") {
            if let Ok(uri) = Uri::CreateUri(&HSTRING::from(cover)) {
                if let Ok(thumb) = RandomAccessStreamReference::CreateFromUri(&uri) {
                    let _ = upd.SetThumbnail(&thumb);
                }
            }
        }
        let _ = upd.Update();
    }

    let status = if info.playing {
        MediaPlaybackStatus::Playing
    } else {
        MediaPlaybackStatus::Paused
    };
    let _ = smtc.SetPlaybackStatus(status);

    // 进度：单位 100 纳秒；系统在 Playing 状态下会按这个时间线自行推算当前位置
    if let Ok(tl) = SystemMediaTransportControlsTimelineProperties::new() {
        let dur = if info.duration.is_finite() && info.duration > 0.0 {
            info.duration
        } else {
            0.0
        };
        let pos = if info.position.is_finite() {
            info.position.clamp(0.0, dur.max(0.0))
        } else {
            0.0
        };
        let to_ticks = |s: f64| -> i64 { (s * 10_000_000.0).round() as i64 };
        let _ = tl.SetStartTime(TimeSpan { Duration: 0 });
        let _ = tl.SetMinSeekTime(TimeSpan { Duration: 0 });
        let _ = tl.SetMaxSeekTime(TimeSpan { Duration: to_ticks(dur) });
        let _ = tl.SetEndTime(TimeSpan { Duration: to_ticks(dur) });
        let _ = tl.SetPosition(TimeSpan { Duration: to_ticks(pos) });
        let _ = smtc.UpdateTimelineProperties(&tl);
    }
}
