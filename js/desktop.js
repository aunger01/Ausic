/* desktop.js — Tauri 客户端桥接层
 * 纯网页 / 内嵌 Aunger OS 时 window.__TAURI_INTERNALS__ 不存在：AusicDesktop 与 AusicMobileUpdate 均为 null，
 * 所有客户端增强都不会启用，网页端行为与之前完全一致。
 * Android / iOS 壳走响应式移动端布局、文件选择用系统自带选择器；离线缓存与桌面共用同一套 Rust 落盘，
 * 但不启用桌面专属的原生文件/目录对话框与自定义缓存目录（移动端缓存固定在 App 内部目录）。 */
(function () {
  'use strict';
  const TI = window.__TAURI_INTERNALS__;
  const UA = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  const isMobileShell = /Android|iPhone|iPad|iPod/i.test(UA);
  if (!TI || typeof TI.invoke !== 'function') {
    window.AusicDesktop = null; window.AusicMobileUpdate = null; return;
  }
  const invoke = (cmd, args) => TI.invoke(cmd, args || {});
  const toBytes = (r) => {
    if (!r) return null;
    if (r instanceof ArrayBuffer) return new Uint8Array(r);
    if (ArrayBuffer.isView(r)) return new Uint8Array(r.buffer, r.byteOffset, r.byteLength);
    if (Array.isArray(r)) return new Uint8Array(r);
    return null;
  };
  /* 桌面与手机壳共用的桥：离线缓存、版本更新、打开外链 */
  const api = {
    isDesktop: !isMobileShell,
    isMobile: isMobileShell,
    version: '',
    invoke,
    openUrl(url) {
      if (!url) return;
      invoke('open_url', { url }).catch((e) => { console.warn('[client] open_url', e); });
    },
    /* 离线缓存：命中返回 Uint8Array，未命中返回 null */
    async cacheGet(key) {
      try {
        const bytes = toBytes(await invoke('cache_get', { key }));
        return bytes && bytes.byteLength ? bytes : null;
      } catch (e) { console.warn('[client] cache_get', e); return null; }
    },
    /* 后台落盘：返回最新缓存统计；失败静默（不影响在线播放） */
    cachePut(key, url, title, artist) {
      return invoke('cache_put', { key, url, title: title || '', artist: artist || '' }).catch(() => null);
    },
    cacheStats() { return invoke('cache_stats').catch(() => null); },
    cacheRemove(key) { return invoke('cache_remove', { key }).catch(() => null); },
    cacheClear() { return invoke('cache_clear').catch(() => null); },
    cacheSetLimit(limit) { return invoke('cache_set_limit', { limit }).catch(() => null); },
    cacheSetEnabled(enabled) { return invoke('cache_set_enabled', { enabled: !!enabled }).catch(() => null); },
    /* 更新检测：成功返回 { current, latest, hasUpdate, url, notes, assetName, assetUrl, assetSize }；失败返回 { error } */
    checkUpdate() {
      return invoke('check_update').catch((e) => ({ error: String((e && e.message) || e || '检查更新失败') }));
    },
    /* 应用内更新：流式下载安装包（进度走 update://progress 事件）；mode = 'mirror' 加速下载 / 'direct' 直链下载，sha256 用于下载后校验；成功返回保存路径字符串，失败返回 { error } */
    updateDownload(url, sha256, mode) {
      return invoke('update_download', {
        url,
        sha256: String(sha256 || ''),
        mode: mode === 'direct' ? 'direct' : 'mirror',
      }).catch((e) => ({ error: String((e && e.message) || e || '下载失败') }));
    },
    updateCancel() { return invoke('update_cancel').catch(() => {}); },
    /* 启动安装：成功返回提示文案（空串表示已启动安装器并即将退出）；失败返回 { error } */
    updateInstall(path) {
      return invoke('update_install', { path }).catch((e) => ({ error: String((e && e.message) || e || '无法启动安装') }));
    },
    /* iOS：把下载好的安装包交给系统「存储到文件」面板，自己选位置保存；成功返回 undefined，失败返回 { error } */
    iosShareFile(path) {
      return invoke('ios_share_file', { path: String(path || '') }).catch((e) => ({ error: String((e && e.message) || e || '无法打开系统存储面板') }));
    },
    /* 监听壳事件（桌面与手机壳共用）：走 Tauri 原生事件通道，回调只收 payload */
    on(event, cb) {
      try {
        const handler = TI.transformCallback((e) => { try { cb(e && e.payload); } catch (err) { console.warn('[shell] event ' + event, err); } });
        return invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler }).catch(() => null);
      } catch (e) { console.warn('[shell] listen ' + event, e); return Promise.resolve(null); }
    },
    async init() {
      try { api.version = String((await invoke('app_version')) || ''); } catch (e) { api.version = ''; }
      return api;
    },
  };
  if (!isMobileShell) {
    /* 原生文件 / 文件夹对话框与自定义缓存目录：仅桌面客户端 */
    api.pickFiles = async (kind, multiple) => {
      try { return (await invoke('pick_files', { kind: kind || 'audio', multiple: multiple !== false })) || []; }
      catch (e) { console.warn('[desktop] pick_files', e); return []; }
    };
    api.pickFolder = async () => {
      try { return (await invoke('pick_folder')) || []; }
      catch (e) { console.warn('[desktop] pick_folder', e); return []; }
    };
    api.readFile = async (path) => {
      const bytes = toBytes(await invoke('read_file_bytes', { path }));
      if (!bytes) throw new Error('读取文件失败');
      return bytes;
    };
    api.pickDir = async () => {
      try { return (await invoke('pick_dir')) || null; }
      catch (e) { console.warn('[desktop] pick_dir', e); return null; }
    };
    api.cacheSetDir = (path) => invoke('cache_set_dir', { path: path || '' }).catch((e) => ({ error: String((e && e.message) || e) }));
    api.cacheExport = (keys, dir) => invoke('cache_export', { keys, dir }).catch((e) => ({ error: String((e && e.message) || e) }));
    /* 原生无损取链：仅桌面端；Rust 侧携带 jfjt 要求的 Referer，返回 { url, ext, size, quality, source } */
    api.resolveLossless = (source, id) => invoke('resolve_lossless', { source: String(source || ''), id: String(id || '') });
    /* 桌面壳：关闭窗口拦截 / 托盘 / 任务栏缩略图按钮（后端发来 shell://close-requested 与 shell://action 事件） */
    api.shellState = () => invoke('shell_state').catch(() => null);
    api.shellSetCloseAction = (action) => invoke('shell_set_close_action', { action: String(action || 'ask') }).catch((e) => ({ error: String((e && e.message) || e) }));
    api.shellHide = () => invoke('shell_hide_to_tray').catch(() => {});
    api.shellQuit = () => invoke('shell_quit').catch(() => {});
    api.shellSetPlaying = (playing) => { invoke('shell_set_playing', { playing: !!playing }).catch(() => {}); };
    /* 桌面窗口标题（带版本号）；网页端 / 手机壳无窗口标题，不启用 */
    api.shellSetTitle = (title) => { invoke('shell_set_title', { title: String(title || '') }).catch(() => {}); };
    /* 系统媒体控制（Windows SMTC）：歌名 / 歌手 / 专辑 / 封面 URL / 播放状态 / 时长与进度（秒） */
    api.shellSetMedia = (info) => { invoke('shell_set_media', { info: info || {} }).catch(() => {}); };
  }
  /* Android：读取系统状态栏高度（dp/CSS px），写入 --android-status-h 供 .win / .npv-top 让位；
     首帧先用 index.html 从 localStorage 恢复的缓存值，避免顶部按钮被状态栏盖住或首帧跳动。 */
  if (isMobileShell && /Android/i.test(UA)) {
    api.androidStatusBarHeight = () => invoke('android_status_bar_height').catch(() => 0);
    Promise.resolve(api.androidStatusBarHeight()).then((h) => {
      const px = Math.max(16, Math.min(64, Math.round(Number(h) || 0)));
      if (!px) return;
      document.documentElement.style.setProperty('--android-status-h', px + 'px');
      try { localStorage.setItem('aunger-music:v1:androidStatusBarH', String(px)); } catch (e) {}
    });
  }
  window.AusicDesktop = api;
  window.AusicMobileUpdate = api;
})();
