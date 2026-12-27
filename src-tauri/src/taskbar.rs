// Windows 专属：任务栏缩略图工具栏（ITaskbarList3）
// 鼠标悬浮任务栏图标时出现的缩略预览里，底部挂「上一首 / 播放暂停 / 下一首」三颗按钮。
// 图标用代码现画（4x4 超采样抗锯齿的白色或深色矢量字形），不依赖外部资源文件；按钮随播放状态切换播放/暂停图标。
// 点击按钮由窗口子类化拦截 WM_COMMAND（THBN_CLICKED）拿到，再通过 `shell://action` 事件通知前端走现有播放逻辑。
use std::ffi::c_void;
use std::mem::size_of;
use std::ptr;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};
use windows::core::{w, BOOL};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HGDIOBJ,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::UI::Shell::{
    ITaskbarList3, TaskbarList, THUMBBUTTON, THUMBBUTTONFLAGS, THUMBBUTTONMASK, THBF_ENABLED,
    THB_FLAGS, THB_ICON, THB_TOOLTIP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, CreateIconIndirect, DefWindowProcW, DestroyIcon, GetSystemMetrics,
    SetWindowLongPtrW, GWLP_WNDPROC, HICON, ICONINFO, SM_CXSMICON, WNDPROC,
};

const BTN_PREV: u32 = 1;
const BTN_PLAYPAUSE: u32 = 2;
const BTN_NEXT: u32 = 3;
const WM_COMMAND: u32 = 0x0111;
const THBN_CLICKED: u16 = 0x1800;

static APP: OnceLock<AppHandle> = OnceLock::new();
static TX: OnceLock<Mutex<Option<Sender<bool>>>> = OnceLock::new();
static PREV_PROC: AtomicIsize = AtomicIsize::new(0);

/// 应用启动后调用一次：起一个专属线程持有 COM 对象与图标句柄（全部在同一个 STA 线程里，跨线程免封送）
pub fn setup(app: &AppHandle) {
    let _ = APP.set(app.clone());
    if TX.get().is_some() {
        return;
    }
    let (tx, rx) = mpsc::channel::<bool>();
    let _ = TX.set(Mutex::new(Some(tx)));
    let Some(win) = app.get_webview_window("main") else { return };
    let Ok(hwnd) = win.hwnd() else { return };
    let raw = hwnd.0 as isize;
    let _ = thread::Builder::new()
        .name("ausic-taskbar".into())
        .spawn(move || unsafe { worker(raw, rx) });
}

/// 播放状态变化时由前端命令调用（只发一条消息，不阻塞调用方线程）
pub fn set_playing(playing: bool) {
    if let Some(m) = TX.get() {
        if let Ok(g) = m.lock() {
            if let Some(tx) = g.as_ref() {
                let _ = tx.send(playing);
            }
        }
    }
}

