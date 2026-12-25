/* lx.js — 洛雪音乐（LX Music）自定义音源脚本的浏览器端兼容层（实验性）
 *
 * 洛雪脚本的约定：
 *   globalThis.lx = { EVENT_NAMES, request, on, send, utils, env, version, currentScriptInfo }
 *   脚本调用 lx.send('inited', { status, sources }) 报名支持的平台（wy / tx / kw / kg / mg …）
 *   宿主调用脚本注册的 on('request') 处理器，拿 { source, action, info } → 返回直链 / 歌词
 *
 * 浏览器里没有 Electron 宿主，这里用 fetch 顶替 lx.request：
 *   → 脚本访问的接口若允许跨域（CORS）就能用，否则会失败并提示。
 * 只实现 musicUrl 这一个 action（搜索由播放器自己的在线音源负责）。
 */
(function (global) {
  'use strict';

  const EVENT_NAMES = { request: 'request', inited: 'inited', updateAlert: 'updateAlert' };
  const LX_TO_SRC = { wy: 'netease', tx: 'tencent', kw: 'kuwo' }; // 洛雪平台代号 → 本播放器音源 id
  const SRC_TO_LX = { netease: 'wy', tencent: 'tx', kuwo: 'kw' };

  function notSupported(what) {
    return function () { throw new Error('该脚本用到了 ' + what + '，浏览器版暂不支持'); };
  }

  function createLx(code, name) {
    return new Promise((resolve, reject) => {
      const handlers = {};
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error('音源脚本初始化超时（8 秒内没有收到 inited）')); }
      }, 8000);

      const lx = {
        EVENT_NAMES,
        env: 'desktop',
        version: '2.0.0',
        currentScriptInfo: {
          name: name || '自定义音源', description: '', version: '', author: '', homepage: '', rawScript: code,
        },
        utils: {
          crypto: new Proxy({}, { get() { return notSupported('lx.utils.crypto'); } }),
          zlib: { inflate: notSupported('lx.utils.zlib'), deflate: notSupported('lx.utils.zlib') },
          buffer: {
            from(data) {
              if (typeof data === 'string') return new TextEncoder().encode(data);
              if (data instanceof ArrayBuffer) return new Uint8Array(data);
              return Uint8Array.from(data || []);
            },
            bufToString(buf) { return new TextDecoder().decode(buf); },
            bufToHex(buf) { return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join(''); },
          },
          str2buf(s) { return new TextEncoder().encode(s); },
        },

        // lx.request(url, options, callback) / lx.request(url, callback)
        request(url, options, callback) {
          if (typeof options === 'function') { callback = options; options = {}; }
          options = options || {};
          const ms = options.timeout || 8000;
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), ms);
          fetch(url, {
            method: options.method || 'GET',
            headers: options.headers || {},
            body: options.body,
            signal: ctrl.signal,
          }).then(async (res) => {
            const text = await res.text();
            let body = text;
            try { body = JSON.parse(text); } catch (e) { /* 保留文本 */ }
            const resp = { statusCode: res.status, statusMessage: res.statusText, headers: res.headers, body };
            if (callback) callback(null, resp, body);
          }).catch((err) => {
            // 把超时换成带秒数的明确报错（保留 AbortError 名字方便上层识别为超时）
            if (err && err.name === 'AbortError') {
              const te = new Error('脚本请求超时（' + Math.round(ms / 1000) + ' 秒无响应）');
              te.name = 'AbortError';
              err = te;
            }
            if (callback) callback(err, null, null);
          }).finally(() => clearTimeout(t));
          return () => ctrl.abort();
        },

        on(event, fn) {
          (handlers[event] = handlers[event] || []).push(fn);
        },

        send(event, data) {
          if (event !== EVENT_NAMES.inited) return;
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (!data || data.status === false) { reject(new Error('音源脚本自报初始化失败')); return; }
          // 洛雪脚本里 sources 是「平台 → 说明」的对象（{ wy: {...}, tx: {...} }），也兼容数组写法
          const raw = data.sources;
          let sources = [];
          if (Array.isArray(raw)) sources = raw.map(String);
          else if (raw && typeof raw === 'object') sources = Object.keys(raw);
          resolve({ sources, handlers, lx });
        },
      };

      const prev = global.lx;
      global.lx = lx;
      try {
        // 以 lx 为形参执行，脚本内既可写 lx.xxx 也可写 globalThis.lx.xxx
        const fn = new Function('lx', '"use strict";\n' + code + '\n');
        fn(lx);
      } catch (e) {
        if (!settled) { settled = true; clearTimeout(timer); reject(e); }
      } finally {
        // 脚本已经拿到闭包里的 lx，全局引用还原，避免多个脚本互相干扰
        if (global.lx === lx) global.lx = prev;
      }
    });
  }

  async function callHandler(provider, action, payload) {
    // 洛雪脚本统一用 on('request', fn) 注册，action 在回调参数里；这里兼容直接按 action 注册的写法
    const list = (provider.handlers && (provider.handlers.request || provider.handlers[action])) || [];
    if (!list.length) throw new Error('脚本没有注册请求处理器');
    let lastErr = null;
    for (const fn of list) {
      try {
        const out = await fn(Object.assign({ action }, payload));
        if (typeof out === 'string' && out) return out;
        if (out && typeof out === 'object') {
          if (out.url) return out.url;
          if (out.data && out.data.url) return out.data.url;
        }
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('脚本没有返回可用的链接');
  }

  // 用脚本音源给一首歌取直链
  async function resolveUrl(provider, track) {
    const lxSource = SRC_TO_LX[track.source];
    if (!lxSource || provider.platforms.indexOf(lxSource) === -1) return null;
    const musicInfo = {
      name: track.title,
      singer: track.artist,
      source: lxSource,
      // 网易云的 songmid 是数字 id；QQ 用 mid（strMediaMid）；酷我用数字 rid（如 118990）
      songmid: track.source === 'tencent' ? track.mid : track.id,
      strMediaMid: track.mid || track.id,
      albumName: track.album || '',
      albumId: '',
      interval: track.dur ? global.MusicProviders.helpers.fmtInterval(track.dur) : '',
      img: track.cover || '',
    };
    // 注意：不要给酷我塞 hash —— 有的脚本（如 render_api.js）优先用 musicInfo.hash ?? songmid，
    // 塞了 "MUSIC_xxx" 反而会把 rid 弄错；洛雪里 hash 本来是酷狗用的字段。
    const qualities = ['320k', '128k'];
    const isNetErr = (e) => !!e && (e.name === 'AbortError' || e.name === 'TypeError' || /Failed to fetch|NetworkError|Load failed|fetch failed/i.test(e.message || ''));
    let lastErr = null;
    for (const q of qualities) {
      try {
        const url = await callHandler(provider, 'musicUrl', { source: lxSource, info: { type: q, musicInfo } });
        if (url) return { url: global.MusicProviders.helpers.https(url), quality: '脚本音源 ' + q, verified: false, via: 'lx:' + provider.name };
      } catch (e) {
        lastErr = e;
        // 网络层失败（跨域被拦 / 超时 / 连不上）换 128k 也一样失败，直接收手，别让用户白等
        if (isNetErr(e)) break;
      }
    }
    throw lastErr || new Error('脚本音源取链失败');
  }

  // 判断脚本文本属于哪种协议：'lx'（洛雪）/ 'mf'（MusicFree 插件）/ 'unknown'
  function detectKind(code) {
    const t = String(code || '');
    if (/EVENT_NAMES|\blx\.send\s*\(|\blx\.on\s*\(|globalThis\.lx\b/.test(t)) return 'lx';
    if (/module\.exports\s*=|exports\.\w+\s*=/.test(t) && /getMediaSource|getLyric|\bsearch\s*\(/.test(t)) return 'mf';
    return 'unknown';
  }

  global.MusicLx = { createLx, resolveUrl, LX_TO_SRC, SRC_TO_LX, detectKind };
})(window);
