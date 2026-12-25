/* radio.js — Aunger OS · 音乐「电台」频道（纯静态，无后端）
 * 数据源：① 我的收藏 ② Radio Browser 公共目录（免密钥、CORS） ③ 用户自定义直播流
 * 只收 HTTPS 直链，避免 https 页面被混合内容拦截；m3u8 标注「需 Safari」。
 */
(function (global) {
  'use strict';

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escAttr = (s) => esc(s).replace(/\n/g, ' ');
  const $ = (s, r) => (r || document).querySelector(s);
  const svg = (inner, attrs) => `<svg viewBox="0 0 24 24" ${attrs || 'fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"'}>${inner}</svg>`;
  const I = {
    radio: svg('<circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.8 4.8a10.2 10.2 0 0 0 0 14.4M19.2 4.8a10.2 10.2 0 0 1 0 14.4"/>'),
    heart: svg('<path d="M12 20.2s-7.4-4.4-9.4-9.1C1.2 7.7 3.4 4.5 6.8 4.5c2 0 3.7 1.1 5.2 3 1.5-1.9 3.2-3 5.2-3 3.4 0 5.6 3.2 4.2 6.6-2 4.7-9.4 9.1-9.4 9.1Z"/>', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"'),
    heartFill: svg('<path d="M12 20.2s-7.4-4.4-9.4-9.1C1.2 7.7 3.4 4.5 6.8 4.5c2 0 3.7 1.1 5.2 3 1.5-1.9 3.2-3 5.2-3 3.4 0 5.6 3.2 4.2 6.6-2 4.7-9.4 9.1-9.4 9.1Z"/>', 'fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"'),
    play: svg('<path d="M8 5.3v13.4a.7.7 0 0 0 1.1.6l10.4-6.7a.7.7 0 0 0 0-1.2L9.1 4.7A.7.7 0 0 0 8 5.3Z"/>', 'fill="currentColor"'),
    pause: svg('<rect x="6.6" y="5" width="3.8" height="14" rx="1.2"/><rect x="13.6" y="5" width="3.8" height="14" rx="1.2"/>', 'fill="currentColor"'),
    plus: svg('<path d="M12 5v14M5 12h14"/>', 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"'),
    trash: svg('<path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/>', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"'),
    more: svg('<circle cx="5" cy="12" r="1.55" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.55" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.55" fill="currentColor" stroke="none"/>'),
    download: svg('<path d="M12 4.5v11m0 0-4.4-4.4M12 15.5l4.4-4.4"/><path d="M4.5 15.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/>'),
    folder: svg('<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>'),
  };

  const HOSTS = ['https://de1.api.radio-browser.info', 'https://fi1.api.radio-browser.info'];
  const LIMIT = 30;
  const DIR_CACHE_KEY = 'radioDir';
  let S = null;
  let api = null;
  let reqSeq = 0;
  function cacheKey() { return S.radio.scope + '|' + (S.radio.q || ''); }
  function readCache() {
    const c = api.ls.get(DIR_CACHE_KEY, null);
    return c && Array.isArray(c.list) && c.key === cacheKey() ? c : null;
  }
  function saveCache(list) {
    api.ls.set(DIR_CACHE_KEY, { key: cacheKey(), list, at: Date.now() });
  }

  function https(u) {
    return String(u || '').replace(/^http:\/\//i, 'https://');
  }
  function isHls(u) {
    return /\.m3u8(?:[?#]|$)/i.test(String(u || ''));
  }
  /* 副标题只留有效标签与编码：滤掉国家、UNKNOWN、与徽章重复的 HLS/直播，并去重 */
  const NOISE = /^(china|中国|unknown|网络电台|直播|hls)$/i;
  function subParts(raw) {
    const banned = [raw.country, raw.state, 'China', '中国'].filter(Boolean).map((x) => String(x).trim().toLowerCase());
    const clean = (x) => {
      const s = String(x || '').trim();
      return s && !NOISE.test(s) && banned.indexOf(s.toLowerCase()) < 0 ? s : '';
    };
    const parts = [];
    const push = (value) => {
      String(value || '').split('·').forEach((x) => {
        const s = clean(x);
        if (s && !parts.some((p) => p.toLowerCase() === s.toLowerCase())) parts.push(s);
      });
    };
    push(raw.artist);
    const tags = String(raw.tags || '').split(',').map(clean).filter(Boolean);
    if (tags[0]) push(tags[0]);
    push(clean(raw.codec));
    return parts;
  }
  function makeTrack(raw) {
    const url = https(raw.url || raw.url_resolved || '');
    const codec = /^unknown$/i.test(String(raw.codec || '').trim()) ? '' : String(raw.codec || '').trim();
    const artist = subParts(raw).join(' · ');
    const key = raw.key || 'radio:' + (raw.stationuuid || url);
    return {
      key,
      title: String(raw.name || raw.title || '未命名电台').trim(),
      artist,
      album: '电台直播',
      cover: https(raw.favicon || raw.cover || ''),
      source: raw.source === 'radioCustom' ? 'radioCustom' : 'radio',
      url,
      codec,
      hls: isHls(url),
      note: raw.note || '',
      radio: true,
      dur: 0,
    };
  }
  function isFav(t) {
    return !!t && S.radioFav.some((x) => x.key === t.key);
  }
  function toggleFav(t) {
    if (!t) return;
    const i = S.radioFav.findIndex((x) => x.key === t.key);
    if (i >= 0) { S.radioFav.splice(i, 1); api.toast('已取消收藏电台'); }
    else { S.radioFav.unshift({ key: t.key, title: t.title, artist: t.artist, cover: t.cover, url: t.url, codec: t.codec, hls: t.hls }); api.toast('已收藏电台：' + t.title); }
    api.ls.set('radioFav', S.radioFav);
    if (S.view === 'radio' || S.view === 'radio-fav' || S.view === 'mine') api.renderMain();
    api.renderNowPlaying();
  }
  function radioBadge(t) {
    if (!t) return '';
    if (t.hls) return '<span class="sb sb-cus" title="HLS 直播流，Safari 原生可播；Chrome / Edge 通常因跨域限制无法播放">HLS·需 Safari</span>';
    return '<span class="sb sb-radio">电台</span>';
  }
  function rowHTML(t, i) {
    const playing = !!(S.current && S.current.key === t.key);
    const fav = isFav(t);
    const sub = [t.artist, t.note].filter(Boolean).join(' · ');
    return `<div class="row r-row ${playing ? 'playing' : ''} ${t.hls ? 'is-hls' : ''}" data-key="${escAttr(t.key)}" data-i="${i}">
      <button type="button" class="row-play" data-act="play" title="播放 / 暂停">${playing && S.playing && !S.loading ? I.pause : I.play}</button>
      <div class="row-cover">${I.radio}${t.cover ? `<img src="${escAttr(t.cover)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</div>
      <div class="row-main">
        <div class="row-title"><span class="rt-text">${esc(t.title)}</span></div>
        <div class="row-sub">${esc(sub)}</div>
      </div>
      ${radioBadge(t)}
      <div class="row-acts">
        <button type="button" class="row-act ${fav ? 'on' : ''}" data-act="radio-fav" title="${fav ? '取消收藏' : '收藏电台'}">${fav ? I.heartFill : I.heart}</button>
        ${t.source === 'radioCustom' ? `<button type="button" class="row-act" data-act="radio-del-custom" title="移除">${I.trash}</button>` : ''}
      </div>
    </div>`;
  }

  function currentList() { return S.radio.list || []; }

  function view(state) {
    S = state;
    // 底部「电台」只显示在线目录；收藏 / 自定义归到「我的」里，由各自的视图驱动
    const tab = S.view === 'radio-import' ? 'import'
      : S.view === 'radio-fav' ? 'fav'
        : (S.radio.tab === 'custom' || S.radio.tab === 'directory') ? S.radio.tab : 'directory';
    S.radio.tab = tab;
    const list = currentList();
    const st = S.radio;
    let tools = '';
    if (tab === 'directory') {
      tools = `<div class="r-tools">
        <form class="r-search" id="r-search" autocomplete="off">
          <input id="r-q" type="search" placeholder="搜索电台名称 / 标签，回车查询" value="${escAttr(st.q)}" spellcheck="false">
          <button type="submit" class="btn sm primary">搜索</button>
        </form>
        <div class="r-scope">
          <button type="button" class="r-pill ${st.scope === 'cn' ? 'on' : ''}" data-act="radio-scope" data-scope="cn">中国</button>
          <button type="button" class="r-pill ${st.scope === 'hot' ? 'on' : ''}" data-act="radio-scope" data-scope="hot">全球热门</button>
        </div>
      </div>`;
    } else if (tab === 'custom') {
      tools = '';
    } else if (tab === 'import') {
      tools = `<div class="r-custom">
        <p class="desc">添加自己的直播流（HTTPS 的 MP3 / AAC / OGG 直链最稳；HLS .m3u8 仅在 Safari 原生可播）。也可从 M3U 播放列表或 JSON 备份导回，地址只存在这台设备的浏览器里，不会上传。</p>
        <div class="form-grid">
          <div class="field"><label>电台名称</label><input id="rc-name" placeholder="如：我家的网络电台" maxlength="50"></div>
          <div class="field"><label>直播流地址</label><input id="rc-url" placeholder="https://…/live.mp3" spellcheck="false"></div>
        </div>
        <div class="form-actions"><button type="button" class="btn primary" data-act="radio-add-custom">${I.plus}<span>添加电台</span></button><span class="form-msg" id="rc-msg"></span></div>
        <div class="r-import-acts">
          <button type="button" class="btn ghost" data-act="restore-m3u">${I.download}<span>从 M3U 导入</span></button>
          <button type="button" class="btn ghost" data-act="restore-json">${I.folder}<span>从备份恢复</span></button>
        </div>
      </div>`;
    }
    let body;
    if (tab === 'import') body = '';
    else if (st.state === 'loading') body = '<div class="r-empty"><span class="spinner"></span><span>正在获取电台目录…</span></div>';
    else if (st.state === 'error') body = `<div class="r-empty"><b>目录暂时连不上</b><span>${esc(st.err || '稍后再试')}</span><button type="button" class="btn sm" data-act="radio-refresh">重试</button></div>`;
    else if (!list.length) {
      const hint = tab === 'directory' ? '换个关键词，或切到「全球热门」'
        : (tab === 'fav' ? '去「在线电台」点心形收藏' : '点右上角导入电台，添加直播流或导入第三方 M3U 列表');
      body = `<div class="r-empty"><b>这里还没有电台</b><span>${hint}</span></div>`;
    } else body = `<div class="r-list">${list.map(rowHTML).join('')}</div>`;

    const heading = tab === 'directory' ? '在线电台' : tab === 'custom' ? '自定义电台'
      : tab === 'import' ? '导入电台' : '我的电台（收藏）';
    const vsub = tab === 'directory' ? '直播流需联网，不支持离线；部分电台受跨域 / 防盗链限制可能连不上'
      : tab === 'import' ? '添加自己的直播流，或从 M3U 列表 / JSON 备份导回本机'
        : tab === 'custom' ? '自己添加的直播流与导入的第三方 M3U 列表，仅存本机'
          : '收藏的电台，跨「在线电台」与「自定义电台」通用';
    const acts = [];
    if (tab === 'directory') acts.push('<button type="button" class="btn" data-act="radio-refresh">刷新目录</button>');
    if (tab === 'custom') {
      acts.push(`<button type="button" class="btn ghost icon-only" data-view="radio-import" title="导入 / 添加电台" aria-label="导入电台">${I.download}</button>`);
      acts.push(`<button type="button" class="btn ghost icon-only" data-act="radio-more" data-tab="custom" title="导出电台" aria-label="导出电台">${I.more}</button>`);
    }
    if (tab === 'fav') acts.push(`<button type="button" class="btn ghost icon-only" data-act="radio-more" data-tab="fav" title="导出电台" aria-label="导出电台">${I.more}</button>`);
    // 在线电台 / 自定义电台：顶部标题本身就是互相切换的分段 Tab，不再显示大号 h2
    const showTabs = tab === 'directory' || tab === 'custom';
    const headMain = showTabs
      ? `<div class="r-tabs" role="tablist" aria-label="电台">
          <button type="button" role="tab" aria-selected="${tab === 'directory'}" class="r-tab ${tab === 'directory' ? 'on' : ''}" data-act="radio-tab" data-tab="directory">在线电台</button>
          <button type="button" role="tab" aria-selected="${tab === 'custom'}" class="r-tab ${tab === 'custom' ? 'on' : ''}" data-act="radio-tab" data-tab="custom">自定义电台</button>
        </div>`
      : `<h2>${heading}</h2>`;
    return `<section class="view r-view">
      <div class="vhead">
        <div><div class="r-head-main">${headMain}</div><div class="vsub">${vsub}</div></div>
        <div class="vacts">${acts.join('')}</div>
      </div>
      ${tools}
      ${body}
    </section>`;
  }

  function enter(tab) { setTab(tab); }

  function setTab(tab) {
    S.radio.tab = tab;
    S.radio.err = '';
    if (tab !== 'directory') reqSeq++; // 作废在途目录请求，防止晚到的结果把「自定义电台」刷回目录
    if (tab === 'fav') { S.radio.state = 'idle'; S.radio.list = S.radioFav.map(makeTrack); }
    else if (tab === 'custom') { S.radio.state = 'idle'; S.radio.list = S.radioCustom.map(makeTrack); }
    else {
      // 首次进入或换条件才请求；已有缓存直接显示，点「刷新目录」或搜索时才重新拉取
      const cached = readCache();
      if (cached) {
        S.radio.state = 'idle';
        S.radio.list = cached.list;
        api.renderMain(); // 必须重绘，否则从「自定义电台」切回「在线电台」不刷新
      } else loadDirectory();
      return;
    }
    api.renderMain();
  }

  async function loadDirectory(force) {
    const my = ++reqSeq;
    S.radio.tab = 'directory';
    const cached = force ? null : readCache();
    if (cached) {
      S.radio.state = 'idle';
      S.radio.list = cached.list;
      S.radio.err = '';
      api.renderMain();
      return;
    }
    S.radio.state = 'loading';
    S.radio.list = [];
    S.radio.err = '';
    api.renderMain();
    const params = new URLSearchParams({
      hidebroken: 'true', is_https: 'true', order: 'votes', reverse: 'true', limit: String(LIMIT),
    });
    if (S.radio.q) params.set('name', S.radio.q);
    else if (S.radio.scope === 'cn') params.set('countrycode', 'CN');
    let lastErr = '';
    for (const host of HOSTS) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12000);
        let res;
        try { res = await fetch(host + '/json/stations/search?' + params.toString(), { signal: ctrl.signal }); }
        finally { clearTimeout(timer); }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const arr = await res.json();
        if (!Array.isArray(arr)) throw new Error('目录返回格式异常');
        if (my !== reqSeq) return;
        // 只留 HTTPS 直链；MP3/AAC 优先，HLS 排后并标注
        const list = arr.filter((x) => x && /^https:\/\//i.test(https(x.url_resolved || x.url)))
          .map(makeTrack)
          .sort((a, b) => (a.hls - b.hls) || String(b.codec || '').localeCompare(String(a.codec || '')));
        S.radio.list = list;
        S.radio.state = 'idle';
        saveCache(list);
        api.renderMain();
        if (!list.length) api.toast('没有符合条件的 HTTPS 电台，换个关键词试试');
        return;
      } catch (e) { lastErr = e && e.message ? e.message : '网络请求失败'; }
    }
    if (my !== reqSeq) return;
    const fallback = readCache();
    if (fallback && fallback.list.length) {
      S.radio.list = fallback.list;
      S.radio.state = 'idle';
      api.renderMain();
      api.toast('刷新失败，仍显示上次目录');
      return;
    }
    S.radio.state = 'error';
    S.radio.err = lastErr;
    api.renderMain();
  }

  function addCustom() {
    const name = ($('#rc-name').value || '').trim();
    let url = ($('#rc-url').value || '').trim();
    const msg = $('#rc-msg');
    if (!name) { msg.textContent = '请填电台名称'; return; }
    if (!/^https?:\/\//i.test(url)) { msg.textContent = '请填完整地址（https:// 开头）'; return; }
    if (/^http:\/\//i.test(url)) {
      msg.textContent = 'http 直播流会被 https 页面拦截，请改用 https 地址';
      return;
    }
    if (S.radioCustom.some((x) => x.url === url)) { msg.textContent = '这个地址已经添加过了'; return; }
    const t = makeTrack({ name, url, stationuuid: 'custom-' + url, country: '自定义', tags: isHls(url) ? 'HLS' : '直播', source: 'radioCustom' });
    S.radioCustom.unshift({ key: t.key, title: t.title, artist: t.artist, cover: '', url: t.url, codec: t.codec, hls: t.hls });
    api.ls.set('radioCustom', S.radioCustom);
    S.view = 'radio';
    api.renderShellNav();
    setTab('custom');
    api.toast('已添加电台：' + name);
  }

  function action(act, el, e) {
    switch (act) {
      case 'radio-tab': setTab(el.dataset.tab); return true;
      case 'radio-scope': S.radio.scope = el.dataset.scope; S.radio.q = ''; loadDirectory(true); return true;
      case 'radio-refresh': loadDirectory(true); return true;
      case 'radio-fav': {
        if (e) e.stopPropagation();
        const row = el.closest('.row');
        const t = row && currentList().find((x) => x.key === row.dataset.key);
        if (t) toggleFav(t);
        return true;
      }
      case 'radio-del-custom': {
        const row = el.closest('.row');
        const key = row && row.dataset.key;
        S.radioCustom = S.radioCustom.filter((x) => x.key !== key);
        api.ls.set('radioCustom', S.radioCustom);
        setTab('custom');
        api.toast('已移除自定义电台');
        return true;
      }
      case 'radio-add-custom': addCustom(); return true;
      default: return false;
    }
  }

  function restoreTracks(kind, tracks) {
    const isCustom = kind === 'radioCustom';
    const key = isCustom ? 'radioCustom' : 'radioFav';
    const target = isCustom ? S.radioCustom : S.radioFav;
    const seen = new Set(target.map((x) => x.key));
    let added = 0;
    for (const t of tracks || []) {
      if (!t || !t.url || seen.has(t.key)) continue;
      target.unshift({ key: t.key, title: t.title, artist: t.artist, cover: t.cover, url: t.url, codec: t.codec, hls: t.hls });
      seen.add(t.key); added++;
    }
    if (added) {
      api.ls.set(key, target);
      api.renderNowPlaying();
      S.view = key === 'radioCustom' ? 'radio' : 'radio-fav';
      api.renderShellNav();
      setTab(key === 'radioCustom' ? 'custom' : 'fav');
    }
    return added;
  }

  function init(state, helpers) {
    S = state;
    api = helpers;
    S.radioFav = (api.ls.get('radioFav', []) || []).filter((x) => x && x.url);
    S.radioCustom = (api.ls.get('radioCustom', []) || []).filter((x) => x && x.url);
    S.radio = { tab: 'fav', scope: 'cn', q: '', state: 'idle', list: S.radioFav.map(makeTrack), err: '' };
    document.addEventListener('submit', (e) => {
      if (!e.target || e.target.id !== 'r-search') return;
      e.preventDefault();
      S.radio.q = (($('#r-q') || {}).value || '').trim();
      loadDirectory(true);
    });
  }

  global.MusicRadio = {
    init, view, action, currentList, enter, toggleFav, isFav, radioBadge,
    favTracks: () => S.radioFav.map(makeTrack),
    customTracks: () => S.radioCustom.map(makeTrack),
    restoreTracks,
    sourceName: () => '电台',
    playHint: (t) => (t && t.hls ? '这条是 HLS 直播流，Safari 可直接播放；Chrome / Edge 通常因跨域限制无法播放，建议换 MP3/AAC 电台' : ''),
  };
})(window);