unsafe fn worker(raw: isize, rx: mpsc::Receiver<bool>) {
    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    let hwnd = HWND(raw as *mut c_void);
    let taskbar: ITaskbarList3 = match CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER) {
        Ok(t) => t,
        Err(_) => return,
    };
    if taskbar.HrInit().is_err() {
        return;
    }
    let size = {
        let s = GetSystemMetrics(SM_CXSMICON);
        if (16..=64).contains(&s) { s } else { 16 }
    };
    // 浅色主题用深色字形、深色主题用白色字形，保证在缩略图浮层的底色上都看得清
    let shade: u32 = if apps_use_light_theme() { 0x1f } else { 0xff };
    let (icon_prev, icon_next, mut icon_pp) = match (
        make_icon(Glyph::Prev, size, shade),
        make_icon(Glyph::Next, size, shade),
        make_icon(Glyph::Play, size, shade),
    ) {
        (Some(a), Some(b), Some(c)) => (a, b, c),
        _ => return,
    };

    // 任务栏按钮可能比窗口晚一步就绪：失败就隔 250ms 重试，最多约 10 秒
    let mut added = false;
    for _ in 0..40 {
        let btns = [
            button(BTN_PREV, icon_prev, "上一首"),
            button(BTN_PLAYPAUSE, icon_pp, "播放"),
            button(BTN_NEXT, icon_next, "下一首"),
        ];
        if taskbar.ThumbBarAddButtons(hwnd, &btns).is_ok() {
            added = true;
            break;
        }
        thread::sleep(Duration::from_millis(250));
    }
    if !added {
        #[cfg(debug_assertions)]
        eprintln!("[taskbar] ThumbBarAddButtons failed after retries");
        return;
    }
    #[cfg(debug_assertions)]
    eprintln!("[taskbar] buttons added: size={} light_theme={}", size, shade != 0xff);

    // 加好按钮后再接管窗口过程：只拦三颗按钮的 THBN_CLICKED，其余消息原样交还给原窗口过程
    let prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, sub_proc as *const () as isize);
    if prev != 0 {
        PREV_PROC.store(prev, Ordering::SeqCst);
    }

    while let Ok(first) = rx.recv() {
        // 合并短时间内连续的状态变化，只按最终状态更新一次
        let mut playing = first;
        while let Ok(p) = rx.try_recv() {
            playing = p;
        }
        let glyph = if playing { Glyph::Pause } else { Glyph::Play };
        let Some(fresh) = make_icon(glyph, size, shade) else { continue };
        let btn = button(BTN_PLAYPAUSE, fresh, if playing { "暂停" } else { "播放" });
        if taskbar.ThumbBarUpdateButtons(hwnd, &[btn]).is_ok() {
            #[cfg(debug_assertions)]
            eprintln!("[taskbar] playing={}", playing);
            let old = std::mem::replace(&mut icon_pp, fresh);
            let _ = DestroyIcon(old);
        } else {
            let _ = DestroyIcon(fresh);
        }
    }
}

unsafe extern "system" fn sub_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if msg == WM_COMMAND {
        let id = (wparam.0 & 0xFFFF) as u32;
        let code = ((wparam.0 >> 16) & 0xFFFF) as u16;
        if code == THBN_CLICKED {
            let act = match id {
                BTN_PREV => Some("prev"),
                BTN_PLAYPAUSE => Some("playpause"),
                BTN_NEXT => Some("next"),
                _ => None,
            };
            if let Some(act) = act {
                #[cfg(debug_assertions)]
                eprintln!("[taskbar] click {}", act);
                if let Some(app) = APP.get() {
                    let _ = app.emit("shell://action", act);
                }
                return LRESULT(0);
            }
        }
    }
    let prev = PREV_PROC.load(Ordering::SeqCst);
    if prev != 0 {
        let f: WNDPROC = std::mem::transmute(prev);
        return CallWindowProcW(f, hwnd, msg, wparam, lparam);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn button(id: u32, icon: HICON, tip: &str) -> THUMBBUTTON {
    THUMBBUTTON {
        dwMask: THUMBBUTTONMASK(THB_ICON.0 | THB_TOOLTIP.0 | THB_FLAGS.0),
        iId: id,
        iBitmap: 0,
        hIcon: icon,
        szTip: tip16(tip),
        dwFlags: THUMBBUTTONFLAGS(THBF_ENABLED.0),
    }
}

fn tip16(s: &str) -> [u16; 260] {
    let mut out = [0u16; 260];
    for (i, c) in s.encode_utf16().take(259).enumerate() {
        out[i] = c;
    }
    out
}

/// 读注册表判断系统应用主题是否为浅色（AppsUseLightTheme=1）；读不到按深色处理（白图标更通用）
fn apps_use_light_theme() -> bool {
    let mut val: u32 = 0;
    let mut sz: u32 = size_of::<u32>() as u32;
    let r = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut val as *mut u32 as *mut c_void),
            Some(&mut sz),
        )
    };
    r.0 == 0 && val != 0
}

#[derive(Clone, Copy)]
enum Glyph {
    Prev,
    Play,
    Pause,
    Next,
}

