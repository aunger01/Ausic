/* app.js — Ausic Player（Aunger Music · 纯静态，无后端）
 * 四条路：① 在线搜索播放（网易云 / QQ 音乐） ② 自定义音源（Meting 服务 + 洛雪脚本 + 直链）
 *         ③ 本地音乐 ④ 电台直播（见 js/radio.js，复用同一播放引擎）
 */
(function () {
  'use strict';

  const { BUILTIN, ORDER, metingProvider, parsePlaylistLink, fetchPlaylist, helpers: H } = MusicProviders;
  const { idb, ls } = MusicStore;
  // Tauri 桌面壳桥接（js/desktop.js）：纯网页 / Aunger OS 内嵌时为 null，桌面增强一律不启用
  const DK = window.AusicDesktop || null;               // 桌面壳桥（原生对话框 / 离线缓存 / 更新检测）
  const MU = window.AusicMobileUpdate || null;          // 手机壳精简桥（仅版本更新检测 / 打开下载页）
  const UPD = DK || MU;                                 // 统一更新检测入口（纯网页 / OS 内嵌均为 null）
  // 窗口标题：桌面端标题后带版本号（如 Ausic Player v0.4.0），网页端 / OS 内嵌保持原样
  const pageTitle = (t) => {
    const ver = DK && DK.isDesktop && UPD && UPD.version ? ' v' + UPD.version : '';
    return t ? `${t.title} - ${t.artist} · Ausic${ver}` : 'Ausic Player' + ver;
  };
  // 同时更新 document.title（网页 / OS 内嵌）与原生窗口标题（桌面壳 document.title 不会自动同步到窗口）
  const applyTitle = (t) => {
    const title = pageTitle(t);
    document.title = title;
    if (DK && DK.isDesktop && DK.shellSetTitle) DK.shellSetTitle(title);
  };
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escAttr = (s) => esc(s).replace(/\n/g, ' ');

  /* ============================================================
   * 图标（内联 SVG，单色，不用 emoji）
   * ============================================================ */
  const svg = (inner, attrs) => `<svg viewBox="0 0 24 24" ${attrs || 'fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"'}>${inner}</svg>`;
  const I = {
    note: svg('<path d="M9 17.5V6.2l10-2v11.3"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>'),
    search: svg('<circle cx="11" cy="11" r="6.6"/><path d="m20 20-3.7-3.7"/>'),
    folder: svg('<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.6l2 2.2h8A2.2 2.2 0 0 1 21 9.4v7.4a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 16.8z"/>', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"'),
    heart: svg('<path d="M12 20.2s-7.4-4.4-9.4-9.1C1.2 7.7 3.4 4.5 6.8 4.5c2 0 3.7 1.1 5.2 3 1.5-1.9 3.2-3 5.2-3 3.4 0 5.6 3.2 4.2 6.6-2 4.7-9.4 9.1-9.4 9.1Z"/>', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"'),
    heartFill: svg('<path d="M12 20.2s-7.4-4.4-9.4-9.1C1.2 7.7 3.4 4.5 6.8 4.5c2 0 3.7 1.1 5.2 3 1.5-1.9 3.2-3 5.2-3 3.4 0 5.6 3.2 4.2 6.6-2 4.7-9.4 9.1-9.4 9.1Z"/>', 'fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"'),
    list: svg('<path d="M4 6.5h16M4 12h16M4 17.5h10"/>'),
    sliders: svg('<path d="M4 7h7M16 7h4M4 17h2M11 17h9"/><circle cx="13.5" cy="7" r="2.2"/><circle cx="8.5" cy="17" r="2.2"/>'),
    play: svg('<path d="M8 5.3v13.4a.7.7 0 0 0 1.1.6l10.4-6.7a.7.7 0 0 0 0-1.2L9.1 4.7A.7.7 0 0 0 8 5.3Z"/>', 'fill="currentColor"'),
    pause: svg('<rect x="6.6" y="5" width="3.8" height="14" rx="1.2"/><rect x="13.6" y="5" width="3.8" height="14" rx="1.2"/>', 'fill="currentColor"'),
    plus: svg('<path d="M12 5v14M5 12h14"/>', 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"'),
    x: svg('<path d="M6 6l12 12M18 6 6 18"/>', 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"'),
    check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 'fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"'),
    trash: svg('<path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/>', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"'),
    upload: svg('<path d="M12 15.5V4.5m0 0L7.6 8.9M12 4.5l4.4 4.4"/><path d="M4.5 15.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/>'),
    download: svg('<path d="M12 4.5v11m0 0-4.4-4.4M12 15.5l4.4-4.4"/><path d="M4.5 15.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/>'),
    clock: svg('<circle cx="12" cy="12" r="8.2"/><path d="M12 7.6V12l3 1.8"/>'),
    link: svg('<path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7l-1.3 1.3"/><path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.3-1.3"/>'),
    info: svg('<circle cx="12" cy="12" r="8.4"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".6" fill="currentColor"/>'),
    github: svg('<path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05a9.36 9.36 0 0 1 5 0c1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.93-2.35 4.8-4.58 5.05.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z"/>', 'fill="currentColor" stroke="none"'),
    external: svg('<path d="M7.5 16.5 16.5 7.5M9.5 7.5h7v7"/>'),
    radio: svg('<circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.8 4.8a10.2 10.2 0 0 0 0 14.4M19.2 4.8a10.2 10.2 0 0 1 0 14.4"/>'),
    bookmark: svg('<path d="M7.2 4.5h9.6a1.7 1.7 0 0 1 1.7 1.7v13.1L12 15.7l-6.5 3.6V6.2a1.7 1.7 0 0 1 1.7-1.7Z"/>', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"'),
    more: svg('<circle cx="5" cy="12" r="1.55" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.55" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.55" fill="currentColor" stroke="none"/>'),
    queue: svg('<path d="M4 6.5h16M4 12h16M4 17.5h7.4"/><circle cx="15.1" cy="17.4" r="2" fill="currentColor" stroke="none"/><path d="M17.1 17.4v-5.5l2.9-.8"/>'),
    trending: svg('<path d="M3.5 16.8 9.2 11l3.6 3.6 7.4-7.4"/><path d="M15.2 7.2h5v5"/>'),
    /* 音质（均衡器柱状） */
    quality: svg('<path d="M4 10.2v3.6M8 7.2v9.6M12 4.6v14.8M16 7.2v9.6M20 10.2v3.6"/>'),
    /* 音效（推子 / 均衡） */
    tune: svg('<path d="M4 7h6M14 7h6M4 12h3M11 12h9M4 17h9M17 17h3"/><circle cx="12" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="17" r="2"/>'),
    /* iconmonstr: car-4 */
    car: svg('<path d="M7 13.5c0-.828-.672-1.5-1.5-1.5s-1.5.672-1.5 1.5.672 1.5 1.5 1.5 1.5-.672 1.5-1.5zm9 1c0-.276-.224-.5-.5-.5h-7c-.276 0-.5.224-.5.5s.224.5.5.5h7c.276 0 .5-.224.5-.5zm4-1c0-.828-.672-1.5-1.5-1.5s-1.5.672-1.5 1.5.672 1.5 1.5 1.5 1.5-.672 1.5-1.5zm-17.298-6.5h-2.202c-.276 0-.5.224-.5.5v.511c0 .793.926.989 1.616.989l1.086-2zm19.318 3.168c-.761-1.413-1.699-3.17-2.684-4.812-.786-1.312-1.37-1.938-2.751-2.187-1.395-.25-2.681-.347-4.585-.347s-3.19.097-4.585.347c-1.381.248-1.965.875-2.751 2.187-.981 1.637-1.913 3.382-2.684 4.812-.687 1.273-.98 2.412-.98 3.806 0 1.318.42 2.415 1 3.817v2.209c0 .552.448 1 1 1h1.5c.552 0 1-.448 1-1v-1h13v1c0 .552.448 1 1 1h1.5c.552 0 1-.448 1-1v-2.209c.58-1.403 1-2.499 1-3.817 0-1.394-.293-2.533-.98-3.806zm-15.641-3.784c.67-1.117.852-1.149 1.39-1.246 1.268-.227 2.455-.316 4.231-.316s2.963.088 4.231.316c.538.097.72.129 1.39 1.246.408.681.81 1.388 1.195 2.081-1.456.22-4.02.535-6.816.535-3.048 0-5.517-.336-6.805-.555.382-.686.779-1.386 1.184-2.061zm11.595 10.616h-11.948c-1.671 0-3.026-1.354-3.026-3.026 0-1.641.506-2.421 1.184-3.678 1.041.205 3.967.704 7.816.704 3.481 0 6.561-.455 7.834-.672.664 1.231 1.166 2.01 1.166 3.646 0 1.672-1.355 3.026-3.026 3.026zm5.526-10c.276 0 .5.224.5.5v.511c0 .793-.926.989-1.616.989l-1.086-2h2.202z"/>', 'fill="currentColor"'),
  };
  const MODE_ICONS = {
    list: svg('<path d="m17 2.8 3.3 3.3L17 9.4"/><path d="M3.7 11V9.6A3.6 3.6 0 0 1 7.3 6h13"/><path d="m7 21.2-3.3-3.3L7 14.6"/><path d="M20.3 13v1.4a3.6 3.6 0 0 1-3.6 3.6H4"/>'),
    single: svg('<path d="m17 2.8 3.3 3.3L17 9.4"/><path d="M3.7 11V9.6A3.6 3.6 0 0 1 7.3 6h13"/><path d="m7 21.2-3.3-3.3L7 14.6"/><path d="M20.3 13v1.4a3.6 3.6 0 0 1-3.6 3.6H4"/><path d="M10.6 10.3 12.2 9.3v5.2" stroke-width="1.7"/>'),
    shuffle: svg('<path d="M2 18h3.4a4 4 0 0 0 3.3-1.8l5.6-8.4A4 4 0 0 1 17.6 6H22"/><path d="m18.5 2.5 3.5 3.5-3.5 3.5"/><path d="M2 6h3.4a4 4 0 0 1 3.3 1.8l.9 1.4"/><path d="m13.6 14.8.7 1a4 4 0 0 0 3.3 1.7H22"/><path d="m18.5 14 3.5 3.5-3.5 3.5"/>'),
  };
  const MODE_LABEL = { list: '列表循环', single: '单曲循环', shuffle: '随机播放' };
  const MODE_NEXT = { list: 'single', single: 'shuffle', shuffle: 'list' };

  /* ---- 外观主题：auto（跟随系统 / OS）/ light / dark，在「我的 → 设置」里切换 ---- */
  const THEMES = ['auto', 'light', 'dark'];
  const THEME_LABEL = { auto: '自动', light: '浅色', dark: '深色' };
  const THEME_ICONS = {
    auto: svg('<circle cx="12" cy="12" r="8.2"/><path d="M12 3.8v16.4a8.2 8.2 0 0 0 0-16.4Z" fill="currentColor" stroke="none"/>'),
    light: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.1M12 19.1v2.1M2.8 12h2.1M19.1 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M18.5 5.5 17 7M7 17l-1.5 1.5"/>'),
    dark: svg('<path d="M20.4 14.3A8.4 8.4 0 0 1 9.7 3.6a8.4 8.4 0 1 0 10.7 10.7Z"/>'),
  };
  function applyTheme(t, noSave) {
    if (THEMES.indexOf(t) < 0) t = 'auto';
    S.themeChoice = t;
    S.theme = t === 'auto' ? (S.osTheme || 'auto') : t;
    document.documentElement.dataset.theme = S.theme;
    document.documentElement.dataset.osTheme = t === 'auto' && S.osTheme ? '1' : '';
    $$('.theme-opt').forEach((b) => b.classList.toggle('on', b.dataset.themeOpt === t));
    if (!noSave) ls.set('theme', t);
  }
  // 内嵌在 Aunger OS 里：宿主以 #theme=dark|light 传入当前 OS 主题，之后变更走 postMessage（不落本地偏好）
  function hashTheme() {
    const m = /(?:^|[#&])theme=(dark|light)(?:&|$)/.exec(location.hash || '');
    return m ? m[1] : '';
  }
  /* ---- 主题色方案：clean（科技简洁 · 新 UI 内置配色）/ flat（清新简约 · 扁平版）/ classic（经典调色 · 原 UI + 6 主题色） ---- */
  const SKINS = [['clean', '科技简洁'], ['flat', '清新简约'], ['classic', '经典调色']];
  const SKIN_LABEL = { clean: '科技简洁', flat: '清新简约', classic: '经典调色' };
  const SKIN_V = '20261231-91';
  /* 样式表路由：经典调色用原版样式表；清新简约只在车载模式临时沿用经典调色的车载样式（进车载切过去、退出切回来） */
  function syncSkinCss() {
    const link = document.getElementById('skin-css');
    if (!link) return;
    const useClassic = S.skin === 'classic' || (S.skin === 'flat' && !!S.carOpen);
    link.href = (useClassic ? 'style-classic.css' : 'style.css') + '?v=' + SKIN_V;
  }
  function applySkin(id, noSave) {
    if (id === 'tech') id = 'clean'; // 兼容本地试验旧值
    if (!SKIN_LABEL[id]) id = 'clean';
    S.skin = id;
    document.documentElement.dataset.skin = id;
    syncSkinCss();
    if (!noSave) ls.set('skin', id);
  }
  /* ---- 主题色（仅音乐应用内）：默认橙色，与深浅模式自由组合 ---- */
  const ACCENTS = [
    ['orange', '橙色', '#ff7a45'],
    ['green', '青绿', '#22b286'],
    ['red', '绯红', '#e84c5c'],
    ['yellow', '琥珀', '#e8a830'],
    ['blue', '靛蓝', '#5676f6'],
    ['mono', '墨黑白', '#2c2a36'],
  ];
  function applyAccent(a, save) {
    if (!ACCENTS.some((x) => x[0] === a)) a = 'orange';
    S.accent = a;
    document.documentElement.dataset.accent = a;
    $$('.accent-opt').forEach((b) => b.classList.toggle('on', b.dataset.accentOpt === a));
    if (save !== false) ls.set('accent', a);
  }
  /* ---- 在线音质（仅音乐应用内）：标准 128k / 高品质 320k（默认，与现在的取链一致）/ 无损 FLAC ---- */
  const QUALITY_OPTS = [
    ['std', '标准', '128kbps MP3 · 最省流量'],
    ['high', '高品质', '320kbps MP3 · 默认，与现在的音质一致'],
    ['lossless', '无损', 'FLAC 无损 · 单曲约 20–60 MB，更吃流量与内存'],
  ];
  const QUALITY_LABEL = { std: '标准', high: '高品质', lossless: '无损' };
  const QUALITY_SHORT = { std: '标准 128k', high: '高品质 320k', lossless: '无损 FLAC' };
  function qualityTier() { const q = S.prefs && S.prefs.quality; return (q === 'std' || q === 'lossless') ? q : 'high'; }
  function qualityShort() { return QUALITY_SHORT[qualityTier()]; }
  function applyQuality(q, noSave) {
    if (q !== 'std' && q !== 'high' && q !== 'lossless') q = 'high';
    S.prefs.quality = q;
    if (!noSave) ls.set('prefs', S.prefs);
    $$('.quality-opt').forEach((b) => b.classList.toggle('on', b.dataset.qualityOpt === q));
  }
  function setQuality(q) {
    const before = qualityTier();
    applyQuality(q);
    if (qualityTier() === before) return;
    streamCache.clear(); prefetching.clear();   // 旧音质预取的直链作废，下一首按新档位重新取
    toast('音质：' + QUALITY_SHORT[qualityTier()] + '，下一首起生效');
    renderMain();
    if (S.current) prefetchNext();
    renderNpQuality();
  }

  /* 「正在播放」页的音质胶囊：显示当前档位，点开三档小菜单；车载模式不另设入口，直接跟随这里/设置里的选择生效 */
  const QUAL_SOURCES = { netease: 1, tencent: 1, kuwo: 1, meting: 1 };
  function npQualVisible(t) { return !!(t && !t.radio && !t._apiUrl && QUAL_SOURCES[t.source]); }
  function renderNpQuality() {
    const wrap = $('#npv-qual-wrap');
    if (!wrap) return;
    const t = S.current;
    if (!npQualVisible(t)) { closeQMenu(); wrap.hidden = true; return; }
    wrap.hidden = false;
    const cur = qualityTier();
    const txt = $('#npv-qual-txt');
    if (txt) txt.textContent = QUALITY_SHORT[cur];
    const btn = $('#npv-qual');
    if (btn) btn.title = '在线音质：' + QUALITY_SHORT[cur] + '，点按切换';
    const menu = $('#npv-qmenu');
    if (menu) {
      menu.innerHTML = '<div class="q-menu-h">在线音质</div><div class="quality-opts">' + QUALITY_OPTS.map(([id, name, sub]) =>
        `<button type="button" class="quality-opt ${cur === id ? 'on' : ''}" role="menuitemradio" aria-checked="${cur === id ? 'true' : 'false'}" data-act="set-quality" data-quality-opt="${id}"><span class="q-main"><b>${name}</b><span>${sub}</span></span><span class="q-radio" aria-hidden="true"></span></button>`).join('') + '</div>';
    }
  }
  function openQMenu() {
    const m = $('#npv-qmenu'), b = $('#npv-qual');
    if (!m) return;
    renderNpQuality();
    m.hidden = false;
    if (b) { b.setAttribute('aria-expanded', 'true'); b.classList.add('open'); }
  }
  function closeQMenu() {
    const m = $('#npv-qmenu'), b = $('#npv-qual');
    if (!m) return;
    m.hidden = true;
    if (b) { b.setAttribute('aria-expanded', 'false'); b.classList.remove('open'); }
  }
  function toggleQMenu() {
    const m = $('#npv-qmenu');
    if (!m) return;
    if (m.hidden) openQMenu(); else closeQMenu();
  }

  /* ---- 音效（均衡器预设，本地 Web Audio 实时处理）：设置 → 音效 / 正在播放页胶囊；车载模式不另设入口 ---- */
  const EQ_PRESETS = {
    off:       { name: '原声',     desc: '不做任何修饰，与原来的播放完全一致', preamp: 0, bands: [] },
    bass:      { name: '低音增强', desc: '低频更饱满有力，适合外放或低频偏薄的耳机', preamp: -5.5, bands: [{ f: 105, g: 5.5, q: 0.7, type: 'lowshelf' }, { f: 70, g: 2.0, q: 0.9 }, { f: 250, g: -1.5, q: 1.0 }] },
    vocal:     { name: '人声',     desc: '中高频略提，人声、对白更靠前清晰', preamp: -3, bands: [{ f: 260, g: -2.0, q: 1.0 }, { f: 2500, g: 3.2, q: 1.2 }, { f: 5200, g: 1.5, q: 1.2 }, { f: 9000, g: -1.5, q: 0.7, type: 'highshelf' }] },
    pop:       { name: '流行',     desc: '提亮中高频、微补低频，流行人声更抓耳', preamp: -3, bands: [{ f: 95, g: 2.2, q: 0.9 }, { f: 1600, g: -1.0, q: 1.0 }, { f: 3200, g: 2.0, q: 1.1 }, { f: 10000, g: 2.5, q: 0.7, type: 'highshelf' }] },
    rock:      { name: '摇滚',     desc: '低频与临场感加强，鼓点更有冲击力', preamp: -4, bands: [{ f: 110, g: 4.0, q: 0.7, type: 'lowshelf' }, { f: 850, g: -2.0, q: 1.0 }, { f: 3000, g: 3.0, q: 1.0 }, { f: 9000, g: 2.5, q: 0.7, type: 'highshelf' }] },
    classical: { name: '古典',     desc: '细腻提亮高频泛音，保留乐器层次', preamp: -2.5, bands: [{ f: 90, g: 1.5, q: 0.8 }, { f: 1300, g: -1.2, q: 0.9 }, { f: 10000, g: 2.5, q: 0.7, type: 'highshelf' }] },
    night:     { name: '夜间',     desc: '压低高低两头，小音量下不刺耳', preamp: -1, bands: [{ f: 130, g: -3.5, q: 0.7, type: 'lowshelf' }, { f: 1800, g: 1.8, q: 0.9 }, { f: 6500, g: -3.5, q: 0.7, type: 'highshelf' }] },
  };
  const EQ_ORDER = ['off', 'bass', 'vocal', 'pop', 'rock', 'classical', 'night'];
  const EQ_BANDS = 8;               // 每条预设最多 8 个滤波；用不到的置 0 dB 直通
  let eqCtx = null, eqEl = null, eqPre = null, eqNodes = [];
  function soundId() { const s = S.prefs && S.prefs.sound; return EQ_PRESETS[s] ? s : 'off'; }
  function soundOn() { return soundId() !== 'off'; }
  function soundName() { return EQ_PRESETS[soundId()].name; }
  // 接通音效图：独立跨域元素 + AudioContext；第一次真正选音效并播到可跨域的曲子时才创建
  function ensureEqGraph() {
    if (eqEl) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      const ctx = new AC();
      const el = newAudioEl(true);
      const src = ctx.createMediaElementSource(el);
      const pre = ctx.createGain();
      src.connect(pre);
      let node = pre;
      const nodes = [];
      for (let i = 0; i < EQ_BANDS; i++) {
        const f = ctx.createBiquadFilter();
        f.type = 'peaking'; f.frequency.value = 1000; f.Q.value = 0.7; f.gain.value = 0;
        node.connect(f); node = f; nodes.push(f);
      }
      node.connect(ctx.destination);
      eqCtx = ctx; eqEl = el; eqPre = pre; eqNodes = nodes;
      return true;
    } catch (e) { eqCtx = null; eqEl = null; return false; }
  }
  // 把预设写进音效图：preamp 为负的 dB 预衰减（防正增益削波），未用到的滤波归零直通
  function applyEqParams() {
    if (!eqCtx) return;
    const p = EQ_PRESETS[soundId()] || EQ_PRESETS.off;
    try { eqPre.gain.value = p.preamp ? Math.pow(10, p.preamp / 20) : 1; } catch (e) {}
    for (let i = 0; i < eqNodes.length; i++) {
      const f = eqNodes[i], b = p.bands[i];
      try {
        if (b) { f.type = b.type || 'peaking'; f.frequency.value = b.f; f.Q.value = b.q || 0.7; f.gain.value = b.g; }
        else { f.type = 'peaking'; f.frequency.value = 1000; f.Q.value = 0.7; f.gain.value = 0; }
      } catch (e) {}
    }
  }
  // 能放心设 crossOrigin 走音效的取链结果：网易云 CDN（qijieya / gdstudio 都带 ACAO:*）；本地文件 / 离线缓存是 blob 同源
  function sndStreamOk(stream) {
    if (!stream) return false;
    if (/^blob:/.test(stream.url || '')) return true;
    return stream.via === 'qijieya' || stream.via === 'gdstudio' || stream.via === 'native-jfjt';
  }
  function sndEligible(track, stream) { return !!(track && !track.radio && soundOn() && sndStreamOk(stream)); }
  // 只有网易云内置音源与本地文件才显示入口；QQ / 自定义音源 / 电台 / 直链不显示
  function npSoundVisible(t) { return !!(t && !t.radio && (t.source === 'netease' || t.source === 'local')); }
  // 换元素原地重播：接续播放位置。优先在 loadedmetadata（真正能 seek）时落点；play / 起播后再兜一次，确认到位才清除
  function applyPendingSeek() {
    if (!(pendingSeek > 0)) return;
    const ps = pendingSeek;
    try { audio.currentTime = ps; } catch (err) { return; }
    ignoreWrapUntil = Date.now() + 800;
    setTimeout(() => { if (pendingSeek === ps) pendingSeek = 0; }, 700);
  }
  function eqState() {
    return {
      on: audioCors, ctxState: eqCtx ? eqCtx.state : '', pre: eqPre ? eqPre.gain.value : null, elCors: !!(audio && audio.crossOrigin === 'anonymous'),
      bands: eqNodes.map((f) => ({ type: f.type, f: f.frequency.value, q: f.Q.value, g: f.gain.value })),
    };
  }
  // 换激活元素：音效走跨域元素（已挂 Web Audio 图），其余走普通元素；两个元素各自只绑一次事件
  function setAudioCors(on) {
    if (on) { if (!ensureEqGraph()) on = false; }
    if (on === audioCors) { if (on) applyEqParams(); return; }
    audioSwapping = true;
    try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (e) {}
    audio = on ? eqEl : plainAudio;
    audioCors = !!on;
    audioSwapping = false;
    bindAudio();
    applyEqParams();
    if (window.MusicApp) window.MusicApp.audio = audio;
  }
  function applySoundPref(id, noSave) {
    if (!EQ_PRESETS[id]) id = 'off';
    S.prefs.sound = id;
    if (!noSave) ls.set('prefs', S.prefs);
    $$('.sound-opt').forEach((b) => b.classList.toggle('on', b.dataset.soundOpt === id));
  }
  function setSound(id) {
    const before = soundId();
    applySoundPref(id);
    if (soundId() === before) return;
    const nm = soundName();
    renderNpSound();
    renderMain();
    if (soundOn() && ensureEqGraph()) { try { if (eqCtx.state === 'suspended') eqCtx.resume(); } catch (e) {} applyEqParams(); }
    const t = S.current;
    if (!t) { toast('音效：' + nm); return; }
    if (t.radio) { toast('音效：' + nm + '（电台不走音效）'); return; }
    if (soundOn() && S.stream && !sndStreamOk(S.stream)) { toast('音效：' + nm + '，当前音源不支持，切到网易云或本地歌曲生效', 3000); return; }
    const live = !!(audioKey === t.key && S.stream && !S.loading);
    if (!live) { toast('音效：' + nm + '，下一首起生效'); return; }
    if (soundOn() === audioCors) { toast('音效：' + nm); return; }
    // 激活元素要换（原声↔音效）：原地重接当前曲目并保持进度
    startTrack(t, { autoplay: !audio.paused, seek: Math.max(0, audio.currentTime || 0) });
    toast('音效：' + nm + '，正在切换…');
  }
  function renderNpSound() {
    const wrap = $('#npv-sound-wrap');
    if (!wrap) return;
    const t = S.current;
    if (!npSoundVisible(t)) { closeSoundMenu(); wrap.hidden = true; return; }
    wrap.hidden = false;
    const cur = soundId();
    const unsupported = cur !== 'off' && S.stream && !sndStreamOk(S.stream);
    const label = EQ_PRESETS[cur].name + (unsupported ? ' · 未生效' : '');
    const txt = $('#npv-sound-txt');
    if (txt) txt.textContent = label;
    const btn = $('#npv-sound');
    if (btn) { btn.title = '音效：' + label + '，点按切换'; btn.classList.toggle('off', cur === 'off' || unsupported); }
    const menu = $('#npv-soundmenu');
    if (menu) {
      menu.innerHTML = '<div class="q-menu-h">音效 · 均衡器预设</div><div class="quality-opts">' + EQ_ORDER.map((id) =>
        `<button type="button" class="quality-opt sound-opt ${cur === id ? 'on' : ''}" role="menuitemradio" aria-checked="${cur === id ? 'true' : 'false'}" data-act="set-sound" data-sound-opt="${id}"><span class="q-main"><b>${EQ_PRESETS[id].name}</b><span>${EQ_PRESETS[id].desc}</span></span><span class="q-radio" aria-hidden="true"></span></button>`).join('') + '</div>';
    }
  }
  function openSoundMenu() {
    const m = $('#npv-soundmenu'), b = $('#npv-sound');
    if (!m) return;
    renderNpSound();
    m.hidden = false;
    if (b) { b.setAttribute('aria-expanded', 'true'); b.classList.add('open'); }
  }
  function closeSoundMenu() {
    const m = $('#npv-soundmenu'), b = $('#npv-sound');
    if (!m) return;
    m.hidden = true;
    if (b) { b.setAttribute('aria-expanded', 'false'); b.classList.remove('open'); }
  }
  function toggleSoundMenu() {
    const m = $('#npv-soundmenu');
    if (!m) return;
    if (m.hidden) openSoundMenu(); else closeSoundMenu();
  }

  /* 桌面端（>980px，与 style.css 窄屏断点互补）：侧栏主导航，无「我的」聚合页 */
  const DESKTOP_MQ = window.matchMedia ? window.matchMedia('(min-width: 981px)') : { matches: false };
  /* ---- 车机横屏兼容模式（carpad）：手机四页 + 左侧竖向导航 + 放大触控目标 ----
     触发优先级：URL 显式（?pad=1 / #pad / /pad/）> 设置「开启 / 关闭」> 设置「自动」条件判断。
     自动条件按尺寸 + 粗指针 / Android UA 识别老安卓车机超扁横屏，避免误伤普通桌面浏览器。 */
  const PAD_MODES = ['auto', 'on', 'off'];
  const PAD_LABEL = { auto: '自动', on: '开启', off: '关闭' };
  function padUrlForced() {
    try {
      return /(?:[?&]pad=1(?=[&#]|$)|(?:^|[#&])pad(?:[&=#]|$))/i.test((location.search || '') + (location.hash || ''))
        || /\/pad\/?$/i.test(location.pathname || '');
    } catch (e) { return false; }
  }
  let padMode = 'auto';
  let padForced = padUrlForced();
  function isPadAuto() {
    const w = window.innerWidth || 0, h = window.innerHeight || 0;
    const ua = navigator.userAgent || '';
    const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    return w >= 1000 && h > 0 && h <= 760 && w > h && (coarse || /Android/i.test(ua));
  }
  function padActive() {
    return padForced || padMode === 'on' || (padMode === 'auto' && isPadAuto());
  }
  function setPadMode(id, noSave) {
    if (PAD_MODES.indexOf(id) < 0) id = 'auto';
    padMode = id;
    S.padMode = id;
    if (id === 'off' && padForced) {
      padForced = false;
      try { history.replaceState(null, '', location.pathname + (location.hash ? location.hash : '')); } catch (e) {}
    }
    document.documentElement.dataset.layout = padActive() ? 'carpad' : '';
    $$('[data-act="set-pad"]').forEach((b) => b.classList.toggle('on', b.dataset.padOpt === id));
    if (!noSave) ls.set('padMode', id);
  }
  const isWide = () => !padActive() && !!DESKTOP_MQ.matches;
  /* 手机壳（Tauri Android / iOS 安装包）：返回栈与左边缘右滑返回只在壳里启用，纯网页 / Aunger OS 内嵌不写 history、不挂手势 */
  const MOBILE_SHELL = !!(window.__TAURI_INTERNALS__ && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''));

  /* ============================================================
   * 状态
   * ============================================================ */
  const S = {
    view: isWide() ? 'search' : 'mine',
    theme: 'auto', themeChoice: 'auto', osTheme: '', accent: 'orange', skin: 'clean', padMode: 'auto',
    prefs: { volume: 0.8, muted: false, playMode: 'list', sources: {}, railTab: 'lyric', autoRescue: true, quality: 'high', sound: 'off', nativeLossless: true, lockLyric: true },
    favorites: [], playlists: [], meting: [], links: [], local: [],
    lx: [], lxSaved: [], lxStatus: {}, lxTest: {}, lxCooldown: {}, lxCand: [],
    search: { q: '', state: 'idle', results: [], page: 0, more: true, err: '' },
    selection: new Set(),      // 搜索列表多选（按 track.key）
    queue: [], qIndex: -1, current: null, playing: false, loading: false, stream: null,
    lyric: { status: 'empty', lines: [], active: -1, raw: '' },
    time: 0, dur: 0, dragTime: null,
    modalTrack: null, modalTracks: null, railOpen: false, npvOpen: false, carOpen: false,
    plImport: { state: 'idle', link: '', server: '', id: '', name: '', tracks: [], msg: '' },
    exportData: null, m3uPending: null,
    dkCache: null, dkUpdate: null,   // 桌面壳：缓存统计 / 更新检测结果
    shell: { closeAction: 'ask' },   // 桌面壳：关闭窗口时（ask 每次询问 / tray 托盘 / quit 直接退出）
  };

  let token = 0;             // 每次起播递增，避免过期异步回调串台
  let failureHandled = false;
  let lxTried = false;       // 本轮起播是否已经试过洛雪脚本音源
  let audioKey = '';         // 当前 <audio> 里装的是哪首歌
  let blobUrl = null;
  let lyricUserScrollAt = 0;
  let lyricCacheIndex = ls.get('lyricIndex', []);
  let radioRetry = 0;        // 直播流断线自动重连次数
  let loadingAt = 0;         // 本次加载开始时间，用来识别后台被系统冻结的取链
  let wantPlay = false;      // 用户意图：是否在播放（区分主动暂停与后台被动暂停）
  let lastAudioTime = 0;     // loop 回绕检测用
  let ignoreWrapUntil = 0;   // 手动 seek 后短暂忽略回绕
  const streamCache = new Map();  // 播放期间预取的下一首直链
  const prefetching = new Set();
  let loadingGuard = 0;
  function setLoading(v) {
    S.loading = !!v;
    loadingAt = v ? Date.now() : 0;
    clearTimeout(loadingGuard);
    // 兜底：任何链路卡住都不能让播放键永远转圈
    if (v) loadingGuard = setTimeout(() => {
      if (S.loading && S.current) failCurrent(S.current, token, new Error('加载超时（音源无响应）'));
    }, 42000);
  }
  function withTimeout(p, ms, msg) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(msg || '请求超时')), ms);
      Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
    });
  }
  function newAudioEl(cors) {
    const a = new Audio();
    if (cors) a.crossOrigin = 'anonymous';   // 音效走 Web Audio 需要 CORS 音频：主力音源（网易云 CDN / blob）都带 ACAO:*
    a.preload = 'metadata';
    a.playsInline = true;
    a.setAttribute('playsinline', '');
    a.setAttribute('webkit-playsinline', '');
    return a;
  }
  const plainAudio = newAudioEl(false);     // 普通元素：不接音效，所有音源照旧直连能播
  let audio = plainAudio;
  let audioCors = false;                    // 当前 audio 是否跨域（音效）元素
  let audioSwapping = false;                // 正在换元素
  let pendingSeek = 0;                      // 换元素原地重播时要接续的播放位置（秒）

  /* ---- 老安卓车机（Android 8/9 系统 WebView Chromium ≤70）用户手势解锁 ----
     报错 "play() can only be initiated by a user gesture" 来自 transient user activation 检查：
     startTrack() 在 await 联网取直链之后才调 audio.play()，手势已过期。
     在真实点击 / 触摸的同步栈里，先用 50ms 静音 wav 让两个 audio 元素各 play() 一次，
     把用户激活锁到元素上，后续异步取链完成再 play() 才能通过老内核检查。 */
  const SILENT_WAV = 'data:audio/wav;base64,UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YZABAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA';
  let audioUnlocked = false;
  function unlockAudioGesture() {
    if (audioUnlocked) return;
    const els = [plainAudio];
    if (eqEl && eqEl !== plainAudio) els.push(eqEl);
    let ok = els.length > 0;
    els.forEach((el) => {
      try {
        const wasMuted = el.muted;
        el.muted = true;
        el.src = SILENT_WAV;
        const p = el.play();
        // 只有仍停在静音占位源时才收尾，避免异步取链已切到真歌曲后被误暂停
        const finish = () => {
          if (el.src !== SILENT_WAV) return;
          el.muted = wasMuted;
          try { el.pause(); } catch (e) {}
        };
        if (p && typeof p.then === 'function') {
          p.then(finish, () => {
            if (el.src === SILENT_WAV) el.muted = wasMuted;
            audioUnlocked = false;
          });
        } else finish();
      } catch (e) { ok = false; }
    });
    audioUnlocked = ok;
  }
  function isGestureError(e) {
    return !!(e && (e.name === 'NotAllowedError' || /user gesture|user didn.t interact|autoplay/i.test(e.message || '')));
  }
  /* 老内核手势不足不是音源故障：不要走 failCurrent 的换源 / 洛雪脚本重试，给用户明确提示 */
  function handleGestureReject(track, my) {
    if (my != null && my !== token) return;
    wantPlay = false;
    audioUnlocked = false;
    try { audio.pause(); } catch (e) {}
    setLoading(false);
    S.playing = false;
    renderNowPlaying();
    syncRows();
    toast('车机限制了自动播放，请再点一次播放键', 3200);
  }

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const fmtTime = (sec) => {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  };
  const baseName = (n) => String(n || '').replace(/\.[^.]+$/, '');
  const hash53 = (str) => {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };

  /* ---------------- 轻提示 ---------------- */
  let toastTimer = null;
  function toast(msg, ms) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms || 2400);
  }

  /* ============================================================
   * 小工具：曲目归属 / 收藏 / 标签
   * ============================================================ */
  const isFav = (t) => !!t && S.favorites.some((x) => x.key === t.key);
  function sourceName(t) {
    if (!t) return '';
    if (t.source === 'netease') return '网易云';
    if (t.source === 'tencent') return 'QQ 音乐';
    if (t.source === 'kuwo') return '酷我';
    if (t.source === 'local') return '本地';
    if (t.source === 'link') return '直链';
    if (t.source === 'radio' || t.source === 'radioCustom') return '电台';
    if (t.source === 'meting') { const cs = S.meting.find((c) => c.id === t.csId); return cs ? cs.name : '自定义音源'; }
    return '';
  }
  function srcBadge(t) {
    if (!t) return '';
    if (t.source === 'netease') return '<span class="sb sb-wy">网易云</span>';
    if (t.source === 'tencent') return '<span class="sb sb-tx">QQ音乐</span>';
    if (t.source === 'kuwo') return '<span class="sb sb-kw">酷我</span>';
    if (t.source === 'local') return '<span class="sb sb-local">本地</span>';
    if (t.source === 'link') return '<span class="sb sb-cus">直链</span>';
    if (t.source === 'radio' || t.source === 'radioCustom') return window.MusicRadio ? window.MusicRadio.radioBadge(t) : '<span class="sb sb-radio">电台</span>';
    if (t.source === 'meting') return `<span class="sb sb-cus">${esc(sourceName(t))}</span>`;
    return '';
  }
  // 洛雪平台代号 ↔ 中文名；wy/tx/kw 才有搜索渠道（酷我的搜索渠道要靠报名了 kw 的脚本开启）
  const LX_LABEL = { wy: '网易云', tx: 'QQ 音乐', kw: '酷我', kg: '酷狗', mg: '咪咕' };
  function lxHas(code) { return S.lx.some((p) => p.platforms.indexOf(code) !== -1); }
  // 当前「有搜索渠道」的内置源：酷我要有脚本报名 kw 才出现
  function availableSources() { return ORDER.filter((id) => id !== 'kuwo' || lxHas('kw')); }
  // 搜索渠道默认只开网易云：QQ 音乐 / 酷我默认关闭，避免同一首歌在多渠道各出现一次；用户手动点亮的开关记在 prefs.sources
  const DEFAULT_SEARCH_SOURCE = 'netease';
  function srcOn(key) {
    const v = S.prefs.sources && S.prefs.sources[key];
    if (v === true || v === false) return v;
    return key === DEFAULT_SEARCH_SOURCE || key.indexOf('meting:') === 0;
  }
  function kwNote(sources) { return sources && sources.indexOf('kw') !== -1 ? '；已开启「酷我」搜索渠道' : ''; }
  function coverInner(cover) {
    return `${I.note}${cover ? `<img src="${escAttr(cover)}" alt="" loading="lazy" onerror="this.remove()">` : ''}`;
  }

  function currentList() {
    if (S.view === 'radio' || S.view === 'radio-fav' || S.view === 'radio-custom')
      return window.MusicRadio ? window.MusicRadio.currentList() : [];
    if (S.view === 'search') return S.search.results;
    if (S.view === 'favorites') return S.favorites;
    if (S.view === 'local') return S.local;
    if (S.view === 'links') return S.links;
    if (S.view.indexOf('playlist:') === 0) {
      const p = S.playlists.find((x) => x.id === S.view.slice(9));
      return p ? p.tracks : [];
    }
    return [];
  }
  function listCtxType() {
    if (S.view === 'search') return 'search';
    if (S.view === 'favorites') return 'favorites';
    if (S.view === 'local') return 'local';
    if (S.view === 'links') return 'links';
    if (S.view === 'radio') return 'radio';
    if (S.view.indexOf('playlist:') === 0) return 'playlist';
    return 'none';
  }

  /* ============================================================
   * 侧栏 / 窄屏导航
   * ============================================================ */
  function renderShellNav() {
    // 桌面侧栏：本地音乐 / 搜索列表 / 我的收藏 / 我的电台 / 我的歌单 / 在线电台；
    // 顶栏搜索框负责发起新搜索，侧栏「搜索列表」一键回到上次结果；设置挪到顶栏右上角齿轮
    const navs = [
      ['local', '本地音乐', I.folder],
      ['search', '搜索列表', I.search],
      ['favorites', '我的收藏', I.heart],
      ['radio-fav', '我的电台', I.bookmark],
      ['playlists', '我的歌单', I.list],
      ['radio', '在线电台', I.radio],
    ];
    const isOn = (id) => {
      if (id === 'playlists') return S.view === 'playlists' || S.view.indexOf('playlist:') === 0;
      return S.view === id;
    };

    $('#sidebar').innerHTML =
      navs.map(([id, label, ic]) => `<button type="button" class="nav-item ${isOn(id) ? 'on' : ''}" data-view="${id}"${id === 'search' && S.search.q ? ` title="回到上次搜索结果：${escAttr(S.search.q)}"` : ''}>${ic}<span>${label}</span></button>`).join('') +
      '<div class="nav-sep"></div>' +
      `<div class="nav-title"><span>歌单快捷</span><span class="nav-title-acts"><button type="button" data-act="new-playlist" title="新建歌单" aria-label="新建歌单">${I.plus}</button><button type="button" data-act="import-playlist" title="导入歌单（网易云 / QQ 分享链接）" aria-label="导入歌单">${I.download}</button></span></div>` +
      '<div class="playlists">' +
      (S.playlists.length
        ? S.playlists.map((p) => `<div class="pl-item ${S.view === 'playlist:' + p.id ? 'on' : ''}">
            <button type="button" class="pl-item-main" data-view="playlist:${p.id}">${I.list}<span>${esc(p.name)}</span></button>
            ${p.tracks.length ? `<button type="button" class="icon-btn pl-item-play" data-act="play-pl" data-id="${escAttr(p.id)}" title="播放歌单" aria-label="播放歌单">${I.play}</button>` : ''}
          </div>`).join('')
        : '<div class="side-foot" style="padding:2px 12px">还没有歌单</div>') +
      '</div>' +
      (DK
        ? '<div class="side-foot dk-slogan">Your Music, Your Way.</div>'
        : '<div class="side-foot">数据仅存本机，不会上传</div>');

    const SET_SUB_VIEWS = ['about', 'appearance', 'accent', 'quality', 'sound', 'cache'];
    const isMine = (v) => v === 'mine' || v === 'favorites' || v === 'playlists' || v === 'import-playlist' || v.indexOf('playlist:') === 0
      || v === 'sources' || v === 'radio-fav' || v === 'radio-import' || v === 'settings' || SET_SUB_VIEWS.indexOf(v) >= 0;
    const mnavs = [
      ['mine', '我的', I.heart],
      ['search', '搜索', I.search],
      ['local', '本地', I.folder],
      ['radio', '电台', I.radio],
    ];
    $('#mobile-nav').innerHTML = mnavs.map(([id, label, ic]) => {
      const on = id === 'mine' ? isMine(S.view) : S.view === id;
      return `<button type="button" class="mchip ${on ? 'on' : ''}" data-view="${id}">${ic}<span>${label}</span></button>`;
    }).join('');
    document.body.classList.toggle('is-search', S.view === 'search');
    // 手机端顶栏居中标题：只在窄屏的「我的」「本地」两页出现（桌面端与其余页不显示顶栏标题）
    const topbarTitle = S.view === 'local' ? '本地音乐' : '我的';
    document.body.classList.toggle('is-mine-top', !isWide() && (S.view === 'mine' || S.view === 'local'));
    const topbarTitleEl = $('.mobile-top-title');
    if (topbarTitleEl) topbarTitleEl.textContent = topbarTitle;
    const gear = $('#btn-settings');
    if (gear) gear.classList.toggle('on', ['settings', 'sources', 'radio-import', 'about', 'appearance', 'accent', 'quality', 'sound', 'cache'].indexOf(S.view) >= 0);
  }

  const BACK_TITLE = {
    favorites: '我的收藏', playlists: '我的歌单', 'import-playlist': '导入歌单', sources: '自定义音源',
    'radio-fav': '我的电台', 'radio-import': '导入电台', settings: '设置', about: '关于',
    appearance: '外观模式', accent: '主题色', quality: '音质', sound: '音效', cache: '离线缓存',
  };
  function detailHeadHTML(title, opts) {
    opts = opts || {};
    const hasSub = !!opts.sub, hasPlay = !!opts.play;
    return `<div class="detail-head${hasSub || hasPlay ? '' : ' compact'}">
      <button type="button" class="mine-back-btn" ${opts.back || 'data-view="mine"'}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg>${esc(opts.backLabel || '我的')}</button>
      <span class="detail-title">${esc(title)}</span>
      ${hasSub ? `<span class="detail-sub">${esc(opts.sub)}</span>` : ''}
      ${opts.more ? `<button type="button" class="detail-more" ${opts.more} title="更多" aria-label="更多操作">${I.more}</button>` : '<span></span>'}
      ${hasPlay ? `<button type="button" class="detail-play" ${opts.play} title="播放全部" aria-label="播放全部">${I.play}</button>` : ''}
    </div>`;
  }
  function mineHeaderHTML() {
    const v = S.view;
    if (v.indexOf('playlist:') === 0) {
      const p = S.playlists.find((x) => x.id === v.slice(9));
      return detailHeadHTML(p ? p.name : '歌单', {
        sub: p ? p.tracks.length + ' 首' : '',
        more: p ? `data-act="pl-more" data-id="${escAttr(p.id)}"` : '',
        play: p ? `data-act="play-pl" data-id="${escAttr(p.id)}"` : '',
      });
    }
    if (v === 'favorites') {
      return detailHeadHTML('我的收藏', {
        sub: S.favorites.length + ' 首',
        more: 'data-act="fav-more"',
        play: 'data-act="play-fav-all"',
      });
    }
    if (v === 'radio-fav') {
      return detailHeadHTML(BACK_TITLE[v], {
        sub: (window.MusicRadio ? window.MusicRadio.favTracks().length : 0) + ' 个',
        more: 'data-act="radio-more" data-tab="fav"',
      });
    }
    if (v === 'radio-import') {
      return detailHeadHTML(BACK_TITLE[v], { back: 'data-view="radio" data-tab="custom"', backLabel: '自定义电台' });
    }
    if (v === 'about' || v === 'appearance' || v === 'accent' || v === 'quality' || v === 'sound' || v === 'cache') return detailHeadHTML(BACK_TITLE[v], { back: 'data-view="settings"', backLabel: '设置' });
    return BACK_TITLE[v] ? detailHeadHTML(BACK_TITLE[v], {}) : '';
  }

  /* ============================================================
   * 底部播放条 + 右栏头部
   * ============================================================ */
  function renderNowPlaying() {
    const t = S.current;
    $('#p-title').textContent = t ? t.title : '未在播放';
    $('#p-artist').textContent = t ? (t.artist + (t.album && !t.radio ? ' · ' + t.album : '')) : '选一首歌开始';
    $('#p-cover').innerHTML = coverInner(t && t.cover);
    $('#p-fav').innerHTML = t && isFav(t) ? I.heartFill : I.heart;
    $('#p-fav').classList.toggle('on', !!(t && isFav(t)));

    const pb = $('#p-play');
    pb.innerHTML = S.loading ? '<span class="spinner"></span>' : (S.playing ? I.pause : I.play);
    pb.classList.toggle('loading', !!S.loading);
    pb.title = S.playing ? '暂停' : '播放';

    const mode = S.prefs.playMode || 'list';
    $('#p-mode').innerHTML = MODE_ICONS[mode];
    $('#p-mode').title = '播放模式：' + (MODE_LABEL[mode] || '');

    $('#np-title').textContent = t ? t.title : '未在播放';
    $('#np-artist').textContent = t ? t.artist : '选一首歌开始';
    $('#np-cover').innerHTML = coverInner(t && t.cover);
    $('#np-badges').innerHTML = t
      ? srcBadge(t)
      : '';

    // 沉浸式「正在播放」同步
    const npvTitle = t ? t.title : '未在播放';
    $('#npv-top-title').textContent = npvTitle;
    $('#npv-title').textContent = npvTitle;
    $('#npv-artist').textContent = t ? (t.artist + (t.album && !t.radio ? ' · ' + t.album : '')) : '选一首歌开始';
    $('#npv-cover').innerHTML = coverInner(t && t.cover);
    $('#npv-bg').innerHTML = t && t.cover ? `<img src="${escAttr(t.cover)}" alt="" onerror="this.remove()">` : '';
    $('#npv-badges').innerHTML = t ? srcBadge(t) : '';
    const nf = $('#npv-fav');
    nf.innerHTML = t && isFav(t) ? I.heartFill : I.heart;
    nf.classList.toggle('on', !!(t && isFav(t)));
    const npb = $('#npv-play');
    npb.innerHTML = S.loading ? '<span class="spinner"></span>' : (S.playing ? I.pause : I.play);
    npb.classList.toggle('loading', !!S.loading);
    npb.title = pb.title;
    $('#npv-mode').innerHTML = MODE_ICONS[mode];
    $('#npv-mode').title = $('#p-mode').title;

    applyTitle(t);
    renderNpQuality();
    renderNpSound();
    renderCar();
    renderQueue();
  }

  /* ---- 车载模式：旋转 CD / 大号歌名歌词 / 大按键 ---- */
  function syncCarLyric() {
    const el = $('#car-lyric');
    if (!el) return;
    const lines = S.lyric.lines;
    if (!S.current || S.lyric.status !== 'ok' || !lines.length || S.lyric.active < 0) {
      el.hidden = true; el.innerHTML = ''; return;
    }
    const cur = lines[S.lyric.active], nxt = lines[S.lyric.active + 1];
    el.hidden = false;
    el.innerHTML = `<div class="car-lyr-now">${esc(cur.text)}</div>${cur.sub ? `<div class="car-lyr-sub">${esc(cur.sub)}</div>` : ''}${nxt ? `<div class="car-lyr-next">${esc(nxt.text)}</div>` : ''}`;
  }
  /* 封面图加载失败（链接失效 / 断网）：退回无封面的「标芯」样式 */
  window.__carArtFail = (img) => { const p = img.parentNode; if (!p) return; p.classList.add('no-art'); p.innerHTML = ''; };
  /* 老安卓 WebView（Chromium <64）不支持 transform-box:view-box，SVG <g> 的 CSS transform-origin
     会按元素包围盒算，唱臂歪成一根竖棍；同步写 SVG transform 属性（rotate 角度 支点x 支点y）兜底 */
  function syncCarArmSwing(){
    const arm = $('#car-arm'), swing = $('#car-arm-swing');
    if (!arm || !swing) return;
    const deg = (arm.classList.contains('on') && !arm.classList.contains('cd-swap')) ? -5.74 : 12.8;
    swing.setAttribute('transform', 'rotate(' + deg + ' 12 -22)');
  }
  function renderCar() {
    const t = S.current;
    $('#car-bg').innerHTML = t && t.cover ? `<img src="${escAttr(t.cover)}" alt="" onerror="this.remove()">` : '';
    const artEl = $('#car-disc-art');
    const hasCover = !!(t && t.cover);
    artEl.classList.toggle('no-art', !hasCover);   /* 无封面：中心做「标芯」底纹，见 style.css .car-disc-art.no-art */
    artEl.innerHTML = hasCover ? `<img src="${escAttr(t.cover)}" alt="" onerror="__carArtFail(this)">` : '';
    const carSpin = !!(t && S.playing && !S.loading);
    $('#car-disc').classList.toggle('spin', carSpin);
    const carArm = $('#car-arm');
    if (carArm) carArm.classList.toggle('on', carSpin);
    syncCarArmSwing();
    $('#car-title').textContent = t ? t.title : '还没有播放歌曲';
    $('#car-artist').textContent = t ? (t.artist + (t.album && !t.radio ? ' · ' + t.album : '')) : '先选一首歌，再进车载模式';
    const cp = $('#car-play');
    cp.innerHTML = S.loading ? '<span class="spinner"></span>' : (S.playing ? I.pause : I.play);
    cp.classList.toggle('loading', !!S.loading);
    cp.title = S.playing ? '暂停' : '播放';
    const cf = $('#car-fav');
    cf.innerHTML = t && isFav(t) ? I.heartFill : I.heart;
    cf.classList.toggle('on', !!(t && isFav(t)));
    $('#car-prev').disabled = !t;
    $('#car-next').disabled = !t;
    cf.disabled = !t;
    $('#car-prog').hidden = !t;
    syncCarLyric();
  }
  function openCar() {
    if (S.carOpen) return;
    closeRail();
    closeQMenu();
    closeSoundMenu();
    renderCar();
    setProgressUI(S.time || 0, S.dur || ((S.current && S.current.dur) || 0));
    S.carOpen = true;
    syncSkinCss();                                          // 清新简约：车载切换为经典调色的原版车载样式
    document.documentElement.classList.add('car-mode');   // 车载模式铺满整个视口，去掉仿桌面窗口圆角与留白
    $('#car').classList.add('open');
    $('#car').setAttribute('aria-hidden', 'false');
  }
  function closeCar() {
    if (!S.carOpen) return;
    S.carOpen = false;
    syncSkinCss();                                          // 退出车载：清新简约切回扁平样式表
    document.documentElement.classList.remove('car-mode');
    $('#car').classList.remove('open');
    $('#car').setAttribute('aria-hidden', 'true');
  }

  function renderQueue() {
    $('#queue-count').textContent = S.queue.length;
    const q = $('#queue');
    if (!S.queue.length) {
      q.innerHTML = `<div class="lyrics-empty">${I.list}<b>队列是空的</b><span>搜到歌点一下，就会排到这里</span></div>`;
      return;
    }
    const playingNow = S.playing && !S.loading;
    q.innerHTML = S.queue.map((t, i) => {
      const on = i === S.qIndex;
      return `<div class="q-item ${on ? 'active' : ''}" data-qi="${i}">
        <span class="q-idx">${on && playingNow ? '<span class="bars"><i></i><i></i><i></i></span>' : (i + 1)}</span>
        <div class="q-main"><div class="q-title">${esc(t.title)}</div><div class="q-sub">${esc(t.artist)}</div></div>
        <button type="button" class="q-x" data-act="q-remove" data-qi="${i}" title="移出队列">${I.x}</button>
      </div>`;
    }).join('');
    const act = q.querySelector('.q-item.active');
    // 仅当队列抽屉真正展开时才滚动定位；否则隐藏态的 scrollIntoView 会把 #win 偷偷滚走，露出抽屉并顶起底栏
    if (act && S.railOpen && !$('#rail-queue').hidden) act.scrollIntoView({ block: 'nearest' });
  }

  function setProgressUI(t, d) {
    const live = !!(S.current && S.current.radio);
    const pct = (!live && d > 0) ? Math.min(100, Math.max(0, (t / d) * 100)) : 0;
    $('#p-fill').style.width = pct + '%';
    $('#p-knob').style.left = pct + '%';
    $('#p-cur').textContent = fmtTime(t);
    $('#p-dur').textContent = live ? 'LIVE' : fmtTime(d);
    $('#npv-fill').style.width = pct + '%';
    $('#npv-knob').style.left = pct + '%';
    $('#npv-cur').textContent = fmtTime(t);
    $('#npv-dur').textContent = live ? 'LIVE' : fmtTime(d);
    $('#car-fill').style.width = pct + '%';
    $('#car-knob').style.left = pct + '%';
    $('#car-cur').textContent = fmtTime(t);
    $('#car-dur').textContent = live ? 'LIVE' : fmtTime(d);
  }
  function resetProgressUI() {
    setProgressUI(0, S.current && S.current.dur ? S.current.dur : 0);
  }

  function renderVolUI() {
    const v = audio.muted ? 0 : S.prefs.volume;
    $('#p-vfill').style.width = (v * 100) + '%';
    $('#p-vknob').style.left = (v * 100) + '%';
    $('#p-mute').classList.toggle('on', audio.muted || S.prefs.volume === 0);
    $('#npv-vfill').style.width = (v * 100) + '%';
    $('#npv-vknob').style.left = (v * 100) + '%';
    $('#npv-mute').classList.toggle('on', audio.muted || S.prefs.volume === 0);
  }

  /* ============================================================
   * 列表行模板
   * ============================================================ */
  function rowHTML(t, i, opts) {
    opts = opts || {};
    const playing = !!(S.current && S.current.key === t.key);
    const fav = isFav(t);
    const sel = opts.select && S.selection.has(t.key);
    return `<div class="row${playing ? ' playing' : ''}${opts.select ? ' selectable' : ''}${sel ? ' selected' : ''}" data-key="${escAttr(t.key)}" data-i="${i}"${opts.local ? ' data-local="1"' : ''}>
      ${opts.select ? `<button type="button" class="row-check${sel ? ' on' : ''}" data-act="row-check" role="checkbox" aria-checked="${sel ? 'true' : 'false'}" aria-label="选择 ${escAttr(t.title)}" title="选择">${sel ? I.check : ''}</button>` : ''}
      <button type="button" class="row-play" data-act="play" title="播放 / 暂停">${playing && S.playing && !S.loading ? I.pause : I.play}</button>
      <div class="row-cover">${coverInner(t.cover)}</div>
      <div class="row-main">
        <div class="row-title"><span class="rt-text">${esc(t.title)}</span></div>
        <div class="row-sub">${esc(t.artist)}${t.album ? ' · ' + esc(t.album) : ''}${opts.local && t.dur ? ' · ' + fmtTime(t.dur) : ''}</div>
      </div>
      ${srcBadge(t)}
      <div class="row-acts${fav ? ' has-fav' : ''}">
        ${opts.local ? `<button type="button" class="row-act" data-act="del-local" title="移除本地记录">${I.trash}</button>` : ''}
        <button type="button" class="row-act ${fav ? 'on' : ''}" data-act="fav" title="${fav ? '取消收藏' : '收藏'}">${fav ? I.heartFill : I.heart}</button>
        <button type="button" class="row-act" data-act="add" title="加入歌单">${I.plus}</button>
      </div>
      <button type="button" class="row-more" data-act="track-more" title="更多操作" aria-label="更多操作">${I.more}</button>
    </div>`;
  }

  /* ============================================================
   * 主区域视图
   * ============================================================ */
  function chipsHTML() {
    const chips = [];
    for (const id of availableSources()) {
      const on = srcOn(id);
      const tip = id === 'kuwo' ? ' title="酷我：取链需洛雪脚本，失败时自动换网易云 / QQ 同款"' : '';
      chips.push(`<button type="button" class="chip ${on ? 'on' : ''}" data-chip="src:${id}" aria-pressed="${on ? 'true' : 'false'}"${tip}><span class="dot dot-${BUILTIN[id].tone}"></span>${BUILTIN[id].name}</button>`);
    }
    for (const cs of S.meting) {
      const on = srcOn('meting:' + cs.id);
      chips.push(`<button type="button" class="chip ${on ? 'on' : ''}" data-chip="src:meting:${cs.id}" aria-pressed="${on ? 'true' : 'false'}"><span class="dot dot-cus"></span>${esc(cs.name)}</button>`);
    }
    return `<div class="chips" title="点一下开关这个音源">${chips.join('')}</div>`;
  }

  function enabledSourceNames() {
    return availableSources().filter(srcOn).map((id) => BUILTIN[id].name)
      .concat(S.meting.filter((cs) => srcOn('meting:' + cs.id)).map((cs) => cs.name));
  }

  /* ---------------- 搜索列表多选 ---------------- */
  function selectedTracks() {
    return S.search.results.filter((t) => S.selection.has(t.key));
  }
  function selBarHTML() {
    const total = S.search.results.length;
    const n = selectedTracks().length;
    const all = total > 0 && n === total;
    return `<button type="button" class="sel-all${all ? ' on' : ''}" data-act="sel-all" role="checkbox" aria-checked="${all ? 'true' : 'false'}" aria-label="全选当前搜索结果"><span class="sel-box">${all ? I.check : ''}</span><span>${all ? '取消全选' : '全选'}</span></button>
      <span class="sel-count">${n ? '已选 ' + n + ' 首' : '勾选歌曲后可批量收藏 / 加入歌单'}</span>
      <div class="sel-acts"${n ? '' : ' hidden'}>
        <button type="button" class="btn sm" data-act="sel-fav">${I.heart}<span>加入收藏</span></button>
        <button type="button" class="btn sm primary" data-act="sel-add">${I.list}<span>加入歌单</span></button>
        <button type="button" class="btn sm ghost" data-act="sel-clear">清空</button>
      </div>`;
  }
  function syncSelUI() {
    const bar = $('#selbar');
    if (bar) bar.innerHTML = selBarHTML();
    $$('.row.selectable').forEach((row) => {
      const on = S.selection.has(row.dataset.key);
      row.classList.toggle('selected', on);
      const box = row.querySelector('.row-check');
      if (!box) return;
      box.classList.toggle('on', on);
      box.setAttribute('aria-checked', on ? 'true' : 'false');
      box.innerHTML = on ? I.check : '';
    });
  }
  function clearSelection() {
    if (!S.selection.size) return;
    S.selection.clear();
    syncSelUI();
  }
  function toggleRowSel(key) {
    if (S.selection.has(key)) S.selection.delete(key);
    else S.selection.add(key);
    syncSelUI();
  }
  function toggleSelectAll() {
    const list = S.search.results;
    if (!list.length) return;
    const all = selectedTracks().length === list.length;
    if (all) S.selection.clear();
    else list.forEach((t) => S.selection.add(t.key));
    syncSelUI();
  }

  /* 搜索页空态下的预设关键词：用户不知道搜什么时点一下就直接搜；输入过关键词后隐藏，清空搜索后重新出现 */
  const HOT_SEARCHES = ['流行歌曲', '古风歌曲', '陈奕迅', '林俊杰'];
  function hotSearchHTML() {
    return `<div class="hot-q" aria-label="热门搜索">
      <div class="hot-q-label">${I.trending}<span>热门搜索</span></div>
      <div class="hot-q-items">${HOT_SEARCHES.map((k) => `<button type="button" class="hot-q-item" data-act="hot-search" data-q="${escAttr(k)}">${esc(k)}</button>`).join('')}</div>
    </div>`;
  }

  function viewSearch() {
    const st = S.search;
    const enabledNames = enabledSourceNames();
    let body = '';
    if (st.state === 'loading' && !st.results.length) {
      body = `<div class="empty"><span class="spinner"></span><b>正在搜索「${esc(st.q)}」</b></div>`;
    } else if (!st.q) {
      body = `<div class="empty"><div class="eic">${I.search}</div><b>搜一首歌开始</b></div>`;
    } else if (!st.results.length && st.state === 'done') {
      body = `<div class="empty"><div class="eic">${I.info}</div><b>没有结果</b><p>${esc(st.err || '换个关键词试试，或者检查一下音源开关')}</p></div>`;
    } else {
      body = (st.results.length ? `<div class="selbar" id="selbar">${selBarHTML()}</div>` : '') +
        `<div class="list">${st.results.map((t, i) => rowHTML(t, i, { select: true })).join('')}</div>` +
        (st.more
          ? `<div class="list-more"><button type="button" class="btn ghost" data-act="search-more">${st.state === 'loading' ? '<span class="spinner"></span>' : I.plus}<span>${st.state === 'loading' ? '加载中…' : '加载更多'}</span></button></div>`
          : `<div class="list-more"><span class="form-msg">已经到底了 · 共 ${st.results.length} 首</span></div>`);
    }
    const sub = st.state === 'loading'
      ? `正在搜索「${esc(st.q)}」…`
      : (st.q ? `「${esc(st.q)}」共找到 ${st.results.length} 首 · 来自 ${esc(enabledNames.join(' / ') || '—')}` : `搜索 ${esc(enabledNames.join(' / ') || '（未启用音源）')}`);
    return `<section class="view">
      <div class="vhead">
        <div><h2>搜索</h2><p class="vsub">${sub}</p></div>
        ${chipsHTML()}
      </div>
      ${st.q ? '' : hotSearchHTML()}
      ${body}
    </section>`;
  }

  function viewLocal() {
    const n = S.local.length;
    return `<section class="view">
      <div class="vhead">
        <div><h2>本地音乐</h2><p class="vsub">${n ? n + ' 首 · ' : ''}仅存本机，不会上传</p></div>
        <div class="vacts">
          <button type="button" class="btn" data-act="pick-files">${I.upload}<span>选择音频 / 歌词</span></button>
          <button type="button" class="btn" data-act="pick-dir">${I.folder}<span>选择文件夹</span></button>
          ${n ? `<button type="button" class="btn primary" data-act="play-local-all">${I.play}<span>播放全部</span></button>` : ''}
        </div>
      </div>
      <div class="drop" id="drop">${I.upload}<div><b>把音频文件拖到这里</b>支持 mp3 / flac / m4a / wav / ogg，同名 .lrc 自动配歌词</div></div>
      ${n ? `<div class="list">${S.local.map((t, i) => rowHTML(t, i, { local: true })).join('')}</div>` : ''}
    </section>`;
  }

  /* ---- 我的：四个目录模块（手机底部「我的」入口，桌面侧栏仍走原入口） ---- */
  function dirRowHTML(o) {
    const attrs = o.view ? ` data-view="${escAttr(o.view)}"` : (o.act ? ` data-act="${escAttr(o.act)}"` : '');
    const extra = `${o.group ? ` data-group="${escAttr(o.group)}"` : ''}${o.key ? ` data-key="${escAttr(o.key)}"` : ''}`;
    // 行内带独立播放键时用 div 作行容器，避免 button 嵌套；点击委托照常命中 data-view / data-act
    const tag = o.play ? 'div' : 'button';
    const typeAttr = o.play ? '' : ' type="button"';
    const sub = o.sub
      ? (o.subInline ? `<span class="dir-inline-sub">${esc(o.sub)}</span>` : `<span>${esc(o.sub)}</span>`)
      : '';
    const playBtn = o.play ? `<button type="button" class="dir-play" ${o.play} title="播放" aria-label="播放">${I.play}</button>` : '';
    const arrow = o.play ? '' : '<span class="dir-arrow">›</span>';
    return `<${tag} class="dir-row ${o.cls || ''}"${typeAttr}${attrs}${extra}>
      <span class="dir-ic">${o.icon}</span>
      <span class="dir-main${o.subInline ? ' dir-inline' : ''}"><b>${esc(o.title)}</b>${sub}</span>
      ${o.tail ? `<span class="dir-tail">${esc(o.tail)}</span>` : ''}
      ${playBtn}
      ${arrow}
    </${tag}>`;
  }
  function viewMine() {
    const favN = S.favorites.length;
    const favCard = `<div class="fav-card" data-view="favorites" role="button" tabindex="0">
      <div class="fav-card-head">
        <span class="fav-card-ic">${I.heartFill}</span>
        <span class="fav-card-title"><b>我的收藏</b><span>${favN} 首</span></span>
        ${favN ? `<span class="fav-card-play" data-act="play-fav-all" role="button" title="播放全部收藏" aria-label="播放全部收藏">${I.play}</span>` : ''}
      </div>
      ${favN
        ? `<div class="fav-card-covers">${S.favorites.slice(0, 4).map((t) => `<span class="fc-cov">${coverInner(t.cover)}</span>`).join('')}</div>`
        : '<div class="fav-card-empty">还没有收藏，在歌曲右侧点「爱心」收进来</div>'}
    </div>`;

    const rf = window.MusicRadio ? window.MusicRadio.favTracks() : [];
    const rfN = rf.length;
    const radioCard = `<div class="fav-card radio-card" data-view="radio-fav" role="button" tabindex="0">
      <div class="fav-card-head">
        <span class="fav-card-ic">${I.radio}</span>
        <span class="fav-card-title"><b>我的电台</b><span>${rfN} 个</span></span>
        <span class="fav-card-go" aria-hidden="true">›</span>
      </div>
      ${rfN
        ? `<div class="fav-card-covers">${rf.slice(0, 4).map((t) => `<button type="button" class="fc-cov fc-radio" data-act="dir-play" data-group="radioFav" data-key="${escAttr(t.key)}" title="播放 ${escAttr(t.title)}" aria-label="播放 ${escAttr(t.title)}">${I.radio}${t.cover ? `<img src="${escAttr(t.cover)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</button>`).join('')}</div>`
        : '<div class="fav-card-empty">还没有收藏电台，去「电台」点心形收进来</div>'}
    </div>`;

    const plN = S.playlists.length;
    const plRows = plN
      ? S.playlists.map((p) => dirRowHTML({
          icon: I.list, title: p.name, sub: p.tracks.length + ' 首', subInline: true,
          view: 'playlist:' + p.id,
          play: p.tracks.length ? `data-act="play-pl" data-id="${escAttr(p.id)}"` : '',
        })).join('')
      : dirRowHTML({ icon: I.plus, title: '创建歌单', sub: '把喜欢的歌分门别类', act: 'new-playlist', cls: 'dir-create' });

    return `<section class="view mine-view"><div class="mine-mods">
      <div class="card-grid">${favCard}${radioCard}</div>
      <div class="mod">
        <div class="mod-h"><b>我的歌单</b><span class="mod-cnt">${plN} 个</span><span class="mod-acts"><button type="button" class="mod-add" data-act="new-playlist" title="新建歌单" aria-label="新建歌单">${I.plus}</button><button type="button" class="mod-add alt" data-act="import-playlist" title="导入歌单（网易云 / QQ 分享链接）" aria-label="导入歌单">${I.download}</button></span></div>
        ${plRows}
      </div>
      <div class="mod mine-settings-row">
        ${dirRowHTML({ icon: I.sliders, title: '设置', view: 'settings' })}
      </div>
    </div></section>`;
  }

  /* 设置子页面（三级页）：外观模式 / 主题颜色 / 离线缓存单独成页，设置首页只留入口行，避免误触 */
  function accentInfo(id) { return ACCENTS.find((x) => x[0] === id) || ACCENTS[0]; }
  function dkCacheSummary() {
    const st = S.dkCache;
    if (!st) return '读取中…';
    if (st.enabled) return `已开启 · ${st.count} 首 · ${fmtBytes(st.bytes)}`;
    return st.count ? `已关闭 · 已有 ${st.count} 首（${fmtBytes(st.bytes)}）` : '已关闭（默认）';
  }
  function setEntryHTML(o) {
    return `<button type="button" class="about-entry" data-view="${escAttr(o.view)}"><span class="about-entry-ic">${o.icon}</span><span class="about-entry-main"><b>${esc(o.title)}</b><span>${esc(o.sub)}</span></span><span class="dir-arrow">›</span></button>`;
  }
  function themeOptsHTML() {
    return `<div class="theme-opts">${THEMES.map((id) =>
      `<button type="button" class="theme-opt ${S.themeChoice === id ? 'on' : ''}" data-act="set-theme" data-theme-opt="${id}">${THEME_LABEL[id]}</button>`).join('')}</div>`;
  }
  function accentOptsHTML() {
    return `<div class="accent-opts">${ACCENTS.map(([id, label, color]) =>
      `<button type="button" class="accent-opt ${S.accent === id ? 'on' : ''}" data-act="set-accent" data-accent-opt="${id}"><i style="background:${color}"></i><span>${label}</span></button>`).join('')}</div>`;
  }
  function padOptsHTML() {
    return `<div class="theme-opts">${PAD_MODES.map((id) =>
      `<button type="button" class="theme-opt ${padMode === id ? 'on' : ''}" data-act="set-pad" data-pad-opt="${id}">${PAD_LABEL[id]}</button>`).join('')}</div>`;
  }
  function lockLyricSwitchHTML() {
    const on = lockLyricOn();
    return `<label class="dk-switch" title="锁屏、CarPlay 与安卓车机「正在播放」显示歌词"><input type="checkbox" id="pref-lock-lyric" role="switch"${on ? ' checked' : ''}><span class="dk-switch-track" aria-hidden="true"></span><span class="dk-switch-label">${on ? '已开启' : '已关闭'}</span></label>`;
  }
  const LOCK_LYRIC_DESC = '在锁屏、CarPlay 与安卓车机的「正在播放」里，把歌手那一行换成当前歌词；长句自动拆成两半轮播。关闭后只显示歌名与歌手。';
  function viewAppearance() {
    const cur = S.themeChoice || 'auto';
    const padNote = padForced ? ' · 直链强制' : '';
    const lockCard = `<div class="card">
        <div class="card-h"><h3>锁屏 / 车机歌词</h3>${lockLyricSwitchHTML()}</div>
        <p class="desc">${LOCK_LYRIC_DESC}</p>
      </div>`;
    const lockMod = `<div class="mod">
        <div class="mod-h"><b>锁屏 / 车机歌词</b>${lockLyricSwitchHTML()}</div>
        <p class="desc">${LOCK_LYRIC_DESC}</p>
      </div>`;
    if (isWide()) return `<section class="view set-view">
      <div class="vhead"><div><h2>外观模式</h2><p class="vsub">自动 / 浅色 / 深色 · 车机横屏兼容</p></div></div>
      <div class="sources"><div class="card">
        <div class="card-h"><h3>外观模式</h3><span class="tag">${THEME_LABEL[cur] || '自动'}</span>${infoBtn('appearance')}</div>
        ${themeOptsHTML()}
      </div><div class="card">
        <div class="card-h"><h3>车机横屏兼容模式</h3><span class="tag">${PAD_LABEL[padMode]}${padNote}</span>${infoBtn('pad')}</div>
        ${padOptsHTML()}
      </div>${lockCard}</div>
    </section>`;
    return `<section class="view set-view">
      <div class="mine-mods"><div class="mod">
        <div class="mod-h"><b>外观模式</b>${infoBtn('appearance')}</div>
        <div class="mod-theme solo">${themeOptsHTML()}</div>
      </div><div class="mod">
        <div class="mod-h"><b>车机横屏兼容模式</b><span class="tag">${PAD_LABEL[padMode]}${padNote}</span>${infoBtn('pad')}</div>
        <div class="mod-theme solo">${padOptsHTML()}</div>
      </div>${lockMod}</div>
    </section>`;
  }
  function skinOptsHTML() {
    return `<div class="theme-opts">${SKINS.map(([id, label]) =>
      `<button type="button" class="theme-opt ${S.skin === id ? 'on' : ''}" data-act="set-skin" data-skin-opt="${id}">${label}</button>`).join('')}</div>`;
  }
  function viewAccent() {
    const ac = accentInfo(S.accent);
    const cur = SKIN_LABEL[S.skin] || '科技简洁';
    // 仅在「经典调色」下显示原有 6 档主题色；「科技简洁」用内置配色，后续单独调
    const classicColors = S.skin === 'classic'
      ? (isWide()
          ? `<div class="card"><div class="card-h"><h3>经典调色</h3><span class="tag">${esc(ac[1])}</span></div>${accentOptsHTML()}</div>`
          : `<div class="mod"><div class="mod-h"><b>经典调色 · ${esc(ac[1])}</b></div><div class="mod-accent solo">${accentOptsHTML()}</div></div>`)
      : '';
    if (isWide()) return `<section class="view set-view">
      <div class="vhead"><div><h2>主题色</h2><p class="vsub">科技简洁 / 经典调色</p></div></div>
      <div class="sources"><div class="card">
        <div class="card-h"><h3>主题色方案</h3><span class="tag">${esc(cur)}</span></div>
        ${skinOptsHTML()}
      </div></div>
      ${classicColors}
    </section>`;
    return `<section class="view set-view">
      <div class="mine-mods"><div class="mod">
        <div class="mod-h"><b>主题色</b><span class="tag">${esc(cur)}</span></div>
        <div class="mod-theme solo">${skinOptsHTML()}</div>
      </div></div>
      ${classicColors}
    </section>`;
  }
  function viewQuality() {
    const cur = qualityTier();
    const opts = `<div class="quality-opts">${QUALITY_OPTS.map(([id, name, sub]) =>
      `<button type="button" class="quality-opt ${cur === id ? 'on' : ''}" data-act="set-quality" data-quality-opt="${id}"><span class="q-main"><b>${name}</b><span>${sub}</span></span><span class="q-radio" aria-hidden="true"></span></button>`).join('')}</div>`;
    const nativeOpt = DK && DK.isDesktop ? `<div class="native-lossless-row">
      <label class="dk-switch" title="仅在桌面端无损档生效；常规取链失败时自动尝试原生接口">
        <input type="checkbox" id="pref-native-lossless" ${S.prefs.nativeLossless !== false ? 'checked' : ''}>
        <span class="dk-switch-track"></span><span class="dk-switch-label">原生无损兜底</span>
      </label>
      <p class="native-lossless-desc">仅无损档 · 常规取链失败时自动尝试，可关闭</p>
    </div>` : '';
    if (isWide()) return `<section class="view set-view">
      <div class="vhead"><div><h2>音质</h2></div></div>
      <div class="sources"><div class="card">
        <div class="card-h"><h3>在线音质</h3><span class="tag">${QUALITY_SHORT[cur]}</span>${infoBtn('quality')}</div>
        ${opts}${nativeOpt}
      </div></div>
    </section>`;
    return `<section class="view set-view">
      <div class="mine-mods"><div class="mod">
        <div class="mod-h"><b>音质</b>${infoBtn('quality')}</div>
        <div class="mod-quality solo">${opts}${nativeOpt}</div>
      </div></div>
    </section>`;
  }
  function viewCache() {
    if (!DK) return `<section class="view set-view"><div class="mine-mods"><div class="mod"><p class="desc">离线缓存仅在客户端可用。</p></div></div></section>`;
    const card = `<div class="${isWide() ? 'card' : 'mod'}" id="dk-cache-card">${dkCacheCardHTML()}</div>`;
    if (isWide()) return `<section class="view set-view">
      <div class="vhead"><div><h2>离线缓存</h2><p class="vsub">播放过的在线歌曲在本机留一份，断网也能听</p></div></div>
      <div class="sources">${card}</div>
    </section>`;
    return `<section class="view set-view"><div class="mine-mods">${card}</div></section>`;
  }

  function viewSound() {
    const cur = soundId();
    const opts = `<div class="quality-opts">${EQ_ORDER.map((id) =>
      `<button type="button" class="quality-opt sound-opt ${cur === id ? 'on' : ''}" data-act="set-sound" data-sound-opt="${id}"><span class="q-main"><b>${EQ_PRESETS[id].name}</b><span>${EQ_PRESETS[id].desc}</span></span><span class="q-radio" aria-hidden="true"></span></button>`).join('')}</div>`;
    if (isWide()) return `<section class="view set-view">
      <div class="vhead"><div><h2>音效</h2></div></div>
      <div class="sources"><div class="card">
        <div class="card-h"><h3>音效（均衡器）</h3><span class="tag">${EQ_PRESETS[cur].name}</span>${infoBtn('sound')}</div>
        ${opts}
      </div></div>
    </section>`;
    return `<section class="view set-view">
      <div class="mine-mods"><div class="mod">
        <div class="mod-h"><b>音效</b>${infoBtn('sound')}</div>
        <div class="mod-quality solo">${opts}</div>
      </div></div>
    </section>`;
  }
  function viewSettings() {
    const ac = accentInfo(S.accent);
    const th = S.themeChoice || 'auto';
    const rows = [
      dirRowHTML({ icon: I.sliders, title: '自定义音源', sub: 'Meting · 洛雪脚本 · 直链', view: 'sources' }),
      dirRowHTML({ icon: THEME_ICONS[th] || THEME_ICONS.auto, title: '外观模式', sub: '当前：' + (THEME_LABEL[th] || '自动'), view: 'appearance' }),
      dirRowHTML({ icon: `<i class="accent-dot"${S.skin === 'classic' ? ' style="background:' + ac[2] + '"' : ''}></i>`, title: '主题色', sub: '当前：' + (SKIN_LABEL[S.skin] || '科技简洁'), view: 'accent' }),
      dirRowHTML({ icon: I.quality, title: '音质', sub: '当前：' + qualityShort(), view: 'quality' }),
      dirRowHTML({ icon: I.tune, title: '音效', sub: '当前：' + soundName(), view: 'sound' }),
      DK ? dirRowHTML({ icon: I.download, title: '离线缓存', sub: dkCacheSummary(), view: 'cache' }) : '',
    ].filter(Boolean).join('');
    return `<section class="view mine-view single"><div class="mine-mods">
      <div class="mod">
        <div class="mod-h"><b>设置</b></div>
        ${rows}
      </div>
      ${shellAvailable() ? `<div class="mod" id="dk-shell-card">${dkShellCardHTML()}</div>` : ''}
      ${MU ? `<div class="mod" id="dk-update-card">${dkUpdateCardHTML()}</div>` : ''}
      <div class="mod">
        <button type="button" class="dir-row" data-view="about"><span class="dir-ic">${I.info}</span><span class="dir-main"><b>关于 Ausic</b><span>版本与链接</span></span><span class="dir-arrow">›</span></button>
      </div>
    </div></section>`;
  }

  /* 桌面设置页：与「自定义音源 / 自定义电台」同一套 vhead + sources > card 版式；
     手机端仍走 viewSettings()，两版互不干扰 */
  function viewSettingsDesk() {
    const ac = accentInfo(S.accent);
    const th = S.themeChoice || 'auto';
    return `<section class="view">
      <div class="vhead"><div><h2>设置</h2></div></div>
      <div class="sources">
        <div class="card">
          <div class="card-h"><h3>自定义音源</h3><span class="tag">本机</span></div>
          <div class="mini-list">
            <button type="button" class="src-row as-btn" data-view="sources">${I.sliders}<span class="s-grow"><span class="s-name">自定义音源</span></span><span class="s-meta">Meting · 洛雪脚本 · 直链</span><span class="dir-arrow">›</span></button>
          </div>
        </div>
        ${setEntryHTML({ view: 'appearance', icon: THEME_ICONS[th] || THEME_ICONS.auto, title: '外观模式', sub: '当前：' + (THEME_LABEL[th] || '自动') })}
        ${setEntryHTML({ view: 'accent', icon: `<i class="accent-dot"${S.skin === 'classic' ? ' style="background:' + ac[2] + '"' : ''}></i>`, title: '主题色', sub: '当前：' + (SKIN_LABEL[S.skin] || '科技简洁') })}
        ${setEntryHTML({ view: 'quality', icon: I.quality, title: '音质', sub: '当前：' + qualityShort() })}
        ${setEntryHTML({ view: 'sound', icon: I.tune, title: '音效', sub: '当前：' + soundName() })}
        ${shellAvailable() ? `<div class="card" id="dk-shell-card">${dkShellCardHTML()}</div>` : ''}
        ${DK ? setEntryHTML({ view: 'cache', icon: I.download, title: '离线缓存', sub: dkCacheSummary() }) : ''}
        ${DK || MU ? `<div class="card" id="dk-update-card">${dkUpdateCardHTML()}</div>` : ''}
        <button type="button" class="about-entry" data-view="about"><span class="about-entry-ic">${I.info}</span><span class="about-entry-main"><b>关于 Ausic</b><span>版本与链接</span></span><span class="dir-arrow">›</span></button>
      </div>
    </section>`;
  }

  /* ---------------- 关于页：简介 / 免费与学习 / 仓库与反馈 / GitHub 版权条 ---------------- */
  const ABOUT_URL = 'https://github.com/aunger01/Ausic';
  function aboutLinkHTML(icon, title, sub, url) {
    return `<a class="about-link" href="${escAttr(url)}" target="_blank" rel="noopener noreferrer" data-act="open-link" data-url="${escAttr(url)}">
      <span class="about-link-ic">${icon}</span>
      <span class="about-link-main"><b>${esc(title)}</b><span>${esc(sub)}</span></span>
      <span class="about-link-out">${I.external}</span>
    </a>`;
  }
  function viewAbout() {
    const ver = UPD && UPD.version ? `<span class="about-ver">v${esc(UPD.version)}</span>` : '';   // 网页端没有版本号，也不加「网页版」徽标
    const links =
      aboutLinkHTML(I.github, '代码仓库', 'aunger01/Ausic', ABOUT_URL) +
      aboutLinkHTML(I.download, '最新版本', '各端安装包', ABOUT_URL + '/releases') +
      aboutLinkHTML(I.info, '问题反馈', '问题与建议', ABOUT_URL + '/issues');
    return `<section class="view about-view">
      <div class="about-hero">
        <img class="about-logo" src="app-logo.png" alt="Ausic">
        <div class="about-title"><b>Ausic</b>${ver}</div>
        <p class="about-tag">搜索、歌单、歌词、电台、本地音乐与离线缓存。</p>
      </div>
      <div class="about-card">
        <h3>免费与学习</h3>
        <p>完全免费、代码开源；无付费、无广告、无引流。</p>
      </div>
      <div class="about-links">${links}</div>
      <p class="about-note">原始发布渠道仅 GitHub，转载或第三方修改版与作者无关。</p>
      <div class="about-foot">
        <a class="about-gh" href="${escAttr(ABOUT_URL)}" target="_blank" rel="noopener noreferrer" data-act="open-link" data-url="${escAttr(ABOUT_URL)}" title="在 GitHub 查看源码" aria-label="在 GitHub 查看源码">${I.github}</a>
        <span>© 2026 Ausic. All Rights Reserved.</span>
      </div>
    </section>`;
  }

  function viewFavorites() {
    const list = S.favorites;
    return `<section class="view has-detail-head">
      <div class="vhead">
        <div><h2>我的收藏</h2><p class="vsub">${list.length ? list.length + ' 首 · 收藏的是歌本身' : '还没有收藏'}</p></div>
        <div class="vacts">${list.length ? `<button type="button" class="btn primary" data-act="play-fav-all">${I.play}<span>播放全部</span></button>` : ''}<button type="button" class="btn ghost icon-only" data-act="fav-more" title="更多操作（导出）" aria-label="更多操作">${I.more}</button></div>
      </div>
      ${list.length
        ? `<div class="list">${list.map((t, i) => rowHTML(t, i)).join('')}</div>`
        : `<div class="empty"><div class="eic">${I.heart}</div><b>还没有收藏的歌</b><p>在歌曲右侧点「爱心」，或在底部播放条点爱心，就收进来了</p></div>`}
    </section>`;
  }

  function viewPlaylists() {
    if (!S.playlists.length) {
      return `<section class="view">
        <div class="vhead"><div><h2>歌单</h2><p class="vsub">把喜欢的歌分门别类</p></div>
          <div class="vacts"><button type="button" class="btn ghost icon-only" data-act="new-playlist" title="新建歌单" aria-label="新建歌单">${I.plus}</button><button type="button" class="btn ghost icon-only" data-act="import-playlist" title="导入歌单（网易云 / QQ 分享链接）" aria-label="导入歌单">${I.download}</button></div></div>
        <div class="empty"><div class="eic">${I.list}</div><b>还没有歌单</b><p>新建一个歌单，再把搜索到或本地的歌加进去</p></div>
      </section>`;
    }
    return `<section class="view">
      <div class="vhead"><div><h2>歌单</h2><p class="vsub">${S.playlists.length} 个歌单</p></div>
        <div class="vacts"><button type="button" class="btn ghost icon-only" data-act="new-playlist" title="新建歌单" aria-label="新建歌单">${I.plus}</button><button type="button" class="btn ghost icon-only" data-act="import-playlist" title="导入歌单（网易云 / QQ 分享链接）" aria-label="导入歌单">${I.download}</button></div></div>
      <div class="mini-list">
        ${S.playlists.map((p) => `<div class="pl-line">
          <button type="button" class="src-row as-btn" data-view="playlist:${p.id}">
            ${I.list}<span class="s-grow"><span class="s-name">${esc(p.name)}</span></span>
            <span class="form-msg">${p.tracks.length} 首</span></button>
          ${p.tracks.length ? `<button type="button" class="icon-btn pl-play-btn" data-act="play-pl" data-id="${escAttr(p.id)}" title="播放歌单" aria-label="播放歌单">${I.play}</button>` : ''}
          <button type="button" class="icon-btn pl-more-btn" data-act="pl-more" data-id="${escAttr(p.id)}" title="更多操作（重命名 / 导出 / 删除）" aria-label="更多操作">${I.more}</button>
        </div>`).join('')}
      </div>
    </section>`;
  }

  /* ---------------- 导入歌单页：粘贴用户分享出来的公开歌单链接 ---------------- */
  function viewImportPlaylist() {
    const st = S.plImport;
    const preview = st.state === 'ready' ? `
      <div class="import-preview">
        <div class="ip-head">
          <div class="field" style="flex:1"><label for="import-name">歌单名称</label><input id="import-name" maxlength="40" value="${escAttr(st.name)}"></div>
          <button type="button" class="btn primary" data-act="save-playlist">${I.download}<span>导入 ${st.tracks.length} 首</span></button>
        </div>
        <div class="form-msg">来自${st.server === 'tencent' ? 'QQ 音乐' : '网易云'} · 共 ${st.tracks.length} 首</div>
        <div class="ip-list">${st.tracks.slice(0, 30).map((t, i) => `<div class="ip-row"><span class="ip-idx">${i + 1}</span><span class="ip-main"><b>${esc(t.title)}</b><small>${esc(t.artist)}</small></span></div>`).join('')}${st.tracks.length > 30 ? `<div class="ip-more">……还有 ${st.tracks.length - 30} 首</div>` : ''}</div>
      </div>` : '';
    return `<section class="view">
      <div class="vhead"><div><h2>导入歌单</h2><p class="vsub">网易云 / QQ 音乐公开歌单</p></div><div class="vacts">${infoBtn('importpl')}</div></div>
      <div class="import-card">
        <div class="import-row">
          <input id="import-link" type="text" placeholder="粘贴分享出来的歌单链接，例如 music.163.com/#/playlist?id=… 或 y.qq.com/n/ryqq/playlist/…" autocomplete="off" spellcheck="false" value="${escAttr(st.link || '')}">
          <button type="button" class="btn primary" data-act="parse-playlist">${st.state === 'loading' ? '<span class="spinner"></span>' : I.search}<span>解析</span></button>
        </div>
        <div class="form-msg ${st.state === 'error' ? 'err' : st.state === 'ready' ? 'ok' : ''}" id="import-msg">${esc(st.msg || '')}</div>
        ${preview}
        <div class="import-restore"><span>已有备份？</span><button type="button" class="btn ghost" data-act="restore-json">${I.folder}<span>从备份恢复</span></button><button type="button" class="btn ghost" data-act="restore-m3u">${I.list}<span>从 M3U 导入</span></button></div>
      </div>
    </section>`;
  }

  async function parseImportPlaylist() {
    if (S.plImport.state === 'loading') return;
    const raw = ($('#import-link') && $('#import-link').value || '').trim();
    const parsed = parsePlaylistLink(raw);
    if (!parsed) {
      S.plImport = { state: 'error', link: raw, server: '', id: '', name: '', tracks: [],
        msg: '没认出这是歌单链接，请粘贴网易云或 QQ 音乐分享出来的公开歌单链接（或纯网易云歌单 ID）' };
      renderMain(); return;
    }
    const platform = parsed.server === 'tencent' ? 'QQ 音乐' : '网易云';
    S.plImport = { state: 'loading', link: raw, server: parsed.server, id: parsed.id, name: '', tracks: [],
      msg: `正在通过 Meting 读取${platform}歌单曲目…` };
    renderMain();
    try {
      let tracks = await fetchPlaylist(parsed.server, parsed.id);
      if (!tracks.length) {
        const cs = S.meting.find((c) => c.server === parsed.server);
        if (cs) tracks = await fetchPlaylist(parsed.server, parsed.id, cs.base);
      }
      if (!tracks.length) throw new Error('这个歌单没有可读取的歌曲（可能未公开或已失效）');
      S.plImport = {
        state: 'ready', link: raw, server: parsed.server, id: parsed.id,
        name: platform + '歌单 ' + parsed.id, tracks,
        msg: `已解析 ${tracks.length} 首，确认歌单名后点「导入」保存`,
      };
    } catch (e) {
      S.plImport = { state: 'error', link: raw, server: parsed.server, id: parsed.id, name: '', tracks: [],
        msg: '读取失败：' + ((e && e.message) || String(e)) };
    }
    if (S.view === 'import-playlist') renderMain();
  }

  function saveImportedPlaylist() {
    const st = S.plImport;
    if (st.state !== 'ready' || !st.tracks.length) return;
    const nameEl = $('#import-name');
    const name = String((nameEl && nameEl.value || st.name || '').trim()).slice(0, 40) || '导入歌单';
    const tracks = st.tracks.slice(0, 500);
    const p = { id: 'pl_' + uid(), name, tracks };
    S.playlists.unshift(p);
    ls.set('playlists', S.playlists);
    S.plImport = { state: 'idle', link: '', server: '', id: '', name: '', tracks: [], msg: '' };
    renderShellNav();
    switchView('playlist:' + p.id);
    toast('已导入《' + name + '》' + tracks.length + ' 首' + (st.tracks.length > 500 ? '（超出 500 首的部分已省略）' : ''));
  }

  /* ---------------- 导出歌单 / 我的收藏：M3U 播放列表 + JSON 备份 ---------------- */
  const safeFileName = (s) => String(s || 'Ausic歌单').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 60) || 'Ausic歌单';
  function downloadText(name, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function openExportModal(kind, name, tracks) {
    const list = tracks || [];
    if (!list.length) { toast('这个列表还没有歌，导出不了'); return; }
    S.exportData = { kind, name, tracks: list };
    const isRadio = kind === 'radioFav' || kind === 'radioCustom';
    const label = isRadio ? (kind === 'radioCustom' ? '自定义电台' : '我的电台收藏') : (kind === 'favorites' ? '我的收藏' : '歌单');
    const unit = isRadio ? '个电台' : '首';
    const m3uTip = isRadio
      ? '.m3u8，直播流列表，VLC / PotPlayer 可播；可再导回 Ausic'
      : '.m3u8，VLC / PotPlayer 可播；仅含有直链的曲目，链接可能过期';
    const jsonTip = isRadio
      ? '.json，完整保留电台信息，可导回 Ausic'
      : '.json，完整保留歌名、歌手、来源与歌词，可导回 Ausic';
    openModal('导出' + label, `
      <div class="export-card">
        <p class="export-tip"><b>${esc(name)}</b> · 共 ${list.length} ${unit}，选择格式保存到本机：</p>
        <button type="button" class="export-opt" data-act="export-m3u">${I.list}<span><b>导出 M3U 播放列表</b><small>${m3uTip}</small></span></button>
        <button type="button" class="export-opt" data-act="export-json">${I.download}<span><b>导出 JSON 备份</b><small>${jsonTip}</small></span></button>
      </div>`, '');
  }
  function doExportM3U() {
    const ex = S.exportData;
    if (!ex) return;
    const lines = ['#EXTM3U', '#PLAYLIST:' + String(ex.name).replace(/\r?\n/g, ' '), '# Generated by Ausic'];
    let count = 0, skipped = 0;
    for (const t of ex.tracks) {
      const u = t && (t.url || t._apiUrl);
      if (!u || !/^https?:\/\//i.test(u)) { skipped++; continue; }
      const sec = Number(t.dur) > 0 ? Math.round(t.dur) : -1;
      const label = (t.artist ? String(t.artist).replace(/\r?\n/g, ' ') + ' - ' : '')
        + String(t.title || '未知歌曲').replace(/\r?\n/g, ' ');
      lines.push('#EXTINF:' + sec + ',' + label, u);
      count++;
    }
    if (!count) { toast('这些歌暂时没有可导出的音频直链，请改用 JSON 备份'); return; }
    downloadText(safeFileName(ex.name) + '.m3u8', '\ufeff' + lines.join('\r\n') + '\r\n', 'audio/x-mpegurl;charset=utf-8');
    closeModal();
    toast('已导出 M3U：' + count + ' 首' + (skipped ? '（' + skipped + ' 首无直链已跳过）' : ''));
  }
  function doExportJSON() {
    const ex = S.exportData;
    if (!ex) return;
    const payload = {
      app: 'Ausic', version: 1, kind: ex.kind,
      name: ex.name, exportedAt: new Date().toISOString(), tracks: ex.tracks,
    };
    downloadText(safeFileName(ex.name) + '-ausic.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    closeModal();
    toast('已导出 JSON 备份：' + ex.tracks.length + ' 首');
  }
  function pickRestoreJSON() {
    if (DK && DK.isDesktop) {
      // 桌面客户端走原生文件对话框，不再用 <input type=file>（WebView 会在选择前弹「上传到此站点」）；
      // 手机壳（Android / iOS）没有原生对话框桥，须走 <input type=file> 调起系统文件选择器
      DK.pickFiles('json', false).then(async (paths) => {
        if (!paths.length) return;
        try {
          const text = new TextDecoder('utf-8').decode(await DK.readFile(paths[0]));
          restoreJSON(text, fileNameOf(paths[0]));
        } catch (e) { toast('读取文件失败'); }
      });
      return;
    }
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json,application/json';
    inp.addEventListener('change', () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => restoreJSON(String(reader.result || ''), f.name);
      reader.onerror = () => toast('读取文件失败');
      reader.readAsText(f, 'utf-8');
    });
    inp.click();
  }
  function restoreJSON(text, filename) {
    let d;
    try { d = JSON.parse(text); } catch (err) { toast('文件不是有效的 JSON'); return; }
    if (!d || d.app !== 'Ausic' || !Array.isArray(d.tracks)) { toast('这不是 Ausic 导出的歌单备份'); return; }
    const seen = new Set(), tracks = [];
    for (const t of d.tracks.slice(0, 500)) {
      if (!t || typeof t !== 'object' || !t.title || !t.key || seen.has(t.key)) continue;
      seen.add(t.key); tracks.push(t);
    }
    if (!tracks.length) { toast('备份里没有可恢复的曲目'); return; }
    if (d.kind === 'favorites') {
      const keys = new Set(S.favorites.map((x) => x.key));
      let added = 0;
      for (const t of tracks) if (!keys.has(t.key)) { S.favorites.unshift(t); keys.add(t.key); added++; }
      ls.set('favorites', S.favorites);
      renderNowPlaying(); renderMain();
      toast('已恢复 ' + added + ' 首到我的收藏' + (added < tracks.length ? '（其余已存在）' : ''));
    } else if (d.kind === 'radioFav' || d.kind === 'radioCustom') {
      if (!window.MusicRadio || !window.MusicRadio.restoreTracks) { toast('电台模块尚未就绪'); return; }
      const added = window.MusicRadio.restoreTracks(d.kind, tracks);
      toast('已恢复 ' + added + ' 个电台到' + (d.kind === 'radioCustom' ? '自定义电台' : '我的电台收藏')
        + (added < tracks.length ? '（其余已存在）' : ''));
    } else {
      const name = String(d.name || baseName(filename) || '恢复的歌单').slice(0, 40);
      const p = { id: 'pl_' + uid(), name, tracks };
      S.playlists.unshift(p);
      ls.set('playlists', S.playlists);
      renderShellNav(); switchView('playlist:' + p.id);
      toast('已从备份恢复《' + name + '》' + tracks.length + ' 首');
    }
  }

  /* ---------------- M3U 导回：解析 #EXTINF + 地址行，选择落到歌单或电台 ---------------- */
  function parseM3U(text) {
    const raw = String(text || '').replace(/^\ufeff/, '');
    let name = '';
    const entries = [], seen = new Set();
    let pending = null;
    const clean = (s) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim();
    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      if (s[0] === '#') {
        if (/^#EXTINF\s*:/i.test(s)) {
          const body = s.slice(s.indexOf(':') + 1);
          const comma = body.indexOf(',');
          const dur = Number(body.slice(0, comma < 0 ? undefined : comma).trim());
          const label = clean(comma < 0 ? '' : body.slice(comma + 1));
          const parts = label.match(/^(.*?)\s+-\s+(.*)$/);
          pending = {
            title: parts ? clean(parts[2]) : label,
            artist: parts ? clean(parts[1]) : '',
            dur: dur > 0 ? Math.round(dur) : 0,
          };
        } else if (/^#PLAYLIST\s*:/i.test(s)) {
          name = clean(s.slice(s.indexOf(':') + 1));
        }
        continue;
      }
      if (!/^https?:\/\//i.test(s) || seen.has(s) || entries.length >= 500) { pending = null; continue; }
      seen.add(s);
      entries.push({ title: pending && pending.title ? pending.title : '未命名', artist: pending ? pending.artist : '', dur: pending ? pending.dur : 0, url: s });
      pending = null;
    }
    return { name, entries };
  }

  function pickRestoreM3U() {
    if (DK && DK.isDesktop) {
      DK.pickFiles('m3u', false).then(async (paths) => {
        if (!paths.length) return;
        try {
          const text = new TextDecoder('utf-8').decode(await DK.readFile(paths[0]));
          openM3UModal(text, fileNameOf(paths[0]));
        } catch (e) { toast('读取文件失败'); }
      });
      return;
    }
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl';
    inp.addEventListener('change', () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => openM3UModal(String(reader.result || ''), f.name);
      reader.onerror = () => toast('读取文件失败');
      reader.readAsText(f, 'utf-8');
    });
    inp.click();
  }

  function openM3UModal(text, filename) {
    const d = parseM3U(text);
    if (!d.entries.length) { toast('这个 M3U 里没有可导入的 http(s) 地址'); return; }
    d.name = d.name || baseName(filename) || '导入的 M3U';
    S.m3uPending = d;
    const preview = d.entries.slice(0, 5).map((e) => `<div class="ip-row"><span class="ip-main"><b>${esc(e.title)}</b><small>${esc(e.artist || e.url)}</small></span></div>`).join('')
      + (d.entries.length > 5 ? `<div class="ip-more">……还有 ${d.entries.length - 5} 条</div>` : '');
    openModal('从 M3U 导入', `
      <div class="export-card">
        <p class="export-tip">解析到 <b>${d.entries.length}</b> 条地址（来自 <b>${esc(d.name)}</b>），选择导回位置：</p>
        <button type="button" class="export-opt" data-act="m3u-apply" data-target="playlist">${I.list}<span><b>新建为歌单</b><small>按直链保存；无封面与歌词，旧直链可能过期</small></span></button>
        <button type="button" class="export-opt" data-act="m3u-apply" data-target="radioFav">${I.radio}<span><b>导入到「我的电台收藏」</b><small>按地址去重合并到电台收藏</small></span></button>
        <button type="button" class="export-opt" data-act="m3u-apply" data-target="radioCustom">${I.radio}<span><b>导入到「自定义电台」</b><small>添加到自定义电台</small></span></button>
        <div class="ip-list">${preview}</div>
      </div>`, '');
  }

  function applyM3U(target) {
    const d = S.m3uPending;
    if (!d) return;
    if ((target === 'radioFav' || target === 'radioCustom')) {
      if (!window.MusicRadio || !window.MusicRadio.restoreTracks) { toast('电台模块尚未就绪'); return; }
      const tracks = d.entries.map((e) => ({
        key: 'radio:m3u:' + e.url, title: e.title, artist: e.artist, cover: '',
        url: e.url, codec: '', hls: /\.m3u8(?:[?#]|$)/i.test(e.url),
      }));
      const added = window.MusicRadio.restoreTracks(target, tracks);
      toast('已导入 ' + added + ' 个电台到' + (target === 'radioCustom' ? '自定义电台' : '我的电台收藏')
        + (added < tracks.length ? '（其余已存在）' : ''), 3600);
    } else {
      const name = String(d.name || '导入的 M3U').slice(0, 40);
      const tracks = d.entries.map((e) => ({
        key: 'link:m3u:' + e.url, source: 'link', id: '',
        title: e.title, artist: e.artist || '未知歌手', album: '', cover: '',
        tier: '', qtag: '', dur: e.dur || null, url: e.url, lrcUrl: '', lrcText: '',
      }));
      const p = { id: 'pl_' + uid(), name, tracks };
      S.playlists.unshift(p);
      ls.set('playlists', S.playlists);
      closeModal();
      renderShellNav(); switchView('playlist:' + p.id);
      toast('已从 M3U 恢复《' + name + '》' + tracks.length + ' 首', 3600);
    }
    S.m3uPending = null;
    if (target === 'radioFav' || target === 'radioCustom') closeModal();
  }

  function viewPlaylist(id) {
    const p = S.playlists.find((x) => x.id === id);
    if (!p) return `<section class="view"><div class="empty"><div class="eic">${I.info}</div><b>歌单不存在</b><p>它可能已经被删除了</p></div></section>`;
    return `<section class="view has-detail-head">
      <div class="vhead">
        <div><h2>${esc(p.name)}</h2><p class="vsub">${p.tracks.length} 首</p></div>
        <div class="vacts">
          ${p.tracks.length ? `<button type="button" class="btn primary" data-act="play-pl" data-id="${p.id}">${I.play}<span>播放全部</span></button>` : ''}
          <button type="button" class="btn ghost icon-only" data-act="pl-more" data-id="${p.id}" title="更多操作（重命名 / 导出 / 删除）" aria-label="更多操作">${I.more}</button>
        </div>
      </div>
      ${p.tracks.length
        ? `<div class="list">${p.tracks.map((t, i) => rowHTML(t, i)).join('')}</div>`
        : `<div class="empty"><div class="eic">${I.list}</div><b>这个歌单还是空的</b><p>在搜索结果或本地音乐里，点歌曲右侧的「＋」把它加进来</p></div>`}
    </section>`;
  }

  /* 自定义音源页的详细说明收进 ⓘ 弹窗，主界面只留一句话 */
  const SRC_INFO = {
    builtin: {
      title: '内置在线音源说明',
      body: `<p>搜索、取链、歌词全部在浏览器里直接请求公开接口，不需要自建后端。</p>
        <p><b>网易云</b>：搜索 vkeys.cn · 取链 qijieya · 歌词 vkeys / lrclib 兜底。<br>
        <b>QQ 音乐</b>：搜索、取链、歌词均走 vkeys.cn，lrclib 兜底。<br>
        <b>酷我</b>：搜索走 oiapi.net（公开接口）；取链只能靠洛雪脚本，脚本报名 <code>kw</code> 后「酷我」会自动出现在搜索页的音源标签里。</p>
        <p>代价是：会员歌曲拿不到直链，播放器会自动尝试洛雪脚本音源、再自动换到另一个平台找同款。关掉「自动换平台」后，QQ 音乐 / 酷我的歌拿不到直链就只提示失败，不再自动跳到网易云 / QQ。</p>`,
    },
    meting: {
      title: 'Meting 兼容服务说明',
      body: `<p>内置 Meting 服务（api.qijieya.cn）支持 <code>?type=playlist</code> 读取网易云 / QQ 音乐分享的公开歌单，点「歌单 → 导入歌单」就是用它；另有 <code>?type=search</code>、<code>?type=url</code>、<code>?type=lrc</code>、<code>?type=pic</code>。</p>
        <p>你也可以填入自己部署（或别人公开提供）的 Meting 兼容地址：添加后会作为可选音源出现在搜索页标签里，内置歌单读取失败时也会用它重试。</p>`,
    },
    lx: {
      title: '洛雪音乐音源（脚本）说明',
      body: `<p>支持洛雪音乐「自定义源」的 <code>.js</code> 脚本，<b>贴链接在线导入</b>（如 <code>…/keep-alive/render_api.js</code>），也可以<b>选本地文件</b>。播放器会模拟 <code>lx</code> 宿主来运行它，用它给网易云 / QQ 音乐 / 酷我的歌取直链。脚本报名了 <code>kw</code> 时，搜索页会自动多出「酷我」音源标签。</p>
        <p><b>注意：</b>脚本本身<b>只提供取链，不提供搜索</b>（洛雪协议里就没有搜索）——搜索靠播放器内置渠道。所以就算脚本测不通，搜索页仍会看到「酷我」结果（那是内置酷我搜索接口给的），只是点播时脚本取不到链，会自动换到网易云 / QQ 同款。</p>
        <p>脚本要访问的后端还必须允许浏览器跨域，多数脚本后端（如 <code>render_api.js</code> 用的 lxmusicapi.onrender.com）没开跨域或已限流，纯静态网页里会失败，点「测一测」可提前看结果。</p>
        <p><b>订阅 JSON 里的 MusicFree 插件</b>（<code>module.exports</code> 导出，如 keep-alive 的 myPlugins.json）浏览器里跑不了：它依赖 axios / cheerio 等库，请求的接口也不允许浏览器跨域，纯静态网页无解——同仓库的洛雪脚本 <code>render_api.js</code> 才是本播放器能用的格式。另外浏览器里脚本只能直接请求允许跨域的接口，用到 <code>lx.utils.crypto</code> 的会报错；脚本来自你信任的来源才加载。</p>`,
    },
    link: {
      title: '直链曲目说明',
      body: `<p>手里有音频直链（自己的 NAS、对象存储、朋友给的地址）时，填进来就当一首歌播。</p>
        <p>歌词可以给地址（<code>https://…/song.lrc</code>），也可以直接粘贴多行 LRC 文本（<code>[00:12.00]歌词…</code>）。</p>`,
    },
    appearance: {
      title: '外观模式说明',
      body: `<p>「自动」跟随系统深浅色；在 Aunger OS 里跟随 OS 主题。也可以固定为浅色或深色。</p>
        <p>选择后立即生效，并保存在这台设备上。</p>`,
    },
    pad: {
      title: '车机横屏兼容模式说明',
      body: `<p>面向老安卓车机那种超扁小横屏（如 1920×720）：开启后把手机端四个页面搬过来，底部导航改成<b>左侧竖向四栏</b>，按钮、文字、图标整体放大，方便触控。</p>
        <p><b>自动</b>：宽 ≥ 1000、高 ≤ 760、横屏且粗指针或 Android UA 时自动生效，普通桌面不会误伤。<br>
        <b>开启 / 关闭</b>：在这台设备上强制打开或关闭。</p>
        <p>也可以直接打开 <code>Ausic/pad/</code>（等价于 <code>?pad=1</code>）临时强制进入；进设置选「关闭」会清掉直链强制并退回原样。车机播放页「车载模式」在兼容模式下仍占满全屏。</p>`,
    },
    accent: {
      title: '主题颜色说明',
      body: `<p>默认橙色，与深浅模式自由组合；用于按钮、高亮、进度条等强调色。</p>
        <p>选择后立即生效，并保存在这台设备上。</p>`,
    },
    quality: {
      title: '音质说明',
      body: `<p>只影响在线歌曲的取链音质：标准 128k 更省流量；高品质 320k 为默认，与原有播放一致；无损 FLAC 单曲约 20–60 MB。</p>
        <p>QQ 音乐与自定义音源由接口按可用音质返回，不受此项影响。切换后从下一首开始生效。</p>`,
    },
    sound: {
      title: '音效说明',
      body: `<p>用内置均衡器给声音加一点味道，全部在本地用 Web Audio 实时处理，不上传、不改文件；默认「原声」不做任何修饰。</p>
        <p>只对网易云在线歌曲与本地文件生效；QQ 音乐、自定义音源、电台与直链维持原样。戴着耳机效果最明显，切换后当前歌曲会原地重接（保持进度）。</p>`,
    },
    cache: {
      title: '离线缓存说明',
      body: `<p>开启后，播放过的在线歌曲会在本机留一份，下次直接读本地、断网也能听；本地导入与电台直播流不占缓存。</p>
        <p>超出上限时自动清理最久没听的歌曲；关闭后不再缓存新歌，已缓存的仍可管理或导出。</p>`,
    },
    importpl: {
      title: '导入歌单说明',
      body: `<p>在网易云音乐或 QQ 音乐里打开歌单 → 点「分享」→「复制链接」，粘贴进来即可；也支持直接粘贴网易云歌单 ID。</p>
        <p>仅支持公开歌单，私密歌单请先设为公开。曲目由内置 Meting 服务读取，只把歌名、歌手保存在本机，不登录、不上传。</p>`,
    },
    radioimport: {
      title: '导入电台说明',
      body: `<p>添加自己的直播流：HTTPS 的 MP3 / AAC / OGG 直链最稳；HLS（.m3u8）仅在 Safari 原生可播。</p>
        <p>也可从 M3U 播放列表或 JSON 备份导回，地址只存在这台设备的浏览器里，不会上传。</p>`,
    },
  };
  const infoBtn = (id) => `<button type="button" class="info-btn" data-act="src-info" data-info="${id}" title="查看详细说明" aria-label="查看详细说明">?</button>`;

  function viewSources() {
    const builtin = availableSources().filter((id) => id !== 'kuwo').map((id) => {
      const b = BUILTIN[id];
      return `<div class="src-row"><span class="sb sb-${b.tone}">${b.name}</span>
        <span class="s-grow s-meta">公开接口</span>
        <span class="s-ok">已接入</span></div>`;
    }).join('') + `<div class="src-row"><span class="sb sb-kw">酷我</span>
        <span class="s-grow s-meta">公开搜索 · 取链需洛雪脚本</span>
        <span class="s-ok">${lxHas('kw') ? '搜索已开启' : '待脚本'}</span></div>`;

    const metingRows = S.meting.length ? S.meting.map((cs) => `<div class="src-row">
        <span class="sb sb-cus">${esc(cs.name)}</span>
        <span class="s-grow s-meta">${esc(cs.base)} · ${esc(cs.server)}</span>
        <button type="button" class="btn sm danger" data-act="del-meting" data-id="${escAttr(cs.id)}">移除</button>
      </div>`).join('') : '';

    const lxLabel = (x) => LX_LABEL[x] || x;
    const lxRows = S.lxSaved.length ? S.lxSaved.map((item) => {
      const live = S.lx.find((p) => p.id === item.id);
      const st = S.lxStatus[item.id];
      let meta;
      if (live) {
        const usable = live.platforms.filter((x) => x === 'wy' || x === 'tx' || x === 'kw').map(lxLabel);
        meta = `报名平台：${live.platforms.map(lxLabel).join('、') || '无'}` +
          (usable.length ? ` · 可用于：${usable.join('、')}` : ' · 暂无可用平台');
      } else {
        meta = st && st.indexOf('fail') === 0 ? '加载失败：' + esc(st.slice(5)) : '尚未初始化';
      }
      const testBadge = live && S.lxTest[item.id] === 'fail' ? '<span class="s-bad" title="上次点「测一测」时脚本后端在浏览器里取不到直链">测一测：不通</span>'
        : live && S.lxTest[item.id] === 'ok' ? '<span class="s-ok">测一测：通</span>' : '';
      return `<div class="src-row">
        <span class="sb sb-cus">${esc(item.name)}</span>
        <span class="s-grow s-meta" title="${escAttr(meta)}">${meta}</span>
        ${testBadge}
        ${live ? `<button type="button" class="btn sm" data-act="test-lx" data-id="${escAttr(item.id)}" title="用脚本给各个平台试取一首歌的直链，看看它的后端在浏览器里通不通">测一测</button>` : ''}
        <button type="button" class="btn sm danger" data-act="del-lx" data-id="${escAttr(item.id)}">移除</button>
      </div>`;
    }).join('') : '';

    const candRows = (S.lxCand || []).length ? S.lxCand.map((c, i) => {
      const kindHtml = c.kind === 'lx' ? '<span class="s-ok">洛雪脚本</span>'
        : c.kind === 'mf' ? '<span class="badge b-q" title="MusicFree 插件：依赖 axios / cheerio 等库，接口也不允许浏览器跨域，纯静态网页跑不了">MusicFree 插件 · 不支持</span>'
          : c.kind === 'unknown' ? '<span class="badge b-q">无法识别</span>'
            : '<span class="s-meta">识别中…</span>';
      return `<div class="src-row">
          <span class="sb sb-cus">${esc(c.name || nameFromUrl(c.url))}</span>
          <span class="s-grow s-meta">${c.version ? 'v' + esc(c.version) + ' · ' : ''}${esc(c.url)}</span>
          ${kindHtml}
          ${c.kind === 'lx' ? `<button type="button" class="btn sm primary" data-act="import-cand" data-i="${i}">导入</button>` : ''}
        </div>`;
    }).join('') : '';

    const linkRows = S.links.length ? S.links.map((t, i) => `<div class="src-row">
        <span class="sb sb-cus">直链</span>
        <span class="s-grow"><span class="s-name">${esc(t.title)}</span> <span class="s-meta">${esc(t.artist || '')}</span></span>
        <button type="button" class="btn sm" data-act="play-link" data-i="${i}">${I.play}<span>播放</span></button>
        <button type="button" class="btn sm danger" data-act="del-link" data-id="${escAttr(t.key)}">移除</button>
      </div>`).join('') : '';

    return `<section class="view">
      <div class="vhead"><div><h2>自定义音源</h2><p class="vsub">内置音源与自定义接入</p></div></div>
      <div class="sources">

        <div class="card">
          <div class="card-h"><h3>内置在线音源</h3><span class="tag">开箱即用</span>${infoBtn('builtin')}</div>
          <div class="mini-list">${builtin}</div>
          <label class="src-row chk-row">
            <input type="checkbox" id="pref-auto-rescue" ${S.prefs.autoRescue !== false ? 'checked' : ''}>
            <span class="s-grow"><span class="s-name chk-t">拿不到直链时，自动去别的平台找同款</span></span>
          </label>
        </div>

        <div class="card">
          <div class="card-h"><h3>Meting 兼容服务</h3><span class="tag">自定义</span>${infoBtn('meting')}</div>
          <div class="form-grid three">
            <div class="field"><label>名称</label><input id="m-name" placeholder="例如：我的 Meting" maxlength="20"></div>
            <div class="field"><label>接口地址</label><input id="m-base" placeholder="https://example.com/meting/" spellcheck="false"></div>
            <div class="field"><label>平台</label><select id="m-server"><option value="netease">网易云</option><option value="tencent">QQ 音乐</option><option value="kuwo">酷我</option><option value="kugou">酷狗</option></select></div>
            <button type="button" class="btn primary" data-act="add-meting">${I.plus}<span>添加</span></button>
          </div>
          ${metingRows ? `<div class="mini-list">${metingRows}</div>` : ''}
        </div>

        <div class="card">
          <div class="card-h"><h3>洛雪音乐音源（脚本）</h3><span class="tag exp">实验性</span>${infoBtn('lx')}</div>
          <div class="lx-url-row">
            <input id="lx-url" type="url" placeholder="贴脚本地址：https://…/render_api.js，或订阅 JSON（{plugins:[{name,url}]}）" spellcheck="false">
            <button type="button" class="btn primary" data-act="import-lx-url">${I.link}<span>在线导入</span></button>
          </div>
          <div class="form-actions">
            <button type="button" class="btn ghost" data-act="pick-lx">${I.upload}<span>选择本地 .js 脚本</span></button>
            <span class="form-msg ${S.lxMsgCls || ''}" id="lx-msg">${esc(S.lxMsg || '')}</span>
          </div>
          ${candRows ? `<div class="mini-list">${candRows}</div>` : ''}
          ${lxRows ? `<div class="mini-list">${lxRows}</div>` : ''}
        </div>

        <div class="card">
          <div class="card-h"><h3>直链曲目</h3><span class="tag">自建</span>${infoBtn('link')}</div>
          <div class="form-grid">
            <div class="field"><label>歌名</label><input id="l-title" placeholder="歌名" maxlength="60"></div>
            <div class="field"><label>歌手（可选）</label><input id="l-artist" placeholder="歌手" maxlength="40"></div>
            <div class="field"><label>音频地址</label><input id="l-url" placeholder="https://…/song.mp3" spellcheck="false"></div>
            <div class="field wide"><label>歌词（可选）</label><textarea id="l-lrc" rows="2" placeholder="歌词地址 https://…/song.lrc，或直接粘贴多行 LRC 文本（[00:12.00]歌词…）" spellcheck="false"></textarea></div>
          </div>
          <div class="form-actions"><button type="button" class="btn primary" data-act="add-link">${I.plus}<span>添加</span></button><span class="form-msg" id="link-msg"></span></div>
          ${linkRows ? `<div class="mini-list">${linkRows}</div>` : ''}
        </div>

      </div>
    </section>`;
  }

  /* 桌面二级页返回「设置」的面包屑；手机端不生成任何节点 */
  function deskBackHTML(v) {
    if (!isWide()) return '';
    const arrow = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg>';
    if (v === 'import-playlist') return `<div class="desk-back"><button type="button" data-view="playlists">${arrow}<span>返回歌单</span></button></div>`;
    if (v === 'radio-import') return `<div class="desk-back"><button type="button" data-view="radio" data-tab="custom">${arrow}<span>返回自定义电台</span></button></div>`;
    if (v !== 'sources' && v !== 'about' && v !== 'appearance' && v !== 'accent' && v !== 'quality' && v !== 'sound' && v !== 'cache') return '';
    return `<div class="desk-back"><button type="button" data-view="settings">${arrow}<span>返回设置</span></button></div>`;
  }

  function renderMain() {
    const main = $('#main');
    let v = S.view;
    if (v === 'radio-custom') { S.view = v = 'radio'; S.radio.tab = 'custom'; } // 旧入口兼容
    let html;
    if (v === 'search') html = viewSearch();
    else if (v === 'mine') html = viewMine();
    else if (v === 'settings') html = isWide() ? viewSettingsDesk() : viewSettings();
    else if (v === 'radio' || v === 'radio-fav' || v === 'radio-import') html = window.MusicRadio ? window.MusicRadio.view(S) : viewSearch();
    else if (v === 'local') html = viewLocal();
    else if (v === 'favorites') html = viewFavorites();
    else if (v === 'playlists') html = viewPlaylists();
    else if (v === 'import-playlist') html = viewImportPlaylist();
    else if (v.indexOf('playlist:') === 0) html = viewPlaylist(v.slice(9));
    else if (v === 'sources') html = viewSources();
    else if (v === 'about') html = viewAbout();
    else if (v === 'appearance') html = viewAppearance();
    else if (v === 'accent') html = viewAccent();
    else if (v === 'quality') html = viewQuality();
    else if (v === 'sound') html = viewSound();
    else if (v === 'cache') html = viewCache();
    else html = viewSearch();
    main.classList.toggle('desk-sub', isWide() && (v === 'sources' || v === 'radio-import' || v === 'import-playlist' || v === 'about' || v === 'appearance' || v === 'accent' || v === 'quality' || v === 'sound' || v === 'cache'));
    main.innerHTML = deskBackHTML(v) + mineHeaderHTML() + html;
    if (DK && (v === 'settings' || v === 'cache')) refreshDkSettings();
    syncRows();
  }

  /* 只同步「正在播放」的行状态，不重绘列表（保住滚动位置） */
  function syncFavRows() {
    $$('.row[data-key]:not(.r-row)').forEach((row) => {
      const acts = row.querySelector('.row-acts');
      const fb = acts && acts.querySelector('.row-act[data-act="fav"]');
      if (!acts || !fb) return;
      const fav = isFav({ key: row.dataset.key });
      const was = fb.classList.contains('on');
      fb.classList.toggle('on', fav);
      fb.innerHTML = fav ? I.heartFill : I.heart;
      fb.title = fav ? '取消收藏' : '收藏';
      acts.classList.toggle('has-fav', fav);
      if (fav && !was) {
        fb.classList.remove('pop');
        void fb.offsetWidth;
        fb.classList.add('pop');
        setTimeout(() => fb.classList.remove('pop'), 340);
      }
    });
  }

  function syncRows() {
    $$('.row[data-key]').forEach((row) => {
      const on = !!(S.current && row.dataset.key === S.current.key);
      row.classList.toggle('playing', on);
      const btn = row.querySelector('.row-play');
      if (btn) btn.innerHTML = on && S.playing && !S.loading ? I.pause : I.play;
    });
    syncFavRows();
    $$('.dir-row[data-key]').forEach((row) => {
      const on = !!(S.current && row.dataset.key === S.current.key);
      row.classList.toggle('playing', on);
      const btn = row.querySelector('.dir-play');
      if (btn) btn.innerHTML = on && S.playing && !S.loading ? I.pause : I.play;
    });
  }

  /* ============================================================
   * 歌词
   * ============================================================ */
  function parseLrc(text) {
    const out = [];
    const tagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,4}))?\]/g;
    for (const raw of String(text || '').split(/\r?\n/)) {
      let m, last = 0;
      const times = [];
      tagRe.lastIndex = 0;
      while ((m = tagRe.exec(raw))) {
        const frac = m[3] ? parseFloat('0.' + m[3]) : 0;
        times.push((+m[1]) * 60 + (+m[2]) + frac);
        last = tagRe.lastIndex;
      }
      const txt = raw.slice(last).trim();
      if (!times.length || !txt) continue;
      for (const t of times) out.push({ t, text: txt });
    }
    out.sort((a, b) => a.t - b.t);
    return out.filter((l, i) => i === 0 || l.t !== out[i - 1].t || l.text !== out[i - 1].text);
  }

  function buildLyric(lrc, trans) {
    const lines = parseLrc(lrc);
    if (!lines.length) return [];
    const tr = trans ? parseLrc(trans) : [];
    if (tr.length) {
      for (const l of lines) {
        for (const x of tr) {
          if (Math.abs(x.t - l.t) < 0.45) { if (x.text && x.text !== l.text) l.sub = x.text; break; }
        }
      }
    }
    return lines;
  }

  function renderLyric() {
    const box = $('#lyrics-inner');
    const L = S.lyric;
    if (!S.current) {
      box.innerHTML = `<div class="lyrics-empty">${I.note}<b>还没有在播放的歌</b><span>搜一首歌或导入本地音乐，歌词会跟着滚</span></div>`;
      syncCarLyric(); return;
    }
    if (S.current.radio) {
      box.innerHTML = `<div class="lyrics-empty">${I.radio}<b>电台直播</b><span>直播流没有滚动歌词，用「播放队列」切换电台吧</span></div>`;
      syncCarLyric(); return;
    }
    if (L.status === 'loading') {
      box.innerHTML = `<div class="lyrics-empty"><span class="spinner"></span><span>正在找歌词…</span></div>`;
      syncCarLyric(); return;
    }
    if (L.status !== 'ok' || !L.lines.length) {
      box.innerHTML = `<div class="lyrics-empty">${I.note}<b>暂无歌词</b><span>《${esc(S.current.title)}》没有匹配到滚动歌词，安静听歌吧</span></div>`;
      syncCarLyric(); return;
    }
    box.innerHTML = L.lines.map((l, i) =>
      `<div class="lyr" data-lyr="${i}" data-t="${l.t}"><span class="lyr-main">${esc(l.text)}</span>${l.sub ? `<span class="lyr-sub">${esc(l.sub)}</span>` : ''}</div>`
    ).join('');
    const boxEl = $('#lyrics');
    boxEl.scrollTop = 0;
    syncCarLyric();
  }

  function scrollLyricTo(el) {
    if (Date.now() - lyricUserScrollAt < 3500) return;
    const box = $('#lyrics');
    const target = el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2;
    box.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
  }

  function syncLyricIndex(t) {
    const lines = S.lyric.lines;
    if (!lines.length || S.lyric.status !== 'ok') return;
    let lo = 0, hi = lines.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= t + 0.18) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx === S.lyric.active) return;
    S.lyric.active = idx;
    syncCarLyric();
    const box = $('#lyrics');
    const prev = box.querySelector('.lyr.active');
    if (prev) prev.classList.remove('active');
    const cur = idx >= 0 ? box.querySelector(`.lyr[data-lyr="${idx}"]`) : null;
    if (cur) { cur.classList.add('active'); scrollLyricTo(cur); }
  }

  function cacheLyric(key, obj) {
    if (!ls.set('lyric:' + key, obj)) return;
    if (lyricCacheIndex.indexOf(key) === -1) lyricCacheIndex.push(key);
    while (lyricCacheIndex.length > 120) ls.del('lyric:' + lyricCacheIndex.shift());
    ls.set('lyricIndex', lyricCacheIndex);
  }

  async function loadLyric(track, my) {
    let out = null;
    try {
      if (track.source === 'local') {
        const rec = await idb.get('lyrics', track.key);
        if (rec) out = { lrc: typeof rec === 'string' ? rec : (rec.lrc || ''), trans: '', via: 'local' };
      } else if (track.source === 'link') {
        if (track.lrcText && /\[\d{1,3}:\d{1,2}/.test(track.lrcText)) out = { lrc: track.lrcText, trans: '' };
        else if (track.lrcUrl) { const t = await H.getText(track.lrcUrl); out = { lrc: t, trans: '' }; }
      } else if (track.source === 'meting') {
        const cs = S.meting.find((c) => c.id === track.csId);
        if (cs) out = await metingProvider(cs).lyric(track);
      } else if (BUILTIN[track.source]) {
        const cached = ls.get('lyric:' + track.key, null);
        if (cached && cached.lrc) out = cached;
        else {
          out = await BUILTIN[track.source].lyric(track);
          if (out && out.lrc) cacheLyric(track.key, out);
        }
      }
    } catch (e) { out = null; }
    if (my !== token) return;
    if (!out || !out.lrc) { S.lyric = { status: 'none', lines: [], active: -1, raw: '' }; renderLyric(); syncLockLyric(); return; }
    const lines = buildLyric(out.lrc, out.trans);
    S.lyric = { status: lines.length ? 'ok' : 'none', lines, active: -1, raw: out.lrc };
    renderLyric();
    if (audio.currentTime > 0) syncLyricIndex(audio.currentTime);
    syncLockLyric();
  }

  /* ============================================================
   * 播放引擎：取链 → 播放 → 失败降级（洛雪脚本 → 自动换源）
   * ============================================================ */
  function releaseBlobLater(prev) {
    if (prev) setTimeout(() => { try { URL.revokeObjectURL(prev); } catch (e) {} }, 5000);
  }

  // 音质档位也进键：换档后旧档位预取的直链不会被新档位复用
  const streamKey = (t) => String(t.key || '') + '|' + (t.source || '') + '|' + (t.id || '') + '|' + qualityTier();
  function takeStreamCache(t) {
    const k = streamKey(t);
    const hit = streamCache.get(k);
    if (!hit || Date.now() - hit.at > 300000) { streamCache.delete(k); return null; }
    streamCache.delete(k);
    return hit.stream;
  }
  // 在当前曲播放期间就把下一首直链取好：切歌时无需任何 await fetch，避免 iOS 后台丢失手势上下文
  function prefetchNext() {
    if (!S.current || S.current.radio) return;
    const nt = S.queue[nextIndex(1)];
    if (!nt || nt.radio || nt.source === 'local' || nt.source === 'link') return;
    const k = streamKey(nt);
    if (streamCache.has(k) || prefetching.has(k)) return;
    prefetching.add(k);
    withTimeout(resolveStream(nt), 10000, '预取下一首超时').then((st) => {
      if (st && st.url) {
        streamCache.set(k, { stream: st, at: Date.now() });
        while (streamCache.size > 8) streamCache.delete(streamCache.keys().next().value);
        if (cacheableStream(nt, st)) dkCachePut(nt, st.url);   // 桌面端顺手把下一首也缓存好
      }
    }).catch(() => {}).finally(() => prefetching.delete(k));
  }

  async function resolveStream(track) {
    if (track.radio) return { url: track.url };
    if (track.source === 'local') {
      const rec = await idb.get('files', track.key);
      if (!rec) throw new Error('本地音频找不到了（可能被浏览器清理），请重新导入');
      const blob = rec instanceof Blob ? rec : rec.blob;
      if (!blob) throw new Error('本地音频记录损坏，请重新导入');
      const prev = blobUrl;
      blobUrl = URL.createObjectURL(blob);
      releaseBlobLater(prev);
      return { url: blobUrl, quality: '本地文件', verified: true, via: 'local' };
    }
    if (track.source === 'link') return { url: track.url, quality: '直链', verified: false, via: 'link' };
    if (track._apiUrl) return { url: H.https(track._apiUrl), quality: '歌单音源', verified: false, via: 'meting' };
    const tier = qualityTier();   // 设置 → 音质：std / high / lossless，只对在线曲目取链生效
    if (track.source === 'meting') {
      const cs = S.meting.find((c) => c.id === track.csId);
      if (!cs) throw new Error('这个自定义音源已被删除');
      return metingProvider(cs).stream(track, { quality: tier });
    }
    const b = BUILTIN[track.source];
    if (!b) throw new Error('不认识的音源类型');
    return b.stream(track, { quality: tier });
  }

  // 返回 { stream, by, errs }：stream 为 null 时 errs 里带着失败原因，便于直接告诉用户
  async function tryLxStream(track) {
    const lxSrc = MusicLx.SRC_TO_LX[track.source];
    if (!lxSrc) return { stream: null, errs: [] };
    if (!S.lx.length) return { stream: null, errs: [] };
    const errs = [];
    let matched = 0;
    for (const p of S.lx) {
      if (p.platforms.indexOf(lxSrc) === -1) continue;
      matched++;
      // 最近 60 秒刚在取链上失败过（超时 / 跨域被拦）的脚本先跳过，别让换源白白再等 8 秒
      if (S.lxCooldown[p.id] && Date.now() - S.lxCooldown[p.id] < 60000) {
        errs.push(`「${p.name}」刚取链失败过，先跳过`);
        continue;
      }
      try {
        const r = await MusicLx.resolveUrl(p, track);
        if (r && r.url) {
          delete S.lxCooldown[p.id];
          return { stream: r, by: p.name, errs };
        }
        errs.push(`「${p.name}」没有返回链接`);
      } catch (e) {
        const msg = humanizeErr(e);
        errs.push(`「${p.name}」${msg}`);
        if (/超时|无响应|网络请求失败|Failed to fetch/i.test(msg) || (e && (e.name === 'AbortError' || e.name === 'TypeError'))) {
          S.lxCooldown[p.id] = Date.now();
        }
      }
    }
    if (!matched) errs.push(`已加载的脚本都没有报名${LX_LABEL[lxSrc] || lxSrc}（${lxSrc}）`);
    return { stream: null, errs };
  }

  async function rescueSearch(track, other) {
    const title = String(track.title || '').replace(/\s*[\(（\[【].*?[\)）\]】]\s*/g, ' ').trim();
    const artist = H.firstArtist(track.artist);
    const q = [title, artist].filter(Boolean).join(' ');
    if (!q) return null;
    let list = [];
    try { list = await BUILTIN[other].search(q, 1, 8); } catch (e) { return null; }
    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '').replace(/[\(（\[【].*?[\)）\]】]/g, '');
    const want = norm(title);
    if (!want) return null;
    const exact = list.find((t) => norm(t.title) === want);
    if (exact) return exact;
    return list.find((t) => {
      const n = norm(t.title);
      return n && n.length >= 2 && (n.indexOf(want) !== -1 || want.indexOf(n) !== -1);
    }) || null;
  }

  async function playStream(track, stream, my, autoplay) {
    if (my !== token) return;
    // 桌面客户端：离线缓存命中时直接用本地字节播放（即使在线直链已过期/断网）；未命中照常在线播并后台落盘
    let playUrl = stream.url;
    if (cacheableStream(track, stream) && dkCacheOn()) {
      const hit = await DK.cacheGet(track.key);
      if (my !== token) return;
      if (hit) {
        const prev = blobUrl;
        blobUrl = URL.createObjectURL(new Blob([hit], { type: mimeOfUrl(stream.url) }));
        releaseBlobLater(prev);
        playUrl = blobUrl;
      } else {
        dkCachePut(track, stream.url);
      }
    }
    // 音效：网易云（qijieya / gdstudio）/ 本地 / 离线缓存的音频带 CORS 或是同源 blob，切到挂了 Web Audio 图的跨域元素；其余音源（电台、QQ、自定义、外链）回到普通元素照旧直连
    setAudioCors(sndEligible(track, { url: playUrl, via: stream.via }));
    S.stream = stream;
    audioKey = track.key;
    // 播放时持续 loop=避免自然 ended 让 iOS 关闭后台音频会话；切歌由 timeupdate 回绕检测完成
    audio.loop = !track.radio;
    audio.preload = track.radio ? 'none' : 'metadata';
    try {
    if (audioCors && eqCtx && eqCtx.state === 'suspended') { try { eqCtx.resume(); } catch (err) {} }
    audio.src = playUrl;
    if (track.hls && !audio.canPlayType('application/vnd.apple.mpegurl')) {
      toast('HLS 直播流需 Safari 原生播放；Chrome / Edge 通常因跨域限制连不上，建议换 MP3 / AAC 电台', 3600);
    }
    audio.volume = S.prefs.volume;
      audio.muted = !!S.prefs.muted;
      // 直播流 / 失效直链可能让 audio.play() 永久挂起，必须加超时把加载圈收回来
      if (autoplay) await withTimeout(audio.play(), track.radio ? 12000 : 15000, '播放启动超时（音源无响应）');
      if (my !== token) return;
      applyPendingSeek();
      wantPlay = !audio.paused;
      lastAudioTime = audio.currentTime || 0;
      setLoading(false);
      S.playing = !audio.paused;
      updateMediaSession(track);
      renderNowPlaying();
      syncRows();
      if (!audio.paused) prefetchNext();
      if (stream.trial) toast('这首是会员歌曲，目前只能播放试听片段', 2800);
    } catch (e) {
      if (my !== token) return;
      if (e && e.name === 'AbortError') return;
      if (isGestureError(e)) { handleGestureReject(track, my); return; }
      wantPlay = false;
      try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (err) {}
      failCurrent(track, my, e);
    }
  }

  async function startTrack(track, opts) {
    opts = opts || {};
    const my = ++token;
    failureHandled = false;
    radioRetry = 0;
    lxTried = false;
    pendingSeek = 0;
    S.current = track;
    setLoading(true);
    S.playing = false;
    wantPlay = opts.autoplay !== false;
    S.stream = null;
    S.dur = track.dur || 0;
    S.time = 0;
    S.lyric = { status: 'loading', lines: [], active: -1, raw: '' };
    resetProgressUI();
    renderNowPlaying();
    renderLyric();
    syncRows();
    if (track.radio) S.lyric = { status: 'empty', lines: [], active: -1, raw: '' };
    else loadLyric(track, my);
    renderLyric();
    let stream = takeStreamCache(track);   // 预取命中：完全同步，不中断手势 / 音频会话
    if (!stream && DK && !track.radio && track.source !== 'local' && track.source !== 'link') {
      // 客户端离线优先：仅在离线缓存总开关开启时生效——命中本地缓存直接播，跳过联网取直链，彻底断网也能听
      if (!S.dkCache) S.dkCache = (await DK.cacheStats()) || S.dkCache;
      if (my !== token) return;
      const hit = dkCacheOn() ? await DK.cacheGet(track.key) : null;
      if (my !== token) return;
      if (hit) {
        if (!S.dkCache) S.dkCache = await DK.cacheStats();
        const ent = S.dkCache && Array.isArray(S.dkCache.entries)
          ? S.dkCache.entries.find((e) => e.key === track.key) : null;
        const prev = blobUrl;
        blobUrl = URL.createObjectURL(new Blob([hit], { type: mimeOfExt(ent && ent.ext) }));
        releaseBlobLater(prev);
        stream = { url: blobUrl, via: 'cache', quality: '本地缓存', verified: true };
      }
    }
    if (!stream) {
      try { stream = await withTimeout(resolveStream(track), 25000, '取直链超时（25 秒，可能后台被系统冻结）'); }
      catch (e) { if (my === token) failCurrent(track, my, e); return; }
    }
    if (my !== token) return;
    pendingSeek = opts.seek > 0 ? opts.seek : 0;
    await playStream(track, stream, my, opts.autoplay !== false);
  }

  async function failCurrent(track, my, err) {
    if (my !== token || failureHandled) return;
    failureHandled = true;
    const reason = (err && err.message) || '音源不可用';
    if (track.radio) {
      setLoading(false);
      S.playing = false;
      renderNowPlaying();
      syncRows();
      const hlsHint = window.MusicRadio && window.MusicRadio.playHint ? window.MusicRadio.playHint(track) : '';
      const cleanReason = String(reason || '').replace(/[。.；;\s]+$/, '');
      toast('电台连不上：' + cleanReason + '。' + (hlsHint ? hlsHint + '；或换一个电台稍后再试' : '可能是跨域 / 防盗链或网络波动，换一个电台或稍后再试'), hlsHint ? 5200 : 3600);
      return;
    }
    let finalHint = '';

    if (BUILTIN[track.source]) {
      // 1) 洛雪脚本音源（若用户加载过 / 或酷我必须靠脚本）
      let lxErrs = [];
      if (S.lx.length && !lxTried) {
        lxTried = true;
        setLoading(true);
        renderNowPlaying();
        const lxr = await tryLxStream(track);
        if (my !== token) return;
        if (lxr.stream) {
          toast('改用洛雪脚本「' + lxr.by + '」播放', 2400);
          failureHandled = false; // 脚本给的链也可能失效，允许它再走一遍降级（下一轮会跳过脚本）
          return playStream(track, lxr.stream, my, true);
        }
        lxErrs = lxr.errs || [];
      }
      // 2) 自动换到别的平台找同款（酷我先试网易云，再试 QQ）；可在「自定义音源」里关掉
      if (!(track._rescued >= 1) && S.prefs.autoRescue !== false) {
        const others = track.source === 'kuwo' ? ['netease', 'tencent'] : [track.source === 'netease' ? 'tencent' : 'netease'];
        for (const other of others) {
          if (!BUILTIN[other]) continue;
          toast(sourceName(track) + '拿不到免费直链，去' + BUILTIN[other].name + '找同款…', 2200);
          const hit = await rescueSearch(track, other);
          if (my !== token) return;
          if (hit) {
            hit._rescued = (track._rescued || 0) + 1;
            const qi = S.queue.findIndex((x) => x.key === track.key);
            if (qi >= 0) S.queue[qi] = hit;
            toast('已自动换到' + BUILTIN[other].name + '：' + hit.title, 3000);
            return startTrack(hit, { autoplay: true });
          }
        }
      }
      // 3) 给一句人话原因
      if (track.source === 'kuwo') {
        const lxSrc = 'kw';
        finalHint = lxErrs.length
          ? '酷我没有内置直链，洛雪脚本取链失败：' + lxErrs.join('；')
          : (S.lx.length ? '酷我没有内置直链，且没有脚本报名酷我（kw）' : '酷我没有内置直链：去「自定义音源」在线导入报名了酷我（kw）的洛雪脚本，酷我的歌才能播');
      } else if (lxErrs.length) {
        finalHint = '洛雪脚本取链失败：' + lxErrs.join('；');
      }
    }

    if (my !== token) return;
    setLoading(false);
    S.playing = false;
    renderNowPlaying();
    syncRows();
    const base = err && err.code === 'NOLINK'
      ? '这首在' + sourceName(track) + '需要会员或没有版权，换一首或换个源试试'
      : '播放失败：' + reason;
    toast(finalHint ? base + '（' + finalHint + '）' : base, finalHint ? 4800 : 3200);
  }

  function playFrom(list, i) {
    if (!list || !list.length) return;
    i = Math.max(0, Math.min(list.length - 1, i));
    S.queue = list.slice();
    S.qIndex = i;
    renderQueue();
    startTrack(S.queue[i], { autoplay: true });
  }

  function playIndex(i) {
    if (i < 0 || i >= S.queue.length) return;
    S.qIndex = i;
    renderQueue();
    startTrack(S.queue[i], { autoplay: true });
  }

  function nextIndex(dir) {
    const q = S.queue;
    if (!q.length) return -1;
    if (S.prefs.playMode === 'shuffle') {
      if (q.length === 1) return 0;
      let n;
      do { n = Math.floor(Math.random() * q.length); } while (n === S.qIndex);
      return n;
    }
    let n = S.qIndex + dir;
    if (n < 0) n = q.length - 1;
    if (n >= q.length) n = 0;
    return n;
  }
  function next() { const n = nextIndex(1); if (n >= 0) playIndex(n); }
  function prev() {
    if (S.current && !S.current.radio && audio.currentTime > 3 && !audio.paused) { try { audio.currentTime = 0; } catch (e) {} return; }
    const n = nextIndex(-1);
    if (n >= 0) playIndex(n);
  }

  function togglePlay() {
    const t = S.current;
    if (!t) {
      const list = currentList();
      if (list.length) return playFrom(list, 0);
      if (S.favorites.length) return playFrom(S.favorites, 0);
      if (S.local.length) return playFrom(S.local, 0);
      toast('先选一首歌、一个电台，或导入本地音乐');
      return;
    }
    if (S.loading) {
      if (Date.now() - loadingAt < 6000) return;
      toast('加载卡住了，正在重新取链…', 2400);
      startTrack(t, { autoplay: true });
      return;
    }
    if (audio.paused || !audio.src) {
      wantPlay = true;
      if (!audio.src || audioKey !== t.key) { startTrack(t, { autoplay: true }); return; }
      audio.play().catch((e) => {
        if (e && e.name === 'AbortError') return;
        if (isGestureError(e)) { handleGestureReject(t, token); return; }
        failCurrent(t, token, e);
      });
    } else {
      wantPlay = false;
      audio.pause();
    }
  }

  function stopPlayback() {
    token++;
    failureHandled = true;
    wantPlay = false;
    audioKey = '';
    audio.loop = false;
    try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (e) {}
    S.current = null;
    S.playing = false;
    setLoading(false);
    S.stream = null;
    S.time = 0;
    S.dur = 0;
    S.lyric = { status: 'empty', lines: [], active: -1, raw: '' };
    resetProgressUI();
    renderNowPlaying();
    renderLyric();
  }

  /* ---------------- <audio> 事件 ---------------- */
  function bindAudio() {
    if (audio.__auBound) return;
    audio.__auBound = true;
    audio.addEventListener('play', () => {
      if (audioCors && eqCtx && eqCtx.state === 'suspended') { try { eqCtx.resume(); } catch (err) {} }
      applyPendingSeek();
      radioRetry = 0; wantPlay = true; S.playing = true;
      if (shellAvailable()) { DK.shellSetPlaying(true); pushShellMedia(null, true); }   // 任务栏缩略图按钮 / 系统媒体卡片切到「暂停」
      lastAudioTime = audio.currentTime || 0;
      // iOS 需在音频成为 Now Playing 后（每次 play）重注册，锁屏才会显示上一首 / 下一首
      updatePlaybackState('playing');
      registerMediaActions();
      renderNowPlaying(); syncRows();
    });
    audio.addEventListener('pause', () => {
      S.playing = false; updatePlaybackState('paused');
      if (shellAvailable()) { DK.shellSetPlaying(false); pushShellMedia(null, false); }   // 任务栏缩略图按钮 / 系统媒体卡片切回「播放」
      renderNowPlaying(); syncRows();
    });
    audio.addEventListener('timeupdate', () => {
      const t = audio.currentTime || 0;
      // loop 回绕：不触发 ended，避免 iOS 关闭后台音频会话
      if (audio.loop && !S.dragTime && S.playing && Date.now() > ignoreWrapUntil
          && lastAudioTime > 2 && t < 1.2 && (lastAudioTime > (audio.duration || 0) - 4 || lastAudioTime - t > 20)) {
        lastAudioTime = 0;
        if (S.prefs.playMode !== 'single' && S.queue.length) next();
        return;
      }
      lastAudioTime = t;
      S.time = t;
      const d = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : ((S.current && S.current.dur) || 0);
      if (d) S.dur = d;
      if (S.dragTime == null) setProgressUI(t, d);
      syncLyricIndex(t);
      syncLockLyric();
    });
    audio.addEventListener('loadedmetadata', () => {
      lastAudioTime = audio.currentTime || 0;
      applyPendingSeek();
      pushShellMedia();
      if (S.current && isFinite(audio.duration) && audio.duration > 0) {
        S.dur = audio.duration;
        if (!S.current.dur) S.current.dur = Math.round(audio.duration);
      }
    });
    audio.addEventListener('ended', () => {
      if (!S.queue.length) { S.playing = false; renderNowPlaying(); return; }
      if (S.prefs.playMode === 'single') {
        try { audio.currentTime = 0; audio.play().catch(() => {}); } catch (e) {}
        return;
      }
      next();
    });
    audio.addEventListener('seeked', () => { pushShellMedia(); });
    audio.addEventListener('error', () => {
      if (audioSwapping) return;
      if (S.loading || !S.current || audioKey !== S.current.key) return;
      if (!audio.error) return;
      // 电台直播流偶发断线：自动重连最多 2 次，仍不通再报失败
      if (S.current.radio && radioRetry < 2) {
        radioRetry++;
        const t = S.current, my = token;
        toast('电台连接中断，正在重试（' + radioRetry + '/2）…', 1800);
        setTimeout(() => {
          if (my !== token || !S.current || S.current.key !== t.key) return;
          try { audio.src = t.url; audio.play().catch(() => {}); } catch (e) {}
        }, 1500);
        return;
      }
      wantPlay = false;
      failCurrent(S.current, token, new Error('音频加载失败（错误码 ' + audio.error.code + '）'));
    });
  }

  function updatePlaybackState(state) {
    if (!('mediaSession' in navigator)) return;
    try { navigator.mediaSession.playbackState = state; } catch (e) {}
  }
  /* 桌面壳（Windows SMTC）：把当前曲目 / 播放状态 / 进度推给系统媒体控制（音量键媒体卡片、媒体键、耳机按键） */
  function pushShellMedia(track, playing) {
    if (!shellAvailable() || !DK.shellSetMedia) return;
    track = track || S.current;
    if (!track) return;
    const dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (Number(track.dur) || 0);
    const pos = audio.currentTime || 0;
    try {
      DK.shellSetMedia({
        playing: playing == null ? !audio.paused : !!playing,
        title: track.title || '', artist: track.artist || '', album: track.album || '',
        cover: /^https?:\/\//i.test(track.cover || '') ? track.cover : '',
        duration: Number(dur) || 0, position: Number(pos) || 0,
      });
    } catch (e) {}
  }
  /* ---- 锁屏 / 车机「正在播放」歌词：把歌手行换成当前歌词 ----
     iOS 锁屏、CarPlay、安卓车机媒体通知（以及桌面浏览器媒体卡片）都读 mediaSession.metadata。
     长句按显示宽度拆成两半，在本句时长中点轮换；只在换句 / 换半句 / 歌词到达 / 开关切换时写入，
     避免高频改写触发 iOS 节流丢更新或播放卡片闪烁。 */
  const NPC_LYRIC_MAX = 32;   // 显示宽度上限（半角 1、全角 2），约 16 个汉字
  let npMetaSig = '';
  function lockLyricOn() { return !S.prefs || S.prefs.lockLyric !== false; }
  function lyricHalfWidth(ch) { return /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1; }
  function lyricChunks(text) {
    const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
    let total = 0;
    for (let i = 0; i < chars.length; i++) total += lyricHalfWidth(chars[i]);
    if (total <= NPC_LYRIC_MAX || chars.length < 4) return [chars.join('')];
    const half = total / 2;
    let acc = 0, cut = -1, punct = -1, punctDist = 1e9;
    for (let i = 0; i < chars.length - 1; i++) {
      acc += lyricHalfWidth(chars[i]);
      if (cut < 0 && acc >= half) cut = i + 1;
      if (/[，。、；：！？,.;:!?\s—\-~～…]/.test(chars[i])) {
        const d = Math.abs(acc - half);
        if (d <= 8 && d < punctDist) { punctDist = d; punct = i + 1; }
      }
    }
    const pos = punct > 0 ? punct : (cut > 0 ? cut : Math.ceil(chars.length / 2));
    const a = chars.slice(0, pos).join('').trim(), b = chars.slice(pos).join('').trim();
    return [a, b].filter(Boolean);
  }
  function npLyricLine() {
    const cur = S.current, L = S.lyric;
    if (!cur || cur.radio || !L || L.status !== 'ok' || !L.lines || !L.lines.length || L.active < 0) return '';
    const line = L.lines[L.active];
    if (!line) return '';
    const chunks = lyricChunks(line.text);
    if (!chunks.length) return '';
    if (chunks.length === 1) return chunks[0];
    // 两半轮播：本句前半段显示前半句，后半段显示后半句
    const t = audio.currentTime || 0;
    const t0 = line.t || 0;
    const next = L.lines[L.active + 1];
    let t1 = next ? next.t : ((isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (Number(cur.dur) || 0));
    if (!(t1 > t0)) t1 = t0 + 5;
    return t - t0 >= (t1 - t0) * 0.5 ? chunks[1] : chunks[0];
  }
  function mediaMetaFor(track) {
    const title = track.title || '', artist = track.artist || '', album = track.album || '';
    if (!lockLyricOn()) return { title, artist, album };
    const line = npLyricLine();
    if (!line || line === title) return { title, artist, album };
    // 歌手行放当前歌词，原歌手 / 专辑挪到专辑行，信息不丢
    return { title, artist: line, album: artist + (album ? ' · ' + album : '') };
  }
  function applyMediaSessionMeta(track, force) {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    track = track || S.current;
    if (!track) return;
    const m = mediaMetaFor(track);
    const sig = m.title + '\n' + m.artist + '\n' + m.album + '\n' + (track.cover || '');
    if (!force && sig === npMetaSig) return;
    npMetaSig = sig;
    try {
      const artwork = track.cover ? [{ src: track.cover, sizes: '240x240', type: 'image/jpeg' }] : [];
      navigator.mediaSession.metadata = new MediaMetadata({ title: m.title, artist: m.artist, album: m.album, artwork });
    } catch (e) {}
  }
  /* 时间推进（换句 / 换半句）、歌词到达、开关切换时调用；显示内容未变时零写入 */
  function syncLockLyric() {
    if (!S.current || S.current.radio) return;
    applyMediaSessionMeta(S.current, false);
  }
  function updateMediaSession(track) {
    pushShellMedia(track);
    if (!('mediaSession' in navigator)) return;
    applyMediaSessionMeta(track, true);
    updatePlaybackState('playing');
  }
  function registerMediaActions() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => { wantPlay = true; togglePlay(); });
      navigator.mediaSession.setActionHandler('pause', () => { wantPlay = false; audio.pause(); });
      navigator.mediaSession.setActionHandler('previoustrack', () => { wantPlay = true; prev(); });
      navigator.mediaSession.setActionHandler('nexttrack', () => { wantPlay = true; next(); });
      navigator.mediaSession.setActionHandler('stop', () => { wantPlay = false; stopPlayback(); });
      navigator.mediaSession.setActionHandler('seekto', (e) => {
        if (e.seekTime != null) { ignoreWrapUntil = Date.now() + 800; try { audio.currentTime = e.seekTime; } catch (err) {} }
      });
      // 故意不注册 seekbackward / seekforward：否则 iOS 锁屏会显示 15 秒跳秒而非上一首 / 下一首
    } catch (e) {}
  }
  function bindMediaSession() { registerMediaActions(); }

  /* ============================================================
   * 收藏 / 歌单 / 队列
   * ============================================================ */
  function toggleFav(track) {
    if (track && track.radio) { if (window.MusicRadio) window.MusicRadio.toggleFav(track); return; }
    const i = S.favorites.findIndex((x) => x.key === track.key);
    if (i >= 0) { S.favorites.splice(i, 1); toast('已取消收藏' + (track.title ? '：' + track.title : '')); }
    else { S.favorites.unshift(track); toast('已收藏：' + (track.title || '歌曲')); }
    ls.set('favorites', S.favorites);
    renderNowPlaying();
    syncRows();
    if (S.view === 'favorites' || S.view === 'mine') renderMain();
  }

  function createPlaylist(name) {
    const n = String(name || '').trim() || ('新歌单 ' + (S.playlists.length + 1));
    const p = { id: 'pl_' + uid(), name: n, tracks: [] };
    S.playlists.unshift(p);
    ls.set('playlists', S.playlists);
    renderShellNav();
    return p;
  }

  function addToPlaylist(pid, track) {
    const p = S.playlists.find((x) => x.id === pid);
    if (!p || !track) return false;
    if (p.tracks.some((x) => x.key === track.key)) { toast('《' + p.name + '》里已经有这首了'); return false; }
    p.tracks.push(track);
    ls.set('playlists', S.playlists);
    toast('已加入《' + p.name + '》');
    return true;
  }
  function addTracksToPlaylist(pid, tracks) {
    const p = S.playlists.find((x) => x.id === pid);
    if (!p || !tracks || !tracks.length) return 0;
    const keys = new Set(p.tracks.map((x) => x.key));
    let added = 0;
    for (const t of tracks) {
      if (!t || keys.has(t.key)) continue;
      keys.add(t.key);
      p.tracks.push(t);
      added++;
    }
    if (added) ls.set('playlists', S.playlists);
    return added;
  }
  function batchFav(tracks) {
    const keys = new Set(S.favorites.map((x) => x.key));
    let added = 0;
    for (const t of tracks) {
      if (!t || keys.has(t.key)) continue;
      keys.add(t.key);
      S.favorites.unshift(t);
      added++;
    }
    if (added) {
      ls.set('favorites', S.favorites);
      renderNowPlaying();
      syncRows();
      if (S.view === 'favorites' || S.view === 'mine') renderMain();
    }
    toast('已收藏 ' + added + ' 首' + (added < tracks.length ? '（' + (tracks.length - added) + ' 首已在收藏里）' : ''));
  }

  function removeFromQueue(i) {
    if (i < 0 || i >= S.queue.length) return;
    const wasCurrent = i === S.qIndex;
    S.queue.splice(i, 1);
    if (i < S.qIndex) S.qIndex--;
    if (wasCurrent) { S.qIndex = -1; renderQueue(); stopPlayback(); return; }
    renderQueue();
  }

  /* ============================================================
   * 弹层
   * ============================================================ */
  function openModal(title, bodyHTML, footHTML) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = bodyHTML;
    $('#modal-foot').innerHTML = footHTML || '';
    $('#modal').classList.add('show');
    $('#modal').setAttribute('aria-hidden', 'false');
    // 手机客户端不自动聚焦：避免唤起软键盘与聚焦放大；桌面端保留自动聚焦方便直接输入
    const inp = $('#modal-input');
    if (inp && document.documentElement.dataset.shell !== 'mobile') { setTimeout(() => inp.focus(), 30); }
  }
  function closeModal() {
    updAbort();
    $('#modal').classList.remove('show');
    $('#modal').setAttribute('aria-hidden', 'true');
    S.modalTrack = null;
    S.modalTracks = null;
  }

  function openNewPlaylistModal() {
    openModal('新建歌单',
      '<div class="form-msg" style="padding:6px 8px 12px">给歌单起个名字，建好后就能往里面加歌了</div>',
      '<input id="modal-input" placeholder="歌单名称" maxlength="24"><button type="button" class="btn primary" data-act="m-create">创建</button>');
  }

  /* 曲目「⋯」统一操作菜单：收藏 / 歌单 / 播放队列（电台与歌曲共用，收藏自动路由到电台收藏） */
  function openTrackMenu(track, local) {
    if (!track) return;
    S.modalTrack = track;
    const isR = !!track.radio;
    const fav = isFav(track);
    const items = [
      `<button type="button" class="act-menu-item" data-act="m-fav-cur">${fav ? I.heartFill : I.heart}<span>${fav ? '取消收藏' : (isR ? '添加到我的电台收藏' : '添加到我的收藏')}</span></button>`,
      `<button type="button" class="act-menu-item" data-act="m-add-pl-cur">${I.list}<span>添加到歌单</span></button>`,
      `<button type="button" class="act-menu-item" data-act="m-queue-cur">${I.queue}<span>添加到播放队列</span></button>`,
    ];
    if (local) items.push(`<button type="button" class="act-menu-item danger" data-act="m-del-local-cur">${I.trash}<span>移除本地记录</span></button>`);
    openModal(track.title, `<div class="act-menu">${items.join('')}</div>`);
  }

  function openAddToPlaylist(track) {
    S.modalTrack = track;
    const list = S.playlists.length
      ? S.playlists.map((p) => {
          const has = p.tracks.some((x) => x.key === track.key);
          return `<button type="button" class="m-item" data-act="m-add-pl" data-id="${escAttr(p.id)}">${I.list}<span>${esc(p.name)}</span>${has ? `<span class="m-check">${I.check}</span>` : `<span class="m-count">${p.tracks.length}</span>`}</button>`;
        }).join('')
      : '<div class="form-msg" style="padding:8px 8px 12px">还没有歌单，在下面新建一个并加入这首</div>';
    openModal('加入歌单', list, '<input id="modal-input" placeholder="新歌单名称…" maxlength="24"><button type="button" class="btn primary" data-act="m-create-add">新建并加入</button>');
  }

  function openBatchAddToPlaylist(tracks) {
    S.modalTracks = tracks;
    const list = S.playlists.length
      ? S.playlists.map((p) => {
          const have = p.tracks.filter((x) => tracks.some((t) => t.key === x.key)).length;
          return `<button type="button" class="m-item" data-act="m-add-pl-batch" data-id="${escAttr(p.id)}">${I.list}<span>${esc(p.name)}</span>${have === tracks.length ? `<span class="m-check">${I.check}</span>` : `<span class="m-count">${p.tracks.length}${have ? ' · 已有 ' + have : ''}</span>`}</button>`;
        }).join('')
      : '<div class="form-msg" style="padding:8px 8px 12px">还没有歌单，在下面新建一个并加入这些歌</div>';
    openModal('把 ' + tracks.length + ' 首歌加入歌单', list, '<input id="modal-input" placeholder="新歌单名称…" maxlength="24"><button type="button" class="btn primary" data-act="m-create-add-batch">新建并加入</button>');
  }

  /* ============================================================
   * 桌面客户端增强（仅 Tauri 壳内生效：DK 为 null 时这里的功能全部不会运行，网页端保持原样）
   * ============================================================ */
  const DK_AUDIO_MIME = {
    mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', mp4: 'audio/mp4', wav: 'audio/wav',
    ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac',
    wma: 'audio/x-ms-wma', ape: 'audio/x-ape', aiff: 'audio/aiff', aif: 'audio/aiff',
  };
  const fileNameOf = (p) => String(p || '').split(/[\\/]/).pop() || 'file';
  function mimeOfName(name) {
    const m = /\.([a-z0-9]{2,5})$/i.exec(String(name || ''));
    return m ? (DK_AUDIO_MIME[m[1].toLowerCase()] || '') : '';
  }
  function mimeOfUrl(u) {
    const m = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(String(u || ''));
    return m ? (DK_AUDIO_MIME[m[1].toLowerCase()] || '') : '';
  }
  function mimeOfExt(ext) {
    const m = /^\.?([a-z0-9]{2,5})$/i.exec(String(ext || '').trim());
    return m ? (DK_AUDIO_MIME[m[1].toLowerCase()] || '') : '';
  }
  // 原生对话框只给路径：Rust 读回字节后包成 File，复用网页端原有导入流程（IndexedDB 存 File / 读时长 / 匹配歌词）
  async function filesFromPaths(paths) {
    const out = [];
    for (const p of (paths || [])) {
      try {
        const bytes = await DK.readFile(p);
        const name = fileNameOf(p);
        out.push(new File([bytes], name, { type: mimeOfName(name), lastModified: Date.now() }));
      } catch (e) {
        console.warn('[desktop] 读取失败', p, e);
        toast('读取文件失败：' + fileNameOf(p), 3000);
      }
    }
    return out;
  }

  /* ---- 离线缓存：命中本地字节直接播，未命中在线播 + 后台落盘 ---- */
  function cacheableStream(track, stream) {
    if (!DK || !track || !stream || !stream.url) return false;
    if (track.radio || track.source === 'local' || track.hls) return false;
    if (stream.via === 'local' || stream.via === 'cache') return false;
    if (!/^https?:\/\//i.test(stream.url)) return false;
    if (/\.m3u8(?:[?#]|$)/i.test(stream.url)) return false;
    return true;
  }
  function dkCachePut(track, url) {
    if (!DK || !track || !url) return;
    if (!dkCacheOn()) return;   // 离线缓存总开关关闭时不落盘
    DK.cachePut(track.key, url, track.title || '', track.artist || '').then((st) => {
      if (!st) return;
      S.dkCache = st;
      renderDkCards();
    });
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }
  const DK_GB = 1073741824;
  /* 缓存上限不写死档位：按缓存目录所在磁盘的剩余空间动态给范围（最多取剩余的一半，封顶 128 GB） */
  const DK_LIMIT_MIN_GB = 1;
  const DK_LIMIT_CAP_GB = 128;
  function dkLimitRange(st) {
    const freeGB = st && st.free ? st.free / DK_GB : 0;
    const maxGB = Math.max(DK_LIMIT_MIN_GB, Math.min(DK_LIMIT_CAP_GB, Math.floor(freeGB > 0 ? freeGB / 2 : 32)));
    const curGB = st ? Math.max(DK_LIMIT_MIN_GB, Math.min(maxGB, Math.round(st.limit / DK_GB))) : 2;
    return { minGB: DK_LIMIT_MIN_GB, maxGB, curGB };
  }
  /* 离线缓存总开关（默认关闭）：关闭时不读不写缓存，已有缓存保留可管理 / 导出 */
  function dkCacheOn() {
    return !!(DK && S.dkCache && S.dkCache.enabled);
  }
  function dkAgo(sec) {
    const d = Math.max(0, Math.floor(Date.now() / 1000) - (Number(sec) || 0));
    if (d < 60) return '刚刚';
    if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
    if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
    return Math.floor(d / 86400) + ' 天前';
  }
  function dkCacheCardHTML() {
    const st = S.dkCache;
    const on = !!(st && st.enabled);
    const tag = st ? (on ? `${st.count} 首 · ${fmtBytes(st.bytes)}` : '已关闭') : '读取中…';
    const isDesk = !!(DK && DK.isDesktop);
    const free = st && st.free ? fmtBytes(st.free) : '';
    const tight = st && st.free && st.free < st.limit ? '（可用空间小于上限，实际按磁盘剩余兜底）' : '';
    const isDefault = !st || !st.defaultDir || st.dir === st.defaultDir;
    const rg = dkLimitRange(st);
    const over = !!(st && st.limit > rg.maxGB * DK_GB);
    const desc = on
      ? `播放过的在线歌曲会在本机留一份，断网也能听。${free ? `磁盘剩余 <b>${esc(free)}</b>${tight ? ` <span class="dk-warn">${esc(tight.replace(/[（）]/g, ''))}</span>` : ''}` : ''}`
      : `开启后，播放过的在线歌曲会在本机留一份，断网也能听。${st && st.count ? `已有 <b>${st.count}</b> 首缓存。` : ''}${free ? `磁盘剩余 <b>${esc(free)}</b>` : ''}`;
    return `<div class="card-h"><h3>离线缓存</h3><span class="tag">${esc(tag)}</span>${infoBtn('cache')}<label class="dk-switch"><input type="checkbox" id="dk-cache-enabled" role="switch"${on ? ' checked' : ''}><span class="dk-switch-track" aria-hidden="true"></span><span class="dk-switch-label">${on ? '已开启' : '已关闭'}</span></label></div>
      <p class="desc">${desc}</p>
      ${st ? `<div class="dk-limit">
        <div class="dk-limit-head"><span>缓存上限</span><b id="dk-limit-val">${fmtBytes(st.limit)}</b></div>
        <input type="range" id="dk-limit-range" class="dk-range" min="${rg.minGB}" max="${rg.maxGB}" step="1" value="${rg.curGB}" aria-label="缓存上限（GB）"${on ? '' : ' disabled'}>
        <div class="dk-limit-foot"><span>最少 ${rg.minGB} GB</span><span>最多 ${rg.maxGB} GB</span></div>
        ${over ? `<span class="dk-warn">当前上限 ${fmtBytes(st.limit)} 已超出磁盘可用空间的一半，建议调低</span>` : ''}
      </div>` : ''}
      ${st ? `<div class="dk-dir"><span class="dk-dir-label">存放位置</span><span class="dk-dir-path" title="${escAttr(st.dir || '')}">${esc(st.dir || '—')}</span>${isDesk ? `<div class="dk-acts">
          <button type="button" class="btn ghost sm" data-act="cache-dir-change">${I.folder}<span>更改目录</span></button>
          <button type="button" class="btn ghost sm" data-act="cache-dir-reset"${isDefault ? ' disabled' : ''}><span>恢复默认</span></button>
        </div>` : ''}</div>` : ''}
      <div class="dk-acts">
        <button type="button" class="btn ghost" data-act="cache-manage"${st && st.count ? '' : ' disabled'}>${I.list}<span>管理缓存</span></button>
        <button type="button" class="btn ghost" data-act="cache-clear"${st && st.count ? '' : ' disabled'}>${I.trash}<span>清空缓存</span></button>
      </div>`;
  }
  function dkUpdateCardHTML() {
    const u = S.dkUpdate || {};
    const cur = UPD && UPD.version ? 'v' + UPD.version : '…';
    let tag = '待检测', desc = `当前版本 ${esc(cur)}，启动时自动检查一次。`;
    let acts = `<button type="button" class="btn ghost" data-act="check-update"${u.state === 'checking' ? ' disabled' : ''}>${I.search}<span>${u.state === 'checking' ? '正在检查…' : '检查更新'}</span></button>`;
    if (u.state === 'new') {
      tag = '有新版本 v' + esc(u.latest || '');
      desc = `当前 ${esc(cur)} → <b>v${esc(u.latest || '')}</b>，应用内下载安装，本地数据保留。`;
      acts += `<button type="button" class="btn primary" data-act="open-update">${I.download}<span>下载更新</span></button>`;
    } else if (u.state === 'latest') {
      tag = '已是最新';
      desc = `当前 ${esc(cur)}，已是最新。`;
    } else if (u.state === 'error') {
      tag = '检查失败';
      desc = `当前 ${esc(cur)}，检查失败：${esc(u.error || '网络不可用')}`;
    }
    return `<div class="card-h"><h3>版本更新</h3><span class="tag">${tag}</span></div>
      <p class="desc">${desc}</p>
      <div class="dk-acts">${acts}</div>`;
  }
  /* ---------------- 桌面壳：关闭窗口拦截 / 托盘 ---------------- */
  const SHELL_CLOSE_OPTS = [['ask', '每次询问'], ['tray', '最小化到托盘'], ['quit', '直接退出']];
  function shellAvailable() { return !!(DK && DK.isDesktop && DK.shellState); }
  function dkShellCardHTML() {
    const cur = (S.shell && S.shell.closeAction) || 'ask';
    return `<div class="card-h"><h3>关闭窗口时</h3><span class="tag">客户端</span></div>
      <p class="desc">「最小化到托盘」：隐藏窗口、音乐继续播放；「直接退出」：停止播放并结束程序；「每次询问」：每次关闭都弹窗确认。</p>
      <div class="theme-opts">${SHELL_CLOSE_OPTS.map(([id, label]) =>
        `<button type="button" class="theme-opt ${cur === id ? 'on' : ''}" data-act="set-close-action" data-close-opt="${id}">${label}</button>`).join('')}</div>`;
  }
  function renderShellCard() {
    const el = $('#dk-shell-card');
    if (el) el.innerHTML = dkShellCardHTML();
  }
  async function refreshShellState() {
    if (!shellAvailable()) return;
    const st = await DK.shellState();
    if (st && st.closeAction) { S.shell.closeAction = st.closeAction; renderShellCard(); }
  }
  function openShellCloseConfirm() {
    if ($('#modal').classList.contains('show')) closeModal();
    openModal('关闭窗口', `
      <div class="form-msg" style="padding:6px 8px 4px">关闭窗口后，音乐可以继续在后台播放；也可以直接退出程序。</div>
      <label class="shell-remember"><input type="checkbox" id="close-remember"><span>记住我的选择，下次不再询问（之后可在「设置 → 关闭窗口时」修改）</span></label>`,
      `<button type="button" class="btn primary" data-act="close-tray">最小化到托盘</button><button type="button" class="btn danger" data-act="close-quit">退出程序</button>`);
  }
  let dkRanging = false;   // 正在拖上限滑块：期间后台完成缓存 / 检查更新时先不重写缓存卡片，避免打断拖动
  function renderDkCards() {
    if (!UPD) return;
    const cc = $('#dk-cache-card');
    if (cc && DK && !dkRanging) cc.innerHTML = dkCacheCardHTML();
    const uc = $('#dk-update-card');
    if (uc) uc.innerHTML = dkUpdateCardHTML();
  }
  async function refreshDkSettings() {
    if (!DK) return;
    const st = await DK.cacheStats();
    if (st) { S.dkCache = st; renderDkCards(); }
  }
  /* ---------------- 应用内更新弹窗：更新日志 / 下载进度 / 启动安装 ---------------- */
  var updDl = null;   // 当前下载任务状态：{ state:'idle'|'downloading'|'done'|'installing', dest, done, total, error }
  function fmtMB(n) {
    const v = Number(n) || 0;
    if (v >= 1024 * 1024 * 1024) return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    return (v / 1024 / 1024).toFixed(v >= 10 * 1024 * 1024 ? 1 : 2) + ' MB';
  }
  /* 把 Release 正文的简单 Markdown 渲染成弹窗里的排版（标题 / 列表 / 加粗 / 行内代码），其余按纯文本转义 */
  function renderNotesHTML(md) {
    const inline = (t) => esc(t)
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
    const lines = String(md || '').replace(/\r/g, '').split('\n');
    let out = '', list = false;
    const closeList = () => { if (list) { out += '</ul>'; list = false; } };
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) { closeList(); continue; }
      let m;
      if ((m = line.match(/^#{1,6}\s+(.*)$/))) { closeList(); out += `<h4>${inline(m[1])}</h4>`; }
      else if ((m = line.match(/^[-*•]\s+(.*)$/))) {
        if (!list) { out += '<ul>'; list = true; }
        out += `<li>${inline(m[1])}</li>`;
      } else { closeList(); out += `<p>${inline(line)}</p>`; }
    }
    closeList();
    return out || '<p class="upd-empty">本次更新没有附带说明。</p>';
  }
  function updProgressHTML() {
    const d = updDl || {};
    const done = Number(d.done) || 0, total = Number(d.total) || 0;
    const pct = total > 0 ? Math.max(0, Math.min(100, Math.round(done / total * 100))) : 0;
    if (d.state === 'done') {
      if (d.error) {
        return `<div class="upd-prog done"><div class="upd-bar"><i style="width:100%"></i></div>
          <div class="upd-prog-row"><span>下载完成（${fmtMB(done)}）</span><b>100%</b></div>
          <div class="upd-note err">${esc(d.error)}</div></div>`;
      }
      return `<div class="upd-prog done"><div class="upd-bar"><i style="width:100%"></i></div>
        <div class="upd-prog-row"><span>下载完成（${fmtMB(done)}），${isIOSUA() ? '可存储到文件' : '可以安装'}</span><b>100%</b></div>
        ${d.note ? `<div class="upd-note">${esc(d.note)}</div>` : ''}</div>`;
    }
    if (d.state === 'installing') {
      return `<div class="upd-prog done"><div class="upd-bar"><i style="width:100%"></i></div>
        <div class="upd-prog-row"><span>正在启动安装程序…</span><b></b></div></div>`;
    }
    if (d.state === 'downloading') {
      const left = total > 0 ? ` / ${fmtMB(total)}` : '';
      return `<div class="upd-prog"><div class="upd-bar"><i id="upd-fill" style="width:${total > 0 ? pct : 8}%"></i></div>
        <div class="upd-prog-row"><span id="upd-prog-text">正在${updModeLabel(d)} ${fmtMB(done)}${left}</span><b id="upd-prog-pct">${total > 0 ? pct + '%' : ''}</b></div></div>`;
    }
    if (d.error) {
      return `<div class="upd-prog err"><div class="upd-prog-row"><span>${esc(d.error)}</span><b></b></div></div>`;
    }
    return '';
  }
  function isIOSUA() { return /iPhone|iPad|iPod/i.test(navigator.userAgent || ''); }
  function updFootHTML() {
    const d = updDl || {};
    const url = (S.dkUpdate && S.dkUpdate.url) || '';
    const link = url ? `<button type="button" class="btn ghost sm" data-act="update-releases">${I.external}<span>发布页</span></button>` : '';
    if (d.state === 'downloading') {
      return `<button type="button" class="btn ghost" data-act="update-cancel">取消下载</button>${link}<span class="upd-foot-sp"></span>`;
    }
    if (d.state === 'done') {
      if (isIOSUA()) {
        return `${link}<span class="upd-foot-sp"></span><button type="button" class="btn ghost" data-act="update-install">${I.info}<span>安装说明</span></button><button type="button" class="btn primary" data-act="update-share">${I.download}<span>存储到文件</span></button>`;
      }
      return `${link}<span class="upd-foot-sp"></span><button type="button" class="btn primary" data-act="update-install">${I.download}<span>立即安装</span></button>`;
    }
    if (d.state === 'installing') {
      return `${link}<span class="upd-foot-sp"></span><button type="button" class="btn primary" disabled>正在安装…</button>`;
    }
    const dis = S.dkUpdate && S.dkUpdate.assetUrl ? '' : ' disabled';
    return `${link}<span class="upd-foot-sp"></span><button type="button" class="btn ghost" data-act="update-start" data-mode="direct"${dis} title="直接从 GitHub 官方下载，适合海外网络或加速站不可用时">${I.external}<span>直链下载</span></button><button type="button" class="btn primary" data-act="update-start" data-mode="mirror"${dis} title="通过 GitHub 加速镜像下载，国内网络更快">${I.download}<span>${d.error ? '重试加速下载' : '加速下载'}</span></button>`;
  }
  function updModeLabel(d) {
    return d && d.mode === 'direct' ? '直链下载' : '加速下载';
  }
  function updModalHTML() {
    const u = S.dkUpdate || {};
    const cur = UPD && UPD.version ? 'v' + UPD.version : '';
    const meta = [cur ? `当前 ${cur}` : '', u.assetName || '', u.assetSize ? fmtMB(u.assetSize) : ''].filter(Boolean).join(' · ');
    const idle = !updDl || updDl.state === 'idle';
    const iosTip = isIOSUA()
      ? 'iOS 为未签名 IPA：下载后点「存储到文件」保存，再用 AltStore / SideStore / Sideloadly 等自签工具安装。 '
      : '';
    const tip = idle
      ? `<div class="upd-chan-tip">${iosTip}<b>加速下载</b>：经 GitHub 镜像，国内更快；<b>直链下载</b>：GitHub 官方。下载后校验 SHA-256。</div>`
      : '';
    return `<div class="upd-head">
        <div class="upd-title"><span class="upd-badge">新版本</span><b>v${esc(u.latest || '')}</b></div>
        <div class="upd-meta">${esc(meta)}</div>
      </div>
      <div class="upd-notes">${renderNotesHTML(u.notes || '')}</div>
      <div id="upd-prog-wrap">${updProgressHTML()}</div>
      ${tip}`;
  }
  function renderUpdateModal() {
    if (!$('#modal').classList.contains('show')) return;
    $('#modal-body').innerHTML = updModalHTML();
    $('#modal-foot').innerHTML = updFootHTML();
  }
  function updPaintProgress() {
    const wrap = $('#upd-prog-wrap');
    if (!wrap || !updDl) return;
    if (updDl.state !== 'downloading') { wrap.innerHTML = updProgressHTML(); return; }
    const done = Number(updDl.done) || 0, total = Number(updDl.total) || 0;
    const pct = total > 0 ? Math.max(0, Math.min(100, Math.round(done / total * 100))) : 0;
    const fill = $('#upd-fill'), txt = $('#upd-prog-text'), pc = $('#upd-prog-pct');
    if (fill) fill.style.width = total > 0 ? pct + '%' : '8%';
    if (txt) txt.textContent = '正在' + updModeLabel(updDl) + ' ' + fmtMB(done) + (total > 0 ? ' / ' + fmtMB(total) : '');
    if (pc) pc.textContent = total > 0 ? pct + '%' : '';
  }
  function openUpdateModal() {
    const u = S.dkUpdate || {};
    if (!UPD || u.state !== 'new') return;
    updDl = { state: 'idle', dest: '', done: 0, total: Number(u.assetSize) || 0, error: '' };
    openModal('发现新版本 v' + (u.latest || ''), updModalHTML(), updFootHTML());
  }
  function updAbort() {
    if (updDl && updDl.state === 'downloading' && UPD && UPD.updateCancel) {
      updDl.state = 'cancelled';
      try { UPD.updateCancel(); } catch (e) {}
    }
  }
  async function updStartDownload(mode) {
    const u = S.dkUpdate || {};
    if (!UPD || !u.assetUrl || !updDl) return;
    if (updDl.state === 'downloading' || updDl.state === 'installing') return;
    const m = mode === 'direct' ? 'direct' : 'mirror';
    updDl = { state: 'downloading', dest: '', done: 0, total: Number(u.assetSize) || 0, error: '', mode: m };
    renderUpdateModal();
    let r;
    try { r = await UPD.updateDownload(u.assetUrl, u.assetSha256 || '', m); }
    catch (e) { r = { error: String((e && e.message) || e || '下载失败') }; }
    if (!updDl || updDl.state === 'cancelled') return;   // 弹窗已关闭 / 用户取消
    if (typeof r === 'string' && r) {
      updDl.state = 'done';
      updDl.dest = r;
      if (updDl.total > 0) updDl.done = updDl.total;
    } else {
      const err = (r && r.error) || '下载失败';
      updDl.error = /取消/.test(err) ? '已取消下载' : err;
      updDl.state = 'idle';
    }
    renderUpdateModal();
  }
  async function updInstallNow() {
    if (!UPD || !updDl || updDl.state !== 'done' || !updDl.dest) return;
    updDl.state = 'installing';
    renderUpdateModal();
    let r;
    try { r = await UPD.updateInstall(updDl.dest); }
    catch (e) { r = { error: String((e && e.message) || e || '无法启动安装') }; }
    if (r && r.error) {
      updDl.state = 'done';
      updDl.error = r.error;
      renderUpdateModal();
      return;
    }
    if (typeof r === 'string' && r) {
      // macOS / Linux / 手机端：安装包已打开或已保存，弹窗里给出下一步提示
      updDl.state = 'done';
      updDl.note = r;
      toast(r, 5200);
      renderUpdateModal();
    }
    // Windows：安装器已启动，后端随即退出应用
  }
  /* iOS：打开系统「存储到文件」面板，让用户自己选位置导出 IPA（自签 / LiveContainer 沙盒看不到 App 文档目录时用） */
  async function updShareNow() {
    if (!UPD || !updDl || updDl.state !== 'done' || !updDl.dest || !UPD.iosShareFile) return;
    let r;
    try { r = await UPD.iosShareFile(updDl.dest); }
    catch (e) { r = { error: String((e && e.message) || e || '无法打开系统存储面板') }; }
    if (r && r.error) {
      updDl.error = r.error;
      renderUpdateModal();
      toast(r.error, 4500);
      return;
    }
    updDl.error = '';
    updDl.note = '已打开系统「存储到文件」面板：选好位置（如 iCloud Drive 或「我的 iPhone」里的目录）后点右上角「存储」，文件会从 App 里移走、不留副本；取消则留在 App 里可再点一次。';
    renderUpdateModal();
  }
  if (UPD && UPD.on) {
    UPD.on('update://progress', (p) => {
      if (!updDl || updDl.state !== 'downloading' || !p) return;
      updDl.done = Number(p.downloaded) || 0;
      if (Number(p.total) > 0) updDl.total = Number(p.total);
      updPaintProgress();
    });
  }
  async function dkCheckUpdate(manual) {
    if (!UPD) return;
    if (S.dkUpdate && S.dkUpdate.state === 'checking') return;
    S.dkUpdate = { state: 'checking', latest: '', url: '' };
    renderDkCards();
    try {
      const r = await UPD.checkUpdate();
      if (r && r.error) throw new Error(r.error);
      if (!r || typeof r.hasUpdate !== 'boolean') throw new Error('返回数据异常');
      if (r.hasUpdate) {
        S.dkUpdate = {
          state: 'new', latest: r.latest || '', url: r.url || '', notes: r.notes || '',
          assetName: r.assetName || '', assetUrl: r.assetUrl || '', assetSize: Number(r.assetSize) || 0,
          assetSha256: r.assetSha256 || '',
        };
        if (manual) openUpdateModal();
        else toast('发现新版本 v' + (r.latest || '') + '，可在「设置 → 版本更新」下载', 4600);
      } else {
        S.dkUpdate = { state: 'latest', latest: r.latest || '', url: r.url || '' };
        if (manual) toast('已是最新版本 v' + (r.current || UPD.version || ''));
      }
    } catch (e) {
      S.dkUpdate = { state: 'error', latest: '', url: '', error: String((e && e.message) || e || '网络不可用') };
      if (manual) toast('检查更新失败：' + S.dkUpdate.error, 3400);
    }
    renderDkCards();
  }
  const cacheSel = new Set();
  function cacheRowHTML(e) {
    const on = cacheSel.has(e.key);
    return `<div class="dk-cache-row selectable${on ? ' selected' : ''}" data-key="${escAttr(e.key)}">
      <button type="button" class="row-check${on ? ' on' : ''}" data-act="cache-check" role="checkbox" aria-checked="${on ? 'true' : 'false'}" aria-label="选择 ${escAttr(e.title || e.key)}">${on ? I.check : ''}</button>
      <span class="dk-cache-main"><b>${esc(e.title || e.key)}</b><small>${esc(e.artist || '未知歌手')} · ${fmtBytes(e.size)} · ${esc(dkAgo(e.used))}</small></span>
      <button type="button" class="icon-btn" data-act="cache-del" data-key="${escAttr(e.key)}" title="删除这首缓存" aria-label="删除这首缓存">${I.trash}</button>
    </div>`;
  }
  function cacheSelBarHTML() {
    const st = S.dkCache;
    const total = st ? st.entries.length : 0;
    const n = cacheSel.size;
    const all = total > 0 && n === total;
    const isDesk = !!(DK && DK.isDesktop);
    return `<button type="button" class="sel-all${all ? ' on' : ''}" data-act="cache-sel-all" role="checkbox" aria-checked="${all ? 'true' : 'false'}" aria-label="全选缓存歌曲"><span class="sel-box">${all ? I.check : ''}</span><span>${all ? '取消全选' : '全选'}</span></button>
      <span class="sel-count">${n ? '已选 ' + n + ' 首' : (isDesk ? '勾选歌曲后可批量导出 / 删除' : '勾选歌曲后可批量删除')}</span>
      <div class="sel-acts"${n ? '' : ' hidden'}>
        ${isDesk ? `<button type="button" class="btn sm primary" data-act="cache-export">${I.download}<span>导出所选</span></button>` : ''}
        <button type="button" class="btn sm ghost" data-act="cache-del-sel">${I.trash}<span>删除所选</span></button>
        <button type="button" class="btn sm ghost" data-act="cache-sel-clear">取消选择</button>
      </div>`;
  }
  function openCacheModal() {
    const st = S.dkCache;
    if (!st) { refreshDkSettings(); toast('缓存信息还在读取，稍等一下'); return; }
    if (!st.count) { toast('还没有缓存的歌曲'); return; }
    [].slice.call(cacheSel).forEach((k) => { if (!st.entries.some((e) => e.key === k)) cacheSel.delete(k); });
    const rows = st.entries.map(cacheRowHTML).join('');
    const free = st.free ? ` · 磁盘剩余 ${fmtBytes(st.free)}` : '';
    openModal('离线缓存', `
      <div class="export-card">
        <p class="export-tip">共 <b>${st.count}</b> 首 · 占用 <b>${fmtBytes(st.bytes)}</b>，上限 ${fmtBytes(st.limit)}${free}<br><small>存放位置：${esc(st.dir || '—')}</small></p>
        <div class="selbar" id="cache-selbar">${cacheSelBarHTML()}</div>
        <div class="dk-cache-list">${rows}</div>
      </div>`, '');
  }
  function syncCacheSelUI() {
    const bar = $('#cache-selbar');
    if (bar) bar.innerHTML = cacheSelBarHTML();
    $$('.dk-cache-row.selectable').forEach((row) => {
      const on = cacheSel.has(row.dataset.key);
      row.classList.toggle('selected', on);
      const box = row.querySelector('.row-check');
      if (!box) return;
      box.classList.toggle('on', on);
      box.setAttribute('aria-checked', on ? 'true' : 'false');
      box.innerHTML = on ? I.check : '';
    });
  }

  /* ============================================================
   * 本地音乐
   * ============================================================ */
  function isAudioFile(f) {
    return /^audio\//.test(f.type || '') || /\.(mp3|flac|m4a|wav|ogg|oga|aac|opus|wma|ape|aiff?)$/i.test(f.name || '');
  }

  function readDuration(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const a = new Audio();
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); try { URL.revokeObjectURL(url); a.removeAttribute('src'); a.load(); } catch (e) {} resolve(v); };
      const timer = setTimeout(() => finish(null), 6000);
      a.preload = 'metadata';
      a.onloadedmetadata = () => finish(isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration) : null);
      a.onerror = () => finish(null);
      a.src = url;
    });
  }

  async function importFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const audios = files.filter(isAudioFile);
    const lrcs = files.filter((f) => /\.(lrc|txt)$/i.test(f.name || ''));
    if (!audios.length && !lrcs.length) { toast('没有可导入的文件（支持音频与 .lrc 歌词）'); return; }
    if (audios.length) toast(`正在导入 ${audios.length} 个音频，稍等…`, 1600);

    const lrcMap = new Map();
    for (const f of lrcs) lrcMap.set(baseName(f.name).toLowerCase(), f);

    let added = 0, dup = 0, matched = 0;
    const fresh = [];
    for (const f of audios) {
      const key = 'local:' + hash53(f.name + '|' + f.size + '|' + (f.lastModified || 0));
      if (S.local.some((x) => x.key === key)) { dup++; continue; }
      try {
        await idb.put('files', key, f);
        const bk = baseName(f.name).toLowerCase();
        const lrc = lrcMap.get(bk);
        if (lrc) { await idb.put('lyrics', key, await lrc.text()); lrcMap.delete(bk); matched++; }
        const meta = {
          key, source: 'local', id: key, title: baseName(f.name), artist: '本地音乐', album: '',
          cover: '', tier: '', qtag: '', dur: null, size: f.size, fileName: f.name,
        };
        S.local.push(meta);
        fresh.push([meta, f]);
        added++;
      } catch (e) {
        console.warn('导入失败', f.name, e);
        toast('《' + f.name + '》导入失败：' + ((e && e.message) || '存储空间不足？'), 3000);
      }
    }

    // 只选了歌词文件：按文件名匹配已有的本地曲目
    if (lrcMap.size) {
      for (const t of S.local) {
        const bk = baseName(t.fileName || t.title || '').toLowerCase();
        const f = lrcMap.get(bk);
        if (f) {
          try { await idb.put('lyrics', t.key, await f.text()); lrcMap.delete(bk); matched++; } catch (e) {}
          if (S.current && S.current.key === t.key) loadLyric(S.current, token);
        }
      }
    }

    ls.set('local', S.local);
    if (S.view === 'local') renderMain();

    toast(`导入完成：新增 ${added} 首${dup ? '，跳过重复 ' + dup + ' 首' : ''}${matched ? '，匹配歌词 ' + matched + ' 首' : ''}`, 3000);

    // 时长在后台慢慢补
    for (const [meta, f] of fresh) {
      readDuration(f).then((d) => {
        if (!d) return;
        meta.dur = d;
        ls.set('local', S.local);
        if (S.current && S.current.key === meta.key) {
          if (!audio.duration || !isFinite(audio.duration)) { S.dur = d; setProgressUI(audio.currentTime || 0, d); }
        }
        if (S.view === 'local') { const sub = document.querySelector(`.row[data-key="${CSS.escape(meta.key)}"] .row-sub`); if (sub && sub.textContent.indexOf(fmtTime(d)) === -1) sub.textContent += ' · ' + fmtTime(d); }
      });
    }
  }

  async function removeLocal(key) {
    S.local = S.local.filter((x) => x.key !== key);
    S.favorites = S.favorites.filter((x) => x.key !== key);
    ls.set('local', S.local);
    ls.set('favorites', S.favorites);
    try { await idb.del('files', key); await idb.del('lyrics', key); } catch (e) {}
    const qi = S.queue.findIndex((x) => x.key === key);
    if (qi >= 0) {
      S.queue.splice(qi, 1);
      if (qi < S.qIndex) S.qIndex--;
      if (S.current && S.current.key === key) { S.qIndex = -1; stopPlayback(); }
    }
    renderQueue();
    if (S.view === 'local') renderMain();
    toast('已移除本地记录');
  }

  /* ============================================================
   * 搜索
   * ============================================================ */
  let searchSeq = 0;
  function isNetError(e) {
    const m = (e && e.message) || '';
    return !!e && (e.name === 'TypeError' || e.name === 'AbortError' || /Failed to fetch|NetworkError|Load failed|fetch failed|aborted/i.test(m));
  }
  function humanizeErr(e) {
    const m = (e && e.message) || '';
    if (e && e.name === 'AbortError') return /无响应/.test(m) ? m : '请求超时（检查网络）';
    if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(m)) return '网络请求失败（被浏览器 / 预览沙箱拦截，或连不上接口）';
    return m || '请求失败';
  }
  function interleave(lists) {
    const out = [];
    const max = lists.reduce((m, l) => Math.max(m, l.length), 0);
    for (let i = 0; i < max; i++) for (const l of lists) if (l[i]) out.push(l[i]);
    return out;
  }

  async function runSearch(reset) {
    const q = S.search.q.trim();
    if (!q) { S.search.state = 'idle'; renderMain(); return; }
    if (!reset) {
      if (S.search.state === 'loading' || !S.search.more) return;
    }
    if (reset) { S.search.results = []; S.search.page = 0; S.search.more = true; S.search.err = ''; S.selection.clear(); }
    const seq = ++searchSeq;
    S.search.state = 'loading';
    S.view = 'search';
    renderShellNav();
    renderMain();

    const page = S.search.page + 1;
    const tasks = [];
    for (const id of availableSources()) {
      if (!srcOn(id)) continue;
      tasks.push(BUILTIN[id].search(q, page, 20)
        .then((list) => ({ name: BUILTIN[id].name, list }))
        .catch((e) => ({ name: BUILTIN[id].name, err: e })));
    }
    for (const cs of S.meting) {
      if (!srcOn('meting:' + cs.id)) continue;
      tasks.push(metingProvider(cs).search(q, page, 20)
        .then((list) => ({ name: cs.name, list }))
        .catch((e) => ({ name: cs.name, err: e })));
    }
    if (!tasks.length) {
      S.search.state = 'done';
      S.search.err = '没有启用任何音源，去「自定义音源」或搜索页上方把音源标签点亮';
      renderMain();
      return;
    }

    const settled = await Promise.all(tasks);
    if (seq !== searchSeq) return;

    const lists = settled.filter((r) => r.list && r.list.length).map((r) => r.list);
    const errs = settled.filter((r) => r.err);
    const merged = interleave(lists);
    S.search.page = page;
    if (merged.length) S.search.results = S.search.results.concat(merged);
    S.search.more = settled.some((r) => r.list && r.list.length >= 20);
    if (merged.length) {
      S.search.err = '';
    } else if (errs.length) {
      const blocked = errs.some((e) => isNetError(e.err));
      S.search.err = errs.map((e) => e.name + '：' + humanizeErr(e.err)).join('；') +
        (blocked ? '。接口被拦或连不上：如果是在预览面板里打开，预览沙箱的 CSP 只放行 *.workbuddy.cn，外部接口会被浏览器拦下；请用 Chrome / Edge 直接打开本页面（或部署到线上）再试' : '');
    } else {
      S.search.err = '没有找到相关歌曲，换个关键词试试';
    }
    S.search.state = 'done';
    renderMain();
  }

  function toggleSourceChip(val) {
    const key = val.slice(4);
    if (BUILTIN[key] || key.indexOf('meting:') === 0) S.prefs.sources[key] = !srcOn(key);
    else return;
    ls.set('prefs', S.prefs);
    if (S.view === 'search' && S.search.q) runSearch(true);
    else renderMain();
  }

  /* ============================================================
   * 自定义音源：Meting / 直链 / 洛雪脚本
   * ============================================================ */
  function addMeting() {
    const name = ($('#m-name').value || '').trim();
    const base = ($('#m-base').value || '').trim();
    const server = $('#m-server').value;
    if (!/^https?:\/\//i.test(base)) { toast('接口地址要以 http:// 或 https:// 开头'); return; }
    if (location.protocol === 'https:' && /^http:\/\//i.test(base)) { toast('当前页面是 https，接口地址也得是 https，否则会被浏览器拦截'); return; }
    try { new URL(base); } catch (e) { toast('接口地址格式不对'); return; }
    const cs = { id: 'cs_' + uid(), name: name || ('Meting · ' + server), base, server };
    S.meting.push(cs);
    S.prefs.sources['meting:' + cs.id] = true;
    ls.set('meting', S.meting);
    ls.set('prefs', S.prefs);
    renderMain();
    toast('已添加音源《' + cs.name + '》，搜索页可以勾选它了');
  }

  function addLink() {
    const title = ($('#l-title').value || '').trim();
    const artist = ($('#l-artist').value || '').trim();
    const url = ($('#l-url').value || '').trim();
    const lrcRaw = ($('#l-lrc').value || '').trim();
    const msg = $('#link-msg');
    const bad = (m) => { if (msg) { msg.textContent = m; msg.className = 'form-msg err'; } toast(m); };
    if (!title) return bad('歌名不能为空');
    if (!/^https?:\/\//i.test(url)) return bad('音频地址要以 http(s):// 开头');
    const t = {
      key: 'link:' + uid(), source: 'link', id: '', title, artist: artist || '未知歌手', album: '',
      cover: '', tier: '', qtag: '', dur: null, url, lrcUrl: '', lrcText: '',
    };
    if (/\[\d{1,3}:\d{1,2}/.test(lrcRaw)) t.lrcText = lrcRaw;
    else if (/^https?:\/\//i.test(lrcRaw)) t.lrcUrl = lrcRaw;
    S.links.push(t);
    ls.set('links', S.links);
    renderMain();
    toast('已添加直链曲目《' + title + '》');
  }

  /* ---------- 洛雪脚本音源：本地文件 / 在线链接 / 订阅 JSON ---------- */
  function lxSetMsg(text, cls) {
    S.lxMsg = text; S.lxMsgCls = cls || '';
    const el = $('#lx-msg');
    if (el) { el.textContent = text; el.className = 'form-msg ' + (cls || ''); }
  }
  function nameFromUrl(u) {
    try {
      const seg = new URL(u, location.href).pathname.split('/').filter(Boolean).pop() || '';
      return decodeURIComponent(seg).replace(/\.js$/i, '') || '在线脚本';
    } catch (e) { return '在线脚本'; }
  }
  // 订阅 JSON 兼容：数组 / {plugins:[]} / {data:[]} / {items:[]} / {sources:[]}，条目可以是字符串或 {name,url,version}
  function parseSubscription(text) {
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error('JSON 解析失败：' + e.message); }
    let arr = null;
    if (Array.isArray(j)) arr = j;
    else if (Array.isArray(j.plugins)) arr = j.plugins;
    else if (Array.isArray(j.data)) arr = j.data;
    else if (Array.isArray(j.items)) arr = j.items;
    else if (Array.isArray(j.sources)) arr = j.sources;
    if (!arr) throw new Error('JSON 里没找到插件列表（plugins / data / items / sources）');
    const out = [];
    for (const it of arr) {
      if (typeof it === 'string') { if (/^https?:\/\//i.test(it)) out.push({ name: '', url: it, version: '', kind: '' }); continue; }
      if (!it || typeof it !== 'object') continue;
      const url = it.url || it.src || it.link || it.script || '';
      if (!/^https?:\/\//i.test(url)) continue;
      out.push({ name: String(it.name || it.title || ''), version: String(it.version || ''), url, kind: '' });
    }
    if (!out.length) throw new Error('订阅里没有可导入的 .js 地址');
    return out;
  }
  const MF_UNSUPPORTED = '这是 MusicFree 插件（module.exports 导出）。它依赖 axios / cheerio 等库，请求的接口也不允许浏览器跨域，纯静态网页跑不了；请改用洛雪（LX Music）格式的 .js 音源';

  async function addLxCode(code, nm, fromUrl) {
    if (!code || code.trim().length < 20) throw new Error('脚本内容为空或太短');
    const kind = (MusicLx.detectKind && MusicLx.detectKind(code)) || 'unknown';
    if (kind === 'mf') throw new Error(MF_UNSUPPORTED);
    const res = await MusicLx.createLx(code, nm);
    const id = 'lx_' + uid();
    S.lx.push({ id, name: nm, platforms: res.sources, handlers: res.handlers, lx: res.lx });
    const saved = { id, name: nm, script: code };
    if (fromUrl) saved.url = fromUrl;
    S.lxSaved.push(saved);
    S.lxStatus[id] = 'ok';
    if (!ls.set('lx', S.lxSaved)) toast('脚本较长，本地存储放不下，刷新页面后需要重新导入', 3600);
    return res;
  }

  async function addLxFromFile(file) {
    lxSetMsg('正在初始化脚本…', '');
    try {
      const code = await file.text();
      const nm = file.name.replace(/\.js$/i, '');
      const res = await addLxCode(code, nm, '');
      lxSetMsg('已加载，报名平台：' + (res.sources.join(' / ') || '无') + kwNote(res.sources), 'ok');
      toast('洛雪脚本已加载，报名平台：' + (res.sources.join(' / ') || '无') + kwNote(res.sources), 3200);
    } catch (e) {
      lxSetMsg('加载失败：' + ((e && e.message) || e), 'err');
      toast('脚本加载失败：' + ((e && e.message) || e), 3600);
    }
    if (S.view === 'sources') renderMain();
  }

  let lxCandSeq = 0;
  async function importLxFromUrl(raw) {
    const url = String(raw || '').trim();
    if (!/^https?:\/\//i.test(url)) { lxSetMsg('请填以 http:// 或 https:// 开头的地址', 'err'); return; }
    if (location.protocol === 'https:' && /^http:\/\//i.test(url)) { lxSetMsg('当前页面是 https，只能导入 https 地址', 'err'); return; }
    lxSetMsg('正在拉取…', '');
    S.lxCand = [];
    if (S.view === 'sources') renderMain();

    let text;
    try {
      text = await H.getText(url, { timeout: 15000 });
    } catch (e) {
      const m = isNetError(e) ? humanizeErr(e) : ((e && e.message) || String(e));
      lxSetMsg('在线导入失败：' + m, 'err');
      if (S.view === 'sources') renderMain();
      return;
    }

    // 是 JSON 订阅？
    let subs = null;
    if (/^[\[{]/.test(text.trim())) {
      try { subs = parseSubscription(text); }
      catch (e) { lxSetMsg('订阅解析失败：' + e.message, 'err'); if (S.view === 'sources') renderMain(); return; }
    }

    if (subs) {
      const seq = ++lxCandSeq;
      S.lxCand = subs;
      lxSetMsg('订阅里有 ' + subs.length + ' 个插件，正在识别类型…', '');
      renderMain();
      // 只拉源码看特征，不执行
      await Promise.all(subs.map(async (c) => {
        try {
          c._code = await H.getText(c.url, { timeout: 12000 });
          c.kind = (MusicLx.detectKind && MusicLx.detectKind(c._code)) || 'unknown';
        } catch (e) { c.kind = 'unknown'; }
      }));
      if (seq !== lxCandSeq) return;
      const nLx = subs.filter((c) => c.kind === 'lx').length;
      lxSetMsg(nLx ? `识别完成：${nLx} 个可用洛雪脚本，点右侧「导入」` : '识别完成：订阅里没有浏览器可用的洛雪脚本（MusicFree 插件不支持，原因见下方说明）', nLx ? 'ok' : 'err');
      if (S.view === 'sources') renderMain();
      return;
    }

    // 单个 .js 脚本：直接加载
    lxSetMsg('正在加载脚本…', '');
    try {
      const res = await addLxCode(text, nameFromUrl(url), url);
      lxSetMsg('已在线导入并加载，报名平台：' + (res.sources.join(' / ') || '无') + kwNote(res.sources), 'ok');
      toast('已在线导入脚本音源，报名平台：' + (res.sources.join(' / ') || '无') + kwNote(res.sources), 3200);
    } catch (e) {
      lxSetMsg('导入失败：' + ((e && e.message) || e), 'err');
    }
    if (S.view === 'sources') renderMain();
  }

  async function importCandidate(i) {
    const c = S.lxCand && S.lxCand[i];
    if (!c) return;
    if (c.kind === 'mf') { lxSetMsg(MF_UNSUPPORTED, 'err'); return; }
    lxSetMsg('正在导入「' + (c.name || nameFromUrl(c.url)) + '」…', '');
    try {
      const code = c._code || await H.getText(c.url, { timeout: 15000 });
      const nm = c.name || nameFromUrl(c.url);
      const res = await addLxCode(code, nm, c.url);
      lxSetMsg('已导入「' + nm + '」，报名平台：' + (res.sources.join(' / ') || '无') + kwNote(res.sources), 'ok');
      toast('已导入脚本音源：' + nm + kwNote(res.sources), 2800);
    } catch (e) {
      lxSetMsg('导入失败：' + ((e && e.message) || e), 'err');
    }
    if (S.view === 'sources') renderMain();
  }

  /* ---------- 脚本测一测：给各平台各试取一首，看脚本后端在浏览器里通不通 ---------- */
  const LX_TEST_TRACK = {
    wy: { source: 'netease', id: '186016', mid: '186016', title: '晴天', artist: '周杰伦' },
    tx: { source: 'tencent', id: '97773', mid: '0039MnYb0qxYhV', title: '晴天', artist: '周杰伦' },
    kw: { source: 'kuwo', id: '228908', mid: '228908', title: '晴天', artist: '周杰伦' },
  };
  const raceTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => {
      const e = new Error('超时（' + Math.round(ms / 1000) + ' 秒无响应）'); e.name = 'AbortError'; rej(e);
    }, ms)),
  ]);
  async function testLx(id) {
    const p = S.lx.find((x) => x.id === id);
    if (!p) { lxSetMsg('脚本还没初始化好，稍后再试', 'err'); if (S.view === 'sources') renderMain(); return; }
    const codes = p.platforms.filter((c) => LX_TEST_TRACK[c]);
    if (!codes.length) {
      lxSetMsg('「' + p.name + '」报名的平台（' + (p.platforms.join(' / ') || '无') + '）里没有能测的（只测网易云/QQ/酷我）', 'err');
      if (S.view === 'sources') renderMain(); return;
    }
    lxSetMsg('正在用「' + p.name + '」试取直链（每个平台最多 9 秒）…', '');
    if (S.view === 'sources') renderMain();
    const out = await Promise.all(codes.map(async (code) => {
      const t = Object.assign({ album: '', dur: 0, cover: '', quality: '', hash: '' }, LX_TEST_TRACK[code]);
      const label = LX_LABEL[code] || code;
      try {
        const r = await raceTimeout(MusicLx.resolveUrl(p, t), 9500);
        return (r && r.url) ? label + '：成功' : label + '：失败（脚本没有返回链接）';
      } catch (e) {
        return label + '：失败（' + humanizeErr(e) + '）';
      }
    }));
    const anyOk = out.some((x) => /：成功$/.test(x));
    S.lxTest[p.id] = anyOk ? 'ok' : 'fail';
    if (anyOk) delete S.lxCooldown[p.id]; else S.lxCooldown[p.id] = Date.now();
    const allTimeout = !anyOk && out.every((x) => /超时|无响应/.test(x));
    const note = anyOk ? ''
      : '。结论：这个脚本的后端在浏览器里取不到直链（没开跨域 / 被限流 / 后端休眠都会这样）。' +
        (allTimeout ? '三个平台全卡到超时，如果页面是双击 file:// 打开的，换成 http://127.0.0.1 之类本地服务再测，报错会更准确。' : '') +
        '注意：搜索页的「酷我」结果来自内置酷我搜索接口，和这个脚本通不通无关；脚本只负责取播放直链。';
    lxSetMsg('测试「' + p.name + '」→ ' + out.join('；') + note, anyOk ? 'ok' : 'err');
    if (S.view === 'sources') renderMain();
  }

  async function restoreLx() {
    for (const item of S.lxSaved) {
      try {
        const res = await MusicLx.createLx(item.script, item.name);
        S.lx.push({ id: item.id, name: item.name, platforms: res.sources, handlers: res.handlers, lx: res.lx });
        S.lxStatus[item.id] = 'ok';
      } catch (e) {
        S.lxStatus[item.id] = 'fail: ' + ((e && e.message) || e);
      }
    }
    // 恢复完成要重绘：音源页要刷新状态；搜索页要按脚本报名的平台（kw）补上「酷我」标签
    if (S.lxSaved.length && (S.view === 'sources' || S.view === 'search')) renderMain();
  }

  /* ============================================================
   * 交互：滑条、点击委托、键盘
   * ============================================================ */
  function bindSlider(barEl, onRatio) {
    let dragging = false;
    const ratioOf = (e) => {
      const r = barEl.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)));
    };
    barEl.addEventListener('pointerdown', (e) => {
      dragging = true;
      barEl.classList.add('drag');
      try { barEl.setPointerCapture(e.pointerId); } catch (err) {}
      onRatio(ratioOf(e), false);
      e.preventDefault();
    });
    barEl.addEventListener('pointermove', (e) => { if (dragging) onRatio(ratioOf(e), false); });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      barEl.classList.remove('drag');
      onRatio(ratioOf(e), true);
    };
    barEl.addEventListener('pointerup', end);
    barEl.addEventListener('pointercancel', end);
  }

  function setVolume(v) {
    v = Math.min(1, Math.max(0, v));
    S.prefs.volume = v;
    audio.volume = v;
    if (v > 0 && audio.muted) { audio.muted = false; S.prefs.muted = false; }
    ls.set('prefs', S.prefs);
    renderVolUI();
  }

  function syncPlayUI() {
    renderNowPlaying();
    syncRows();
  }

  function handleAction(act, el, e) {
    if (window.MusicRadio && window.MusicRadio.action(act, el, e)) return true;
    switch (act) {
      case 'src-info': {
        const info = SRC_INFO[el.dataset.info];
        if (info) openModal(info.title, `<div class="info-doc">${info.body}</div>`);
        return true;
      }
      case 'play': {
        if (e) e.stopPropagation();
        const row = el.closest('.row');
        if (row) onRowClick(row);
        return true;
      }
      case 'fav': {
        if (e) e.stopPropagation();
        const row = el.closest('.row');
        const t = row && currentList().find((x) => x.key === row.dataset.key);
        if (t) toggleFav(t);
        return true;
      }
      case 'add': {
        if (e) e.stopPropagation();
        const row = el.closest('.row');
        const t = row && currentList().find((x) => x.key === row.dataset.key);
        if (t) openAddToPlaylist(t);
        return true;
      }
      case 'row-check': {
        if (e) e.stopPropagation();
        const row = el.closest('.row');
        if (row) toggleRowSel(row.dataset.key);
        return true;
      }
      case 'sel-all': {
        toggleSelectAll();
        return true;
      }
      case 'sel-clear': {
        clearSelection();
        return true;
      }
      case 'sel-fav': {
        const tracks = selectedTracks();
        if (tracks.length) batchFav(tracks);
        return true;
      }
      case 'sel-add': {
        const tracks = selectedTracks();
        if (tracks.length) openBatchAddToPlaylist(tracks);
        return true;
      }
      case 'track-more': {
        if (e) e.stopPropagation();
        const row = el.closest('.row');
        const t = row && (currentList().find((x) => x.key === row.dataset.key) || S.modalTrack);
        if (t) openTrackMenu(t, !!row.dataset.local);
        return true;
      }
      case 'm-fav-cur': {
        const t = S.modalTrack;
        closeModal();
        if (t) toggleFav(t);
        return true;
      }
      case 'm-add-pl-cur': {
        const t = S.modalTrack;
        if (t) openAddToPlaylist(t);
        return true;
      }
      case 'm-queue-cur': {
        const t = S.modalTrack;
        closeModal();
        if (t) {
          S.queue.push(t);
          if (S.qIndex < 0) S.qIndex = 0;
          renderQueue();
          toast('已加入播放队列');
        }
        return true;
      }
      case 'm-del-local-cur': {
        const t = S.modalTrack;
        closeModal();
        if (t) removeLocal(t.key);
        return true;
      }
      case 'del-local': {
        const row = el.closest('.row');
        if (row) removeLocal(row.dataset.key);
        return true;
      }
      case 'play-local-all': playFrom(S.local, 0); return true;
      case 'play-fav-all':
        if (!S.favorites.length) toast('还没有收藏的歌'); else playFrom(S.favorites, 0);
        return true;
      case 'pick-files': {
        if (DK && DK.isDesktop) {
          DK.pickFiles('audio', true).then(filesFromPaths).then((fs) => { if (fs.length) importFiles(fs); });
          return true;
        }
        $('#file-input').click(); return true;
      }
      case 'pick-dir': {
        if (DK && DK.isDesktop) {
          DK.pickFolder().then(filesFromPaths).then((fs) => { if (fs.length) importFiles(fs); });
          return true;
        }
        $('#dir-input').click(); return true;
      }
      /* ---- 客户端：离线缓存 / 版本更新（网页端 DK 为 null，这些按钮根本不会渲染） ---- */
      case 'cache-clear': {
        if (!DK) return true;
        const st = S.dkCache;
        if (!st || !st.count) return true;
        if (!confirm('清空全部离线缓存？已缓存的 ' + st.count + ' 首歌曲下次播放时会重新下载。')) return true;
        DK.cacheClear().then((ns) => {
          if (!ns) return;
          S.dkCache = ns; renderDkCards();
          toast('已清空离线缓存，释放 ' + fmtBytes(st.bytes));
        });
        return true;
      }
      case 'cache-manage': { if (DK) openCacheModal(); return true; }
      case 'cache-check': {
        if (!DK) return true;
        if (e) e.stopPropagation();
        const row = el.closest('.dk-cache-row');
        const key = row && row.dataset.key;
        if (!key) return true;
        if (cacheSel.has(key)) cacheSel.delete(key); else cacheSel.add(key);
        syncCacheSelUI();
        return true;
      }
      case 'cache-sel-all': {
        if (!DK || !S.dkCache) return true;
        const entries = S.dkCache.entries || [];
        const all = entries.length > 0 && cacheSel.size === entries.length;
        if (all) cacheSel.clear(); else entries.forEach((x) => cacheSel.add(x.key));
        syncCacheSelUI();
        return true;
      }
      case 'cache-sel-clear': { cacheSel.clear(); syncCacheSelUI(); return true; }
      case 'cache-del-sel': {
        if (!DK || !cacheSel.size) return true;
        const keys = Array.from(cacheSel);
        if (!confirm('删除选中的 ' + keys.length + ' 首缓存？之后再听会重新下载。')) return true;
        (async () => {
          let st = S.dkCache;
          for (const k of keys) {
            const ns = await DK.cacheRemove(k);
            if (ns) st = ns;
          }
          cacheSel.clear();
          if (st) { S.dkCache = st; renderDkCards(); }
          if (st && st.count) openCacheModal(); else { closeModal(); toast('离线缓存已清空'); }
        })();
        return true;
      }
      case 'cache-export': {
        if (!DK || !DK.isDesktop || !cacheSel.size) return true;
        const keys = Array.from(cacheSel);
        (async () => {
          const dir = await DK.pickDir();
          if (!dir) return;
          toast('正在导出 ' + keys.length + ' 首到所选文件夹…', 2400);
          const r = await DK.cacheExport(keys, dir);
          if (r && r.error) { toast('导出失败：' + r.error, 4200); return; }
          const n = Array.isArray(r) ? r.length : 0;
          if (n) { cacheSel.clear(); syncCacheSelUI(); }
          toast(n ? `已导出 ${n} 首到 ${dir}` : '没有可导出的歌曲', 3800);
        })();
        return true;
      }
      case 'cache-dir-change': {
        if (!DK || !DK.isDesktop) return true;
        (async () => {
          const dir = await DK.pickDir();
          if (!dir) return;
          const st = S.dkCache;
          if (st && st.dir === dir) { toast('已经是当前缓存目录'); return; }
          const tip = st && st.count
            ? `已缓存的 ${st.count} 首（${fmtBytes(st.bytes)}）会先复制到新目录并校验，完成后才清理旧目录。\n\n新目录：${dir}\n\n继续吗？`
            : `把离线缓存目录改为：\n${dir}\n\n继续吗？`;
          if (!confirm(tip)) return;
          toast('正在迁移缓存，请稍候…', 2800);
          const r = await DK.cacheSetDir(dir);
          if (r && r.error) { toast('切换失败：' + r.error, 4600); return; }
          if (r) {
            S.dkCache = r; renderDkCards();
            toast('缓存目录已切换' + (r.count ? `，已迁移 ${r.count} 首` : ''), 3400);
          }
        })();
        return true;
      }
      case 'cache-dir-reset': {
        if (!DK || !DK.isDesktop) return true;
        const cur = S.dkCache;
        if (cur && cur.defaultDir && cur.dir === cur.defaultDir) { toast('已经是默认目录'); return true; }
        (async () => {
          const tip = cur && cur.count
            ? `已缓存的 ${cur.count} 首（${fmtBytes(cur.bytes)}）会先复制回默认目录并校验，完成后才清理旧目录。\n\n默认目录：${cur.defaultDir || '默认位置'}\n\n继续吗？`
            : '恢复默认缓存目录？';
          if (!confirm(tip)) return true;
          toast('正在迁移缓存，请稍候…', 2800);
          const r = await DK.cacheSetDir('');
          if (r && r.error) { toast('恢复失败：' + r.error, 4600); return true; }
          if (r) { S.dkCache = r; renderDkCards(); toast('已恢复默认缓存目录', 3200); }
          return true;
        })();
        return true;
      }
      case 'cache-del': {
        if (!DK) return true;
        const key = el.dataset.key || '';
        if (!key) return true;
        cacheSel.delete(key);
        DK.cacheRemove(key).then((st) => {
          if (!st) return;
          S.dkCache = st; renderDkCards();
          if (st.count) openCacheModal(); else { closeModal(); toast('离线缓存已清空'); }
        });
        return true;
      }
      case 'set-close-action': {
        if (!shellAvailable()) return true;
        const opt = el.dataset.closeOpt || 'ask';
        const meta = SHELL_CLOSE_OPTS.find((x) => x[0] === opt);
        DK.shellSetCloseAction(opt).then((st) => {
          if (st && st.error) { toast('保存失败：' + st.error, 3600); return; }
          S.shell.closeAction = (st && st.closeAction) || opt;
          renderShellCard();
          toast('关闭窗口时：' + (meta ? meta[1] : opt));
        });
        return true;
      }
      case 'close-tray': {
        if (!DK || !DK.isDesktop) return true;
        const remember = !!($('#close-remember') && $('#close-remember').checked);
        closeModal();
        (async () => {
          if (remember) {
            const st = await DK.shellSetCloseAction('tray');
            if (st && !st.error) { S.shell.closeAction = 'tray'; renderShellCard(); }
          }
          DK.shellHide();
        })();
        return true;
      }
      case 'close-quit': {
        if (!DK || !DK.isDesktop) return true;
        const remember = !!($('#close-remember') && $('#close-remember').checked);
        closeModal();
        (async () => {
          if (remember) {
            const st = await DK.shellSetCloseAction('quit');
            if (st && !st.error) S.shell.closeAction = 'quit';
          }
          DK.shellQuit();
        })();
        return true;
      }
      case 'check-update': { if (UPD) dkCheckUpdate(true); return true; }
      case 'open-update': { openUpdateModal(); return true; }
      case 'update-start': { updStartDownload(el && el.dataset ? el.dataset.mode : 'mirror'); return true; }
      case 'update-cancel': { updAbort(); if (updDl) { updDl.state = 'idle'; updDl.error = '已取消下载'; updDl.done = 0; } renderUpdateModal(); return true; }
      case 'update-install': { updInstallNow(); return true; }
      case 'update-share': { updShareNow(); return true; }
      case 'update-releases': {
        if (UPD && S.dkUpdate && S.dkUpdate.url) UPD.openUrl(S.dkUpdate.url);
        return true;
      }
      case 'open-link': {
        // 关于页外链：客户端里交给系统浏览器打开；网页端返回 false，交给 <a target="_blank"> 的默认行为
        if (!(UPD && UPD.openUrl)) return false;
        const url = el.dataset.url || el.getAttribute('href') || '';
        if (!url) return true;
        if (e) e.preventDefault();
        UPD.openUrl(url);
        return true;
      }
      case 'search-more': runSearch(false); return true;
      case 'hot-search': {
        const q = (el.dataset.q || '').trim();
        if (!q) return true;
        const qi = $('#q');
        if (qi) qi.value = q;
        const qc = $('#q-clear');
        if (qc) qc.hidden = false;
        S.search.q = q;
        S.selection.clear();
        S.view = 'search';
        closeRail();
        renderShellNav();
        runSearch(true);
        return true;
      }
      case 'set-theme': {
        applyTheme(el.dataset.themeOpt);
        toast('外观：' + THEME_LABEL[S.themeChoice]);
        return true;
      }
      case 'set-pad': {
        setPadMode(el.dataset.padOpt);
        renderShellNav();
        renderMain();
        toast('车机横屏兼容：' + PAD_LABEL[padMode] + (padActive() ? '（已生效）' : '（未命中）'));
        return true;
      }
      case 'set-skin': {
        applySkin(el.dataset.skinOpt);
        renderShellNav();
        renderMain();
        toast('主题色：' + (SKIN_LABEL[S.skin] || '科技简洁'));
        return true;
      }
      case 'set-accent': {
        applyAccent(el.dataset.accentOpt);
        renderMain();
        const a = ACCENTS.find((x) => x[0] === S.accent);
        toast('主题色：' + (a ? a[1] : S.accent));
        return true;
      }
      case 'set-quality': {
        setQuality(el.dataset.qualityOpt);
        closeQMenu();
        return true;
      }
      case 'set-sound': {
        setSound(el.dataset.soundOpt);
        closeSoundMenu();
        return true;
      }
      case 'new-playlist': openNewPlaylistModal(); return true;
      case 'import-playlist': switchView('import-playlist'); return true;
      case 'parse-playlist': parseImportPlaylist(); return true;
      case 'save-playlist': saveImportedPlaylist(); return true;
      case 'dir-play': {
        const group = el.dataset.group, key = el.dataset.key;
        let list = [];
        if (group === 'favorites') list = S.favorites;
        else if (window.MusicRadio && group === 'radioFav') list = window.MusicRadio.favTracks();
        else if (window.MusicRadio && group === 'radioCustom') list = window.MusicRadio.customTracks();
        const i = list.findIndex((x) => x.key === key);
        if (i >= 0) { if (S.current && S.current.key === key) togglePlay(); else playFrom(list, i); }
        return true;
      }
      case 'add-meting': addMeting(); return true;
      case 'del-meting': {
        const id = el.dataset.id;
        S.meting = S.meting.filter((c) => c.id !== id);
        delete S.prefs.sources['meting:' + id];
        ls.set('meting', S.meting); ls.set('prefs', S.prefs);
        renderMain();
        toast('已移除该音源');
        return true;
      }
      case 'pick-lx': {
        if (DK && DK.isDesktop) {
          DK.pickFiles('script', false).then(filesFromPaths).then((fs) => { if (fs.length) addLxFromFile(fs[0]); });
          return true;
        }
        $('#lx-input').click(); return true;
      }
      case 'import-lx-url': importLxFromUrl($('#lx-url') && $('#lx-url').value); return true;
      case 'import-cand': importCandidate(+el.dataset.i); return true;
      case 'test-lx': testLx(el.dataset.id); return true;
      case 'del-lx': {
        const id = el.dataset.id;
        S.lxSaved = S.lxSaved.filter((p) => p.id !== id);
        S.lx = S.lx.filter((p) => p.id !== id);
        delete S.lxStatus[id];
        ls.set('lx', S.lxSaved);
        renderMain();
        toast('已移除该脚本音源');
        return true;
      }
      case 'add-link': addLink(); return true;
      case 'play-link': playFrom(S.links, +el.dataset.i || 0); return true;
      case 'del-link': {
        const key = el.dataset.id;
        S.links = S.links.filter((t) => t.key !== key);
        ls.set('links', S.links);
        renderMain();
        toast('已移除直链曲目');
        return true;
      }
      case 'q-remove': {
        if (e) e.stopPropagation();
        removeFromQueue(+el.dataset.qi);
        return true;
      }
      case 'play-pl': {
        const p = S.playlists.find((x) => x.id === el.dataset.id);
        if (p) { if (!p.tracks.length) toast('这个歌单还没有歌'); else playFrom(p.tracks, 0); }
        return true;
      }
      case 'pl-more': {
        const p = S.playlists.find((x) => x.id === el.dataset.id);
        if (!p) return true;
        openModal('歌单操作', `<div class="act-menu">
          <button type="button" class="act-menu-item" data-act="rename-pl" data-id="${escAttr(p.id)}">${I.sliders}<span>重命名歌单</span></button>
          <button type="button" class="act-menu-item" data-act="export-pl" data-id="${escAttr(p.id)}">${I.upload}<span>导出歌单</span></button>
          <button type="button" class="act-menu-item danger" data-act="del-pl" data-id="${escAttr(p.id)}">${I.trash}<span>删除歌单</span></button>
        </div>`, '');
        return true;
      }
      case 'export-pl': {
        const p = S.playlists.find((x) => x.id === el.dataset.id);
        if (p) openExportModal('playlist', p.name, p.tracks);
        return true;
      }
      case 'fav-more': {
        openModal('我的收藏操作', `<div class="act-menu">
          <button type="button" class="act-menu-item" data-act="export-fav">${I.upload}<span>导出我的收藏</span></button>
        </div>`, '');
        return true;
      }
      case 'export-fav': openExportModal('favorites', '我的收藏', S.favorites); return true;
      case 'radio-more': {
        const tab = el.dataset.tab === 'custom' ? 'custom' : 'fav';
        openModal(tab === 'custom' ? '自定义电台操作' : '我的电台操作', `<div class="act-menu">
          <button type="button" class="act-menu-item" data-act="export-radio-${tab}">${I.upload}<span>${tab === 'custom' ? '导出自定义电台' : '导出我的电台收藏'}</span></button>
        </div>`, '');
        return true;
      }
      case 'export-radio-fav': openExportModal('radioFav', '我的电台（收藏）', window.MusicRadio ? window.MusicRadio.favTracks() : []); return true;
      case 'export-radio-custom': openExportModal('radioCustom', '自定义电台', window.MusicRadio ? window.MusicRadio.customTracks() : []); return true;
      case 'export-m3u': doExportM3U(); return true;
      case 'export-json': doExportJSON(); return true;
      case 'restore-json': pickRestoreJSON(); return true;
      case 'restore-m3u': pickRestoreM3U(); return true;
      case 'm3u-apply': applyM3U(el.dataset.target); return true;
      case 'rename-pl': {
        const p = S.playlists.find((x) => x.id === el.dataset.id);
        if (!p) return true;
        S.renameId = p.id;
        openModal('重命名歌单', '<div class="form-msg" style="padding:6px 8px 12px">给歌单换个名字</div>',
          `<input id="modal-input" placeholder="歌单名称" maxlength="24" value="${escAttr(p.name)}"><button type="button" class="btn primary" data-act="m-rename">保存</button>`);
        return true;
      }
      case 'del-pl': {
        const p = S.playlists.find((x) => x.id === el.dataset.id);
        if (!p) return true;
        closeModal();
        S.playlists = S.playlists.filter((x) => x.id !== p.id);
        ls.set('playlists', S.playlists);
        S.view = 'playlists';
        renderShellNav();
        renderMain();
        toast('已删除歌单《' + p.name + '》');
        return true;
      }
      case 'm-create': {
        const name = ($('#modal-input') && $('#modal-input').value) || '';
        const p = createPlaylist(name);
        closeModal();
        if (S.view === 'playlists' || S.view === 'mine') renderMain();
        toast('已创建歌单《' + p.name + '》');
        return true;
      }
      case 'm-create-add': {
        const name = ($('#modal-input') && $('#modal-input').value) || '';
        const track = S.modalTrack;
        const p = createPlaylist(name);
        if (track) addToPlaylist(p.id, track);
        closeModal();
        if (S.view === 'playlists' || S.view.indexOf('playlist:') === 0) renderMain();
        else syncRows();
        return true;
      }
      case 'm-add-pl': {
        const track = S.modalTrack;
        if (track && addToPlaylist(el.dataset.id, track)) { closeModal(); if (S.view.indexOf('playlist:') === 0) renderMain(); }
        return true;
      }
      case 'm-add-pl-batch': {
        const tracks = S.modalTracks;
        if (tracks && tracks.length) {
          const p = S.playlists.find((x) => x.id === el.dataset.id);
          const added = addTracksToPlaylist(el.dataset.id, tracks);
          closeModal();
          toast(added ? '已加入《' + (p ? p.name : '歌单') + '》' + added + ' 首' + (added < tracks.length ? '（其余已存在）' : '')
            : '选中的歌都已在《' + (p ? p.name : '歌单') + '》里了');
          if (S.view.indexOf('playlist:') === 0) renderMain();
        }
        return true;
      }
      case 'm-create-add-batch': {
        const name = ($('#modal-input') && $('#modal-input').value) || '';
        const tracks = S.modalTracks;
        const p = createPlaylist(name);
        if (tracks && tracks.length) addTracksToPlaylist(p.id, tracks);
        closeModal();
        toast('已新建《' + p.name + '》并加入 ' + (tracks ? tracks.length : 0) + ' 首');
        return true;
      }
      case 'm-rename': {
        const p = S.playlists.find((x) => x.id === S.renameId);
        const name = ($('#modal-input') && $('#modal-input').value || '').trim();
        if (p && name) { p.name = name; ls.set('playlists', S.playlists); }
        S.renameId = null;
        closeModal();
        renderShellNav();
        renderMain();
        return true;
      }
      default: return false;
    }
  }

  function onRowClick(row) {
    const list = currentList();
    const key = row.dataset.key;
    if (S.current && S.current.key === key) { togglePlay(); return; }
    const idx = list.findIndex((x) => x.key === key);
    if (idx >= 0) playFrom(list, idx);
  }

  /* 手机壳返回栈：视图切换记入 WebView 历史，Android 系统返回手势 / 返回键（WryActivity 走 goBack）才能逐级回退上一级；
     返回按钮在壳里改为 history.back()，不回压重复层级。 */
  let histReverting = false;   // popstate 回放中，switchView 不再压栈
  let histRootView = null;     // 初始根视图（弹回无状态历史项时回到这里）
  function histInit(v) {
    if (!MOBILE_SHELL) return;
    histRootView = v;
    try { history.replaceState({ ausic: 1, view: v, tab: '' }, ''); } catch (e) {}
  }
  function histPush(v, tab) {
    if (!MOBILE_SHELL || histReverting) return;
    try { history.pushState({ ausic: 1, view: v, tab: tab || '' }, ''); } catch (e) {}
  }
  /* 返回上一级：沉浸播放 / 弹窗 / 抽屉优先收起，其次点页面当前的返回按钮（自定义电台回到它自己的 tab） */
  function goBackLevel() {
    if (S.npvOpen) { closeNpv(); return true; }
    const modal = $('#modal');
    if (modal && modal.classList.contains('show')) { closeModal(); return true; }
    if (S.railOpen) { closeRail(); return true; }
    const btn = document.querySelector('#main .mine-back-btn');
    if (btn && btn.offsetParent !== null) { btn.click(); return true; }
    return false;
  }

  function switchView(v, tab) {
    if (v === 'mine' && isWide()) v = 'search'; // 桌面端没有「我的」聚合页
    const prev = S.view;
    S.view = v;
    if (window.MusicRadio && v === 'radio' && tab) window.MusicRadio.enter(tab);
    else if (window.MusicRadio && v === 'radio' && prev !== 'radio') window.MusicRadio.enter('directory');
    else if (window.MusicRadio && v === 'radio-fav' && prev !== v) window.MusicRadio.enter('fav');
    closeRail();
    renderShellNav();
    renderMain();
    histPush(v, tab);
    $('#main').scrollTop = 0;
  }

  function setRailTab(tab, silent) {
    S.prefs.railTab = tab;
    $$('.rail-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    $('#rail-lyric').hidden = tab !== 'lyric';
    $('#rail-queue').hidden = tab !== 'queue';
    if (tab === 'queue') renderQueue();
    if (!silent) ls.set('prefs', S.prefs);
  }
  function openRail(tab) {
    if (S.npvOpen) closeNpv();
    S.railOpen = true;
    $('#rail').classList.add('open');
    if (tab) setRailTab(tab);
  }
  function closeRail() {
    S.railOpen = false;
    $('#rail').classList.remove('open');
    // 兜底：万一外壳曾被滚动过，收起抽屉时一并把窗口归位
    const win = $('#win');
    if (win && win.scrollTop) win.scrollTop = 0;
  }
  // 沉浸式「正在播放」：歌词节点只搬不移（复用同一份 DOM，高亮/滚动/点击跳转全沿用）
  function openNpv() {
    if (S.npvOpen) return;
    closeRail();
    const lyrics = $('#lyrics');
    if (lyrics) $('#npv-lyr-slot').appendChild(lyrics);
    S.npvOpen = true;
    $('#npv').classList.add('open');
    $('#npv').setAttribute('aria-hidden', 'false');
    setProgressUI(S.time || 0, S.dur || ((S.current && S.current.dur) || 0));
  }
  function closeNpv() {
    if (!S.npvOpen) return;
    closeQMenu();
    closeSoundMenu();
    const lyrics = $('#lyrics');
    if (lyrics) $('#rail-lyric').appendChild(lyrics);
    S.npvOpen = false;
    $('#npv').classList.remove('open');
    $('#npv').setAttribute('aria-hidden', 'true');
  }

  function bindEvents() {
    /* ---- 老安卓车机手势解锁：在真实点击/触摸的同步栈内解锁 audio 元素（捕获阶段先于业务委托） ---- */
    ['touchstart', 'pointerdown', 'mousedown', 'click'].forEach((ev) => {
      document.addEventListener(ev, unlockAudioGesture, true);
    });
    /* ---- 音效：已选音效时，任何一次点击（用户手势内）顺手把 AudioContext 唤醒/建好，避免异步起播时被浏览器挂起 ---- */
    document.addEventListener('click', () => {
      if (!soundOn()) return;
      if (ensureEqGraph() && eqCtx && eqCtx.state === 'suspended') { try { eqCtx.resume(); } catch (e) {} }
    });
    /* ---- 点击委托 ---- */
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      const actEl = t.closest('[data-act]');
      if (actEl && handleAction(actEl.dataset.act, actEl, e)) return;
      const viewEl = t.closest('[data-view]');
      if (viewEl) {
        // 手机壳里返回按钮直接回退 WebView 历史（上一级就是历史里的上一条），不再往栈里多压一层
        if (MOBILE_SHELL && viewEl.closest('.mine-back-btn') && history.state && history.state.ausic) { history.back(); return; }
        switchView(viewEl.dataset.view, viewEl.dataset.tab); return;
      }
      const chipEl = t.closest('[data-chip]');
      if (chipEl) { toggleSourceChip(chipEl.dataset.chip); return; }
      const tabEl = t.closest('.rail-tab');
      if (tabEl) { setRailTab(tabEl.dataset.tab); return; }
      const lyrEl = t.closest('.lyr');
      if (lyrEl) {
        const sec = parseFloat(lyrEl.dataset.t) || 0;
        if (S.current) {
          ignoreWrapUntil = Date.now() + 800;
          try { audio.currentTime = sec; } catch (err) {}
          if (audio.paused && audio.src) audio.play().catch(() => {});
        }
        return;
      }
      const qEl = t.closest('.q-item');
      if (qEl) { playIndex(+qEl.dataset.qi); return; }
      const rowEl = t.closest('.row');
      if (rowEl) { onRowClick(rowEl); return; }
      if (t.closest('[data-close]')) closeModal();
    });

    /* ---- 搜索 ---- */
    $('#btn-settings').addEventListener('click', () => switchView('settings'));
    $('#btn-car').addEventListener('click', openCar);
    $('#npv-car').addEventListener('click', openCar);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target && e.target.id === 'import-link') {
        e.preventDefault(); parseImportPlaylist();
      }
    });

    $('#search-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = $('#q').value.trim();
      S.search.q = q;
      S.selection.clear();
      if (!q) { S.search.state = 'idle'; S.search.results = []; if (S.view === 'search') renderMain(); return; }
      S.view = 'search';
      closeRail();
      renderShellNav();
      runSearch(true);
    });
    $('#q').addEventListener('input', () => {
      const has = !!$('#q').value;
      $('#q-clear').hidden = !has;
      if (!has) { S.search.q = ''; S.search.state = 'idle'; S.search.results = []; S.selection.clear(); if (S.view === 'search') { renderMain(); } }
    });
    $('#q-clear').addEventListener('click', () => {
      $('#q').value = ''; $('#q-clear').hidden = true;
      S.search.q = ''; S.search.state = 'idle'; S.search.results = []; S.selection.clear();
      if (S.view === 'search') renderMain();
      $('#q').focus();
    });

    /* ---- 底栏 + 沉浸式「正在播放」 ---- */
    const cycleMode = () => {
      S.prefs.playMode = MODE_NEXT[S.prefs.playMode] || 'list';
      ls.set('prefs', S.prefs);
      renderNowPlaying();
      toast('播放模式：' + MODE_LABEL[S.prefs.playMode]);
    };
    const favCur = (e) => {
      if (e) e.stopPropagation();
      if (S.current) toggleFav(S.current); else toast('还没有在播放的歌');
    };
    const toggleMute = () => {
      audio.muted = !audio.muted;
      S.prefs.muted = audio.muted;
      ls.set('prefs', S.prefs);
      renderVolUI();
    };
    [['#p-play', togglePlay], ['#npv-play', togglePlay],
     ['#p-prev', prev], ['#npv-prev', prev],
     ['#p-next', next], ['#npv-next', next],
     ['#p-mode', cycleMode], ['#npv-mode', cycleMode],
     ['#p-fav', favCur], ['#npv-fav', favCur],
     ['#p-mute', toggleMute], ['#npv-mute', toggleMute]
    ].forEach(([sel, fn]) => $(sel).addEventListener('click', fn));
    $('#p-lyric').addEventListener('click', () => openRail('lyric'));
    $('#rail-close').addEventListener('click', closeRail);
    $('#queue-clear').addEventListener('click', () => {
      S.queue = []; S.qIndex = -1;
      renderQueue();
      stopPlayback();
    });

    const onSeek = (r, commit) => {
      const d = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : ((S.current && S.current.dur) || 0);
      if (!S.current || !d) return;
      const t = r * d;
      if (commit) { S.dragTime = null; ignoreWrapUntil = Date.now() + 800; try { audio.currentTime = t; } catch (e) {} S.time = t; setProgressUI(t, d); }
      else { S.dragTime = t; setProgressUI(t, d); }
    };
    bindSlider($('#p-bar'), onSeek);
    bindSlider($('#npv-bar'), onSeek);
    bindSlider($('#p-vbar'), (r) => setVolume(r));
    bindSlider($('#npv-vbar'), (r) => setVolume(r));

    $('#p-open-npv').addEventListener('click', openNpv);
    $('#p-open-npv').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openNpv(); }
    });
    $('#npv-back').addEventListener('click', closeNpv);
    $('#npv-more').addEventListener('click', () => {
      if (S.current) openTrackMenu(S.current);
      else toast('还没有在播放的内容');
    });
    $('#npv-qual').addEventListener('click', () => toggleQMenu());
    $('#npv-sound').addEventListener('click', () => toggleSoundMenu());
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof Element) || !t.closest('#npv-qual-wrap')) closeQMenu();
      if (!(t instanceof Element) || !t.closest('#npv-sound-wrap')) closeSoundMenu();
    });
    $('#npv-queue2').addEventListener('click', () => openRail('queue'));
    let npvTouchY = null;
    $('#npv').addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) npvTouchY = e.touches[0].clientY;
    }, { passive: true });
    $('#npv').addEventListener('touchend', (e) => {
      if (npvTouchY == null) return;
      const dy = e.changedTouches[0].clientY - npvTouchY;
      npvTouchY = null;
      if (dy > 70 && !(e.target.closest && e.target.closest('.lyrics'))) closeNpv();
    }, { passive: true });

    /* ---- 车载模式：大按键 + CD 左右滑动切歌 ---- */
    /* 点击涟漪：仅视觉反馈，不改变任何播放/收藏逻辑 */
    $('#car').addEventListener('pointerdown', (e) => {
      const btn = e.target.closest && e.target.closest('.car-exit,.car-btn,.car-play');
      if (!btn || btn.disabled) return;
      btn.classList.remove('tap');
      void btn.offsetWidth;
      btn.classList.add('tap');
    });
    $('#car').addEventListener('animationend', (e) => {
      if (e.animationName === 'carTap') e.target.classList.remove('tap');
    });
    $('#car-exit').addEventListener('click', closeCar);
    [['#car-play', togglePlay], ['#car-prev', prev], ['#car-next', next], ['#car-fav', favCur]]
      .forEach(([sel, fn]) => $(sel).addEventListener('click', fn));
    bindSlider($('#car-bar'), onSeek);
    const discWrap = $('#car-disc-wrap');
    const disc = $('#car-disc');
    const carArm = $('#car-arm');
    const setCarSwap = (on) => { carArm.classList.toggle('cd-swap', on); syncCarArmSwing(); };
    let carSwipe = null;
    let carSwapEnd = null;   // 当前换碟过场的收尾函数（过场未完就再次按下时立即结算）
    discWrap.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button !== 0) return;
      if (carSwapEnd) carSwapEnd();   // 上一轮换碟还没落地：直接结算（避免过场定时清理在拖拽途中介入→pointercancel）
      carSwipe = { x: e.clientX, y: e.clientY, id: e.pointerId, ok: true };
      disc.style.transition = 'none';
      try { discWrap.setPointerCapture(e.pointerId); } catch (err) {}
    });
    discWrap.addEventListener('pointermove', (e) => {
      if (!carSwipe || e.pointerId !== carSwipe.id) return;
      const dx = e.clientX - carSwipe.x, dy = e.clientY - carSwipe.y;
      if (Math.abs(dy) > 45 && Math.abs(dy) > Math.abs(dx)) carSwipe.ok = false;
      if (carSwipe.ok) {
        // 只挪唱片本体：唱臂支点始终固定在唱片上方，不跟着碟跑；横向拖动一开始就收起针头
        disc.style.transform = `translateX(${Math.max(-72, Math.min(72, dx * .5))}px)`;
        if (Math.abs(dx) > 8 && Math.abs(dx) >= Math.abs(dy) * 1.2) setCarSwap(true);
      }
    });
    /* 滑动换歌「换碟」：旧碟整张滑出去、新碟从另一侧滑进来（只有手指滑动触发；按钮 / 自动连播仍是原地换封面）
       唱臂支点不动，过场期间按暂停态收起针头，新碟落位后由 renderCar 的 .on 状态自然落回播放态 */
    const carSwapSlide = (dir) => {
      const go = () => {
        if (dir > 0) { next(); return; }
        // 右滑「上一首」= 换回上一张碟：不走 prev() 的「已播 >3 秒就重播当前」分支（换碟动效里碟都换走了，却还是同一首会很怪）
        const n = nextIndex(-1);
        if (n >= 0) playIndex(n);
      };
      const reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      if (!disc || reduce || document.hidden || discWrap.classList.contains('cd-swapping')) {
        // 不播过场（或上一轮换碟还没落地）：直接切歌，顺手把拖拽位移归位
        disc.style.transition = ''; disc.style.transform = '';
        setCarSwap(false);
        go(); return;
      }
      const D = 440;
      const left = dir > 0;   // 下一首：旧碟往左飞走、新碟自右而入；上一首镜像
      // 1) 旧碟克隆一张压在原位（封面 / 标芯、同心纹原样），整张滑出去
      const ghost = disc.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.style.transition = ''; ghost.style.transform = '';
      ghost.classList.add('cd-ghost', left ? 'cd-out-l' : 'cd-out-r');
      ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      discWrap.appendChild(ghost);
      discWrap.classList.add('cd-swapping');
      setCarSwap(true);   // 收起针头（同暂停态），支点留在唱片上方不动
      // 2) 切歌：renderCar 同步把新歌的封面 / 标芯换进真碟
      go();
      // 3) 新碟先停转、从另一侧滑入正中；清掉拖拽 inline transform 交还 cd-in-* 动画
      disc.style.transition = ''; disc.style.transform = '';
      disc.classList.add('cd-hold', left ? 'cd-in-r' : 'cd-in-l');
      const done = () => {
        if (carSwapEnd !== done) return;
        carSwapEnd = null;
        if (ghost.parentNode) ghost.remove();
        disc.classList.remove('cd-hold', 'cd-in-r', 'cd-in-l');
        discWrap.classList.remove('cd-swapping');
        setCarSwap(false);   // 新碟落位：恢复播放态落针（暂停态则保持收起）
        disc.style.transition = ''; disc.style.transform = '';
      };
      carSwapEnd = done;
      setTimeout(done, D + 40);
    };
    const endCarSwipe = (e) => {
      if (!carSwipe || e.pointerId !== carSwipe.id) return;
      const dx = e.clientX - carSwipe.x, dy = e.clientY - carSwipe.y, ok = carSwipe.ok;
      carSwipe = null;
      if (ok && Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        carSwapSlide(dx < 0 ? 1 : -1);   // 换碟动效接管（归位、切歌、清场都在里面）
        return;
      }
      disc.style.transition = 'transform .18s ease';
      disc.style.transform = '';
      setCarSwap(false);
    };
    discWrap.addEventListener('pointerup', endCarSwipe);
    discWrap.addEventListener('pointercancel', () => {
      carSwipe = null;
      disc.style.transition = ''; disc.style.transform = '';
      setCarSwap(false);
    });

    /* ---- 右栏歌词：手动滚动时暂停自动跟随 3.5 秒 ---- */
    const lyrBox = $('#lyrics');
    lyrBox.addEventListener('wheel', () => { lyricUserScrollAt = Date.now(); }, { passive: true });
    lyrBox.addEventListener('touchmove', () => { lyricUserScrollAt = Date.now(); }, { passive: true });

    /* ---- 文件选择 ---- */
    $('#file-input').addEventListener('change', (e) => { const fs = Array.from(e.target.files || []); e.target.value = ''; importFiles(fs); });
    $('#dir-input').addEventListener('change', (e) => { const fs = Array.from(e.target.files || []); e.target.value = ''; importFiles(fs); });
    $('#lx-input').addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) addLxFromFile(f); });
    document.addEventListener('change', (e) => {
      const tid = e.target && e.target.id;
      if (tid === 'pref-auto-rescue') {
        S.prefs.autoRescue = !!e.target.checked;
        ls.set('prefs', S.prefs);
        toast(S.prefs.autoRescue ? '已开启：拿不到直链会自动换平台同款' : '已关闭：拿不到直链只提示失败，不自动换平台');
      }
      if (tid === 'pref-native-lossless' && DK && DK.isDesktop) {
        S.prefs.nativeLossless = !!e.target.checked;
        ls.set('prefs', S.prefs);
        streamCache.clear(); prefetching.clear();   // 下一首按新开关重新取链
        toast(S.prefs.nativeLossless ? '已开启：无损取链失败时自动尝试原生接口' : '已关闭：仅使用网页取链');
      }
      /* 锁屏 / 车机歌词开关（默认开启）：关掉立刻还原歌名 + 歌手 */
      if (tid === 'pref-lock-lyric') {
        S.prefs.lockLyric = !!e.target.checked;
        ls.set('prefs', S.prefs);
        const lab = e.target.parentNode && e.target.parentNode.querySelector('.dk-switch-label');
        if (lab) lab.textContent = S.prefs.lockLyric ? '已开启' : '已关闭';
        if (S.current && !S.current.radio) applyMediaSessionMeta(S.current, true);   // force：同一句歌词也要按开关重算歌手行
        toast(S.prefs.lockLyric ? '已开启：锁屏 / 车机「正在播放」显示歌词' : '已关闭：只显示歌名与歌手');
      }
      /* 离线缓存总开关（默认关闭） */
      if (tid === 'dk-cache-enabled' && DK) {
        const on = !!e.target.checked;
        DK.cacheSetEnabled(on).then((st) => {
          if (!st) { renderDkCards(); return; }
          S.dkCache = st; renderDkCards();
          toast(on ? '已开启离线缓存：播放时会自动缓存到本机' : '已关闭离线缓存：不再缓存新歌，已有缓存保留');
        });
      }
      /* 上限滑块：松手（change）才提交给后端 */
      if (tid === 'dk-limit-range' && DK) {
        dkRanging = false;
        const gb = Math.max(1, Math.round(+e.target.value || 1));
        DK.cacheSetLimit(gb * DK_GB).then((st) => {
          if (!st) return;
          S.dkCache = st; renderDkCards();
          toast('缓存上限已设为 ' + gb + ' GB');
        });
      }
    });
    /* 拖动上限滑块时只实时更新数值显示，不打扰后端；拖动中屏蔽卡片重渲染 */
    document.addEventListener('input', (e) => {
      if (e.target && e.target.id === 'dk-limit-range') {
        dkRanging = true;
        const v = $('#dk-limit-val');
        if (v) v.textContent = Math.max(1, Math.round(+e.target.value || 1)) + ' GB';
      }
    });
    window.addEventListener('blur', () => { dkRanging = false; });
    /* ---- 窗口跨过窄屏 / 桌面断点时，视图与导航跟着切 ---- */
    let lastWide = isWide();
    window.addEventListener('resize', () => {
      document.documentElement.dataset.layout = padActive() ? 'carpad' : '';
      const w = isWide();
      if (w === lastWide) return;
      lastWide = w;
      if (w && S.view === 'mine') S.view = 'search';
      renderShellNav();
      renderMain();
    });

    /* ---- 手机壳：左边缘向右滑 = 返回上一级（iOS 壳没有系统返回手势；网页端 / 桌面壳不挂） ---- */
    if (MOBILE_SHELL) {
      let swipeBack = null;
      document.addEventListener('touchstart', (e) => {
        swipeBack = null;
        if (isWide() || e.touches.length !== 1) return;
        const t = e.touches[0];
        if (t.clientX > 28) return;
        // 进度条 / 输入框 / 歌词区等横向拖动控件不抢手势
        if (e.target && e.target.closest && e.target.closest('input,textarea,select,.p-progress,.npv-prog,.npv-btns,.lyrics,.car')) return;
        swipeBack = { x: t.clientX, y: t.clientY, ok: true };
      }, { passive: true });
      document.addEventListener('touchmove', (e) => {
        if (!swipeBack || e.touches.length !== 1) return;
        if (Math.abs(e.touches[0].clientY - swipeBack.y) > 40) swipeBack.ok = false; // 竖向滚动优先
      }, { passive: true });
      document.addEventListener('touchcancel', () => { swipeBack = null; }, { passive: true });
      document.addEventListener('touchend', (e) => {
        const g = swipeBack; swipeBack = null;
        if (!g || !g.ok) return;
        const t = e.changedTouches[0];
        if (t.clientX - g.x >= 72 && Math.abs(t.clientY - g.y) <= 48) goBackLevel();
      }, { passive: true });

      /* Android 系统返回手势 / 返回键：WryActivity 走 WebView goBack → popstate，按历史记录还原上一级视图 */
      window.addEventListener('popstate', (e) => {
        const st = e.state;
        histReverting = true;
        try {
          if (st && st.ausic) switchView(st.view, st.tab || undefined);
          else switchView(histRootView || (isWide() ? 'search' : 'mine'));
        } finally { histReverting = false; }
      });
    }

    /* ---- 拖拽导入 ---- */
    const main = $('#main');
    main.addEventListener('dragover', (e) => { const dz = e.target.closest && e.target.closest('#drop'); if (dz) { e.preventDefault(); dz.classList.add('over'); } });
    main.addEventListener('dragleave', (e) => { const dz = e.target.closest && e.target.closest('#drop'); if (dz && !dz.contains(e.relatedTarget)) dz.classList.remove('over'); });
    main.addEventListener('drop', (e) => {
      const dz = e.target.closest && e.target.closest('#drop');
      if (!dz) return;
      e.preventDefault();
      dz.classList.remove('over');
      importFiles(e.dataTransfer && e.dataTransfer.files);
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());

    /* ---- 键盘 ---- */
    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (e.key === 'Escape') e.target.blur();
        if (e.key === 'Enter' && e.target.id === 'modal-input') {
          const btn = $('#modal-foot .btn.primary');
          if (btn) { e.preventDefault(); btn.click(); }
        }
        if (e.key === 'Enter' && e.target.id === 'lx-url') { e.preventDefault(); importLxFromUrl(e.target.value); }
        return;
      }
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      else if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
      else if (e.key === 'Escape') {
        if ($('#npv-soundmenu') && !$('#npv-soundmenu').hidden) closeSoundMenu();
        else if ($('#npv-qmenu') && !$('#npv-qmenu').hidden) closeQMenu();
        else if (S.carOpen) closeCar();
        else if ($('#modal').classList.contains('show')) closeModal();
        else if (S.npvOpen) closeNpv();
        else closeRail();
      }
      else if (S.carOpen && e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
      else if (S.carOpen && e.key === 'ArrowRight') { e.preventDefault(); next(); }
    });

    /* ---- 弹层：点遮罩关闭已由 data-close 委托处理 ---- */
    $('#modal').addEventListener('click', (e) => { if (e.target.classList && e.target.classList.contains('modal-mask')) closeModal(); });

    /* ---- 回前台恢复：iOS 后台会冻结取链 / 暂停音频，这里兜底 ---- */
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !S.current) return;
      if (S.loading && Date.now() - loadingAt > 6000) {
        toast('后台打断了取链，正在续播…', 2400);
        startTrack(S.current, { autoplay: true });
        return;
      }
      if (!S.loading && wantPlay && audio.src && audioKey === S.current.key && audio.paused) {
        audio.play().catch(() => {
          wantPlay = false;
          toast('系统暂停了后台播放，点播放键继续', 3000);
          renderNowPlaying();
        });
      }
    });
  }

  /* ============================================================
   * 启动
   * ============================================================ */
  function loadState() {
    const saved = ls.get('prefs', {}) || {};
    S.prefs = Object.assign({ volume: 0.8, muted: false, playMode: 'list', sources: {}, railTab: 'lyric', autoRescue: true, quality: 'high', sound: 'off', nativeLossless: true, lockLyric: true }, saved);
    if (!EQ_PRESETS[S.prefs.sound]) S.prefs.sound = 'off';
    if (!S.prefs.sources || typeof S.prefs.sources !== 'object') S.prefs.sources = {};
    if (typeof S.prefs.volume !== 'number' || !isFinite(S.prefs.volume)) S.prefs.volume = 0.8;
    S.favorites = ls.get('favorites', []) || [];
    S.playlists = ls.get('playlists', []) || [];
    S.meting = ls.get('meting', []) || [];
    S.links = ls.get('links', []) || [];
    S.local = (ls.get('local', []) || []).filter((t) => t && t.key);
    S.lxSaved = ls.get('lx', []) || [];
  }

  async function boot() {
    loadState();
    S.osTheme = hashTheme();
    setPadMode(ls.get('padMode', 'auto'), true);
    S.view = isWide() ? 'search' : 'mine'; // pad 模式在 setPadMode 后才确定，按最终布局选初始页
    applySkin(ls.get('skin', 'clean'), true);
    applyAccent(ls.get('accent', 'orange'), false);
    const savedTheme = ls.get('theme', 'auto');
    applyTheme(savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : 'auto', true);
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || !e.data || e.data.type !== 'xz-theme') return;
      if (e.data.theme === 'dark' || e.data.theme === 'light') {
        S.osTheme = e.data.theme;
        applyTheme(S.themeChoice, true); // 自动模式跟随 OS；显式选过深浅色则保持用户偏好
      }
    });
    if (window.MusicRadio) window.MusicRadio.init(S, { ls, toast, renderMain, renderNowPlaying, renderShellNav });
    renderShellNav();
    renderMain();
    renderNowPlaying();
    renderLyric();
    audio.volume = S.prefs.volume;
    audio.muted = !!S.prefs.muted;
    renderVolUI();
    setRailTab(S.prefs.railTab === 'queue' ? 'queue' : 'lyric', true);
    histInit(S.view);
    bindAudio();
    bindEvents();
    bindMediaSession();
    // 桌面壳：读取「关闭窗口时」偏好；接管托盘 / 任务栏缩略图按钮发来的控制与关闭确认
    if (shellAvailable()) {
      refreshShellState();
      DK.on('shell://close-requested', () => openShellCloseConfirm());
      DK.on('shell://action', (act) => {
        if (act === 'prev') { wantPlay = true; prev(); }
        else if (act === 'next') { wantPlay = true; next(); }
        else if (act === 'playpause') togglePlay();
      });
    }
    restoreLx();
    window.MusicApp = {
      state: S, audio,
      search: (q) => { S.search.q = q; S.view = 'search'; renderShellNav(); runSearch(true); },
      play: (list, i) => playFrom(list, i), npv: openNpv, closeNpv, car: openCar, closeCar,
      setQuality, qualityTier, setSound, soundId, eqState,
      prefetchCount: () => streamCache.size, prefetchNext,
      getLoadingAge: () => loadingAt ? Date.now() - loadingAt : 0,
      getWantPlay: () => wantPlay,
    }; // 调试用句柄

    // 客户端壳（桌面 + 手机）：取版本号后自动检查一次更新（仅提示，不自动下载安装）
    if (UPD) {
      UPD.init().then(() => {
        applyTitle(S.current);   // 版本号取到后刷新一次窗口标题
        renderDkCards();
        if (DK) refreshDkSettings();   // 拉一次缓存总开关 / 上限，播放链路才知是否启用缓存
        setTimeout(() => { if (UPD.version) dkCheckUpdate(false); }, 3000);
      });
    }

    // 自检：IndexedDB 里已经不存在的本地记录（比如清了站点数据）就删掉
    try {
      const keys = await idb.keys('files');
      const set = new Set(keys.map(String));
      const before = S.local.length;
      S.local = S.local.filter((t) => set.has(t.key));
      if (S.local.length !== before) {
        ls.set('local', S.local);
        if (S.view === 'local') renderMain();
      }
    } catch (e) { /* IndexedDB 不可用就保持原样 */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
