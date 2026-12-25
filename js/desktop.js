/* desktop.js — Tauri 客户端桥接层
 * 纯网页 / 内嵌 Aunger OS 时 window.__TAURI_INTERNALS__ 不存在：AusicDesktop 与 AusicMobileUpdate 均为 null，
 * 所有客户端增强都不会启用，网页端行为与之前完全一致。
 * Android / iOS 壳里走原有响应式移动端布局、文件选择用系统自带文件选择器，不启用桌面专属的缓存落盘与原生对话框，
 * 但提供精简桥 AusicMobileUpdate（版本更新检测 / 打开下载页），让手机端设置里也有「版本更新」入口。 */
(function () {
  'use strict';
  const TI = window.__TAURI_INTERNALS__;
  const UA = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  const isMobileShell = /Android|iPhone|iPad|iPod/i.test(UA);
  if (!TI || typeof TI.invoke !== 'function') {
    window.AusicDesktop = null; window.AusicMobileUpdate = null; return;
  }
  const invoke = (cmd, args) => TI.invoke(cmd, args || {});
  if (isMobileShell) {
    const mob = {
      isMobile: true,
      version: '',
      /* 更新检测：成功返回 { current, latest, hasUpdate, url, notes }；失败返回 { error } */
      checkUpdate() {
        return invoke('check_update').catch((e) => ({ error: String((e && e.message) || e || '检查更新失败') }));
      },
      openUrl(url) {
        if (!url) return;
        invoke('open_url', { url }).catch((e) => { console.warn('[mobile] open_url', e); });
      },
      async init() {
        try { mob.version = String((await invoke('app_version')) || ''); } catch (e) { mob.version = ''; }
        return mob;
      },
    };
    window.AusicDesktop = null;
    window.AusicMobileUpdate = mob;
    return;
  }
  const toBytes = (r) => {
    if (!r) return null;
    if (r instanceof ArrayBuffer) return new Uint8Array(r);
    if (ArrayBuffer.isView(r)) return new Uint8Array(r.buffer, r.byteOffset, r.byteLength);
    if (Array.isArray(r)) return new Uint8Array(r);
    return null;
  };
  const api = {
    isDesktop: true,
    version: '',
    invoke,
    /* 原生文件 / 文件夹对话框：返回本机绝对路径数组（取消时为空数组） */
    async pickFiles(kind, multiple) {
      try { return (await invoke('pick_files', { kind: kind || 'audio', multiple: multiple !== false })) || []; }
      catch (e) { console.warn('[desktop] pick_files', e); return []; }
    },
    async pickFolder() {
      try { return (await invoke('pick_folder')) || []; }
      catch (e) { console.warn('[desktop] pick_folder', e); return []; }
    },
    async readFile(path) {
      const bytes = toBytes(await invoke('read_file_bytes', { path }));
      if (!bytes) throw new Error('读取文件失败');
      return bytes;
    },
    openUrl(url) {
      if (!url) return;
      invoke('open_url', { url }).catch((e) => { console.warn('[desktop] open_url', e); });
    },
    /* 离线缓存：命中返回 Uint8Array，未命中返回 null */
    async cacheGet(key) {
      try {
        const bytes = toBytes(await invoke('cache_get', { key }));
        return bytes && bytes.byteLength ? bytes : null;
      } catch (e) { console.warn('[desktop] cache_get', e); return null; }
    },
    /* 后台落盘：返回最新缓存统计；失败静默（不影响在线播放） */
    cachePut(key, url, title, artist) {
      return invoke('cache_put', { key, url, title: title || '', artist: artist || '' }).catch(() => null);
    },
    cacheStats() { return invoke('cache_stats').catch(() => null); },
    cacheRemove(key) { return invoke('cache_remove', { key }).catch(() => null); },
    cacheClear() { return invoke('cache_clear').catch(() => null); },
    cacheSetLimit(limit) { return invoke('cache_set_limit', { limit }).catch(() => null); },
    /* 更新检测：成功返回 { current, latest, hasUpdate, url, notes }；失败返回 { error } */
    checkUpdate() {
      return invoke('check_update').catch((e) => ({ error: String((e && e.message) || e || '检查更新失败') }));
    },
    async init() {
      try { api.version = String((await invoke('app_version')) || ''); } catch (e) { api.version = ''; }
      return api;
    },
  };
  window.AusicDesktop = api;
  window.AusicMobileUpdate = null;
})();