/// 归一化坐标（0..1，y 向下）下的字形覆盖判断
fn inside(g: Glyph, x: f32, y: f32) -> bool {
    match g {
        Glyph::Play => tri(x, y, (0.30, 0.14), (0.30, 0.86), (0.86, 0.50)),
        Glyph::Pause => {
            ((0.25..=0.43).contains(&x) && (0.15..=0.85).contains(&y))
                || ((0.57..=0.75).contains(&x) && (0.15..=0.85).contains(&y))
        }
        Glyph::Prev => {
            ((0.16..=0.30).contains(&x) && (0.20..=0.80).contains(&y))
                || tri(x, y, (0.82, 0.16), (0.82, 0.84), (0.34, 0.50))
        }
        Glyph::Next => {
            ((0.70..=0.84).contains(&x) && (0.20..=0.80).contains(&y))
                || tri(x, y, (0.18, 0.16), (0.18, 0.84), (0.66, 0.50))
        }
    }
}

fn edge(ax: f32, ay: f32, bx: f32, by: f32, px: f32, py: f32) -> f32 {
    (px - ax) * (by - ay) - (py - ay) * (bx - ax)
}

fn tri(px: f32, py: f32, a: (f32, f32), b: (f32, f32), c: (f32, f32)) -> bool {
    let d1 = edge(a.0, a.1, b.0, b.1, px, py);
    let d2 = edge(b.0, b.1, c.0, c.1, px, py);
    let d3 = edge(c.0, c.1, a.0, a.1, px, py);
    let neg = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
    let pos = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;
    !(neg && pos)
}

/// 画一枚 32 位 ARGB 图标并转成 HICON：每像素 4x4 采样算覆盖率当 alpha，颜色用 `shade`（0..255 灰阶）
fn make_icon(glyph: Glyph, size: i32, shade: u32) -> Option<HICON> {
    let w = size as usize;
    let h = size as usize;
    let mut bmi = BITMAPINFO::default();
    bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = size;
    bmi.bmiHeader.biHeight = -size; // 负数 = 自上而下
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB.0;
    let mut bits: *mut c_void = ptr::null_mut();
    let hbmp = unsafe { CreateDIBSection(None, &bmi, DIB_RGB_COLORS, &mut bits, None, 0) }.ok()?;
    if bits.is_null() {
        unsafe {
            let _ = DeleteObject(HGDIOBJ(hbmp.0));
        }
        return None;
    }
    let px = bits as *mut u8;
    let stride_mask = ((w + 15) / 16) * 2; // 1bpp 位图每行按 16 位（2 字节）对齐
    let mut mask = vec![0u8; stride_mask * h];
    for y in 0..h {
        for x in 0..w {
            let mut cov = 0u32;
            for sy in 0..4 {
                for sx in 0..4 {
                    let fx = (x as f32 + (sx as f32 + 0.5) / 4.0) / w as f32;
                    let fy = (y as f32 + (sy as f32 + 0.5) / 4.0) / h as f32;
                    if inside(glyph, fx, fy) {
                        cov += 1;
                    }
                }
            }
            if cov == 0 {
                // AND 掩码置 1 = 全透明
                mask[y * stride_mask + x / 8] |= 1 << (x % 8);
                continue;
            }
            let a = cov * 255 / 16;
            let v = (a * shade + 127) / 255; // 预乘 alpha
            let idx = (y * w + x) * 4;
            unsafe {
                *px.add(idx) = v as u8; // B
                *px.add(idx + 1) = v as u8; // G
                *px.add(idx + 2) = v as u8; // R
                *px.add(idx + 3) = a as u8; // A
            }
        }
    }
    let hbm_mask = unsafe { CreateBitmap(size, size, 1, 1, Some(mask.as_ptr() as *const c_void)) };
    let info = ICONINFO {
        fIcon: BOOL(1),
        xHotspot: 0,
        yHotspot: 0,
        hbmMask: hbm_mask,
        hbmColor: hbmp,
    };
    let hicon = unsafe { CreateIconIndirect(&info) }.ok();
    unsafe {
        let _ = DeleteObject(HGDIOBJ(hbm_mask.0));
        let _ = DeleteObject(HGDIOBJ(hbmp.0));
    }
    hicon
}
