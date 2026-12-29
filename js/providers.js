/* providers.js — 在线音源的纯前端适配层
 *   内置：网易云 / QQ 音乐（搜索·取链·歌词都走带 CORS 的公共接口，无需自建后端）
 *   自定义：用户自己填的 Meting 兼容服务
 * 对外暴露 window.MusicProviders
 */
(function (global) {
  'use strict';

  const VKEYS = 'https://api.vkeys.cn/v2/music';
  const QIJIEYA = 'https://api.qijieya.cn/meting/';
  const LRCLIB = 'https://lrclib.net/api';
  const GD = 'https://music-api.gdstudio.xyz/api.php'; // 备用公共接口（搜索 / 取链，网易云可用）
  const OIAPI = 'https://oiapi.net/api/Kuwo';         // 酷我搜索（只给搜索列表，不给直链）
  // 网易云搜索的 Meting 备用实例（公开公益服务，返回速度快、带封面；搜索无分页参数，只用于第一页）
  const METING_SEARCH = [
    'https://api.qijieya.cn/meting/',
    'https://meting.hoyoo.dev/api',
    'https://meting-ve.2333332.xyz/api',
  ];

  /* ---------------- 基础工具 ---------------- */

  function enc(s) { return encodeURIComponent(String(s == null ? '' : s)); }

  // http → https（避免 https 页面里的混合内容拦截）；本机 / 局域网地址保持原样，它们没有 TLS
  function https(u) {
    if (!u) return '';
    return String(u).replace(/^http:\/\/(?!localhost\b|127\.|0\.0\.0\.0|[10]\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i, 'https://');
  }

  function coverOf(u) {
    u = https(u);
    if (!u) return '';
    if (/music\.126\.net/.test(u) && !/[?&]param=/.test(u)) u += '?param=240y240';
    return u;
  }

  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  function isTimeoutErr(e) {
    const m = (e && e.message) || '';
    return !!e && (e.name === 'AbortError' || /aborted|timeout|超时/i.test(m));
  }
  // 公共接口偶尔瞬时抽风：失败后隔一小会儿原样再试一次（只一次，避免刷接口）。
  // 已经等到超时的就不再重试——再等一轮只会让用户白等，直接交给下一个备用。
  async function retryOnce(fn, delay) {
    try { return await fn(); }
    catch (e) {
      if (isTimeoutErr(e)) throw e;
      await sleep(delay == null ? 450 : delay);
      return await fn();
    }
  }

  async function fetchWithTimeout(url, opts) {
    opts = opts || {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 12000);
    try {
      const init = Object.assign({}, opts, { signal: ctrl.signal });
      delete init.timeout;
      return await fetch(url, init);
    } finally { clearTimeout(timer); }
  }

  async function getText(url, opts) {
    const res = await fetchWithTimeout(url, opts);
    if (!res.ok) throw new Error('接口返回 HTTP ' + res.status);
    return await res.text();
  }

  async function getJSON(url, opts) {
    const text = await getText(url, opts);
    try { return JSON.parse(text); }
    catch (e) { throw new Error('接口返回的不是 JSON'); }
  }

  function parseDur(v) {
    if (v == null) return null;
    if (typeof v === 'number') return isFinite(v) ? Math.round(v) : null;
    const s = String(v).trim();
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s));
    let m = s.match(/(\d+)\s*分\s*(\d+)?\s*秒?/);
    if (m) return (+m[1]) * 60 + (m[2] ? +m[2] : 0);
    m = s.match(/^(\d+):(\d{1,2})$/);
    if (m) return (+m[1]) * 60 + (+m[2]);
    return null;
  }

  function fmtInterval(sec) {
    if (!sec) return '';
    const m = Math.floor(sec / 60), s = Math.round(sec % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  function shortQuality(q) {
    q = String(q || '');
    if (/臻音|母带|超清|Hi-Res/i.test(q)) return '臻品';
    if (/无损|SQ/i.test(q)) return '无损';
    if (/试听/.test(q)) return '试听';
    if (/HQ|高品/i.test(q)) return 'HQ';
    return '';
  }

  function firstArtist(a) {
    return String(a || '').split(/\s*[\/、,&]\s*|\s+feat\.?\s+/i)[0].trim();
  }

  /* 在线音质档位（设置 → 音质）：std=128k 省流量；high=320k（默认，与历史行为一致）；lossless=无损 FLAC。
     qijieya / gdstudio / 标准 Meting 都认 br 参数；QQ 音乐 vkeys 接口默认就是可用最高音质，不受此项影响。 */
  const TIER_BR = { std: 128, high: 320, lossless: 999 };
  const TIER_LABEL = { std: '标准 128k', high: '高品质 320k', lossless: '无损 FLAC' };
  function normTier(t) { return (t === 'std' || t === 'lossless') ? t : 'high'; }

  async function gdSearch(source, q, page, limit) {
    const d = await getJSON(`${GD}?types=search&source=${enc(source)}&name=${enc(q)}&count=${limit || 20}&pages=${page || 1}`, { timeout: 20000 });
    if (!Array.isArray(d)) throw new Error('备用搜索接口返回格式不认识');
    return d;
  }

  // 桌面端原生无损兜底：jfjt 要求官网 Referer，浏览器无法伪造，只有 Tauri 桌面壳能调用。
  // 开关与音质偏好同存于 aunger-music:v1:prefs.nativeLossless，默认开启；网页 / 手机壳自动跳过。
  async function nativeLossless(track) {
    const dk = global.AusicDesktop;
    if (!dk || !dk.isDesktop || typeof dk.resolveLossless !== 'function') return null;
    const prefs = global.MusicStore ? global.MusicStore.ls.get('prefs', {}) : {};
    if (prefs && prefs.nativeLossless === false) return null;
    try {
      const r = await dk.resolveLossless('netease', track.id);
      if (r && r.url) {
        return {
          url: r.url,
          quality: r.quality || '无损 FLAC',
          size: Number(r.size) || 0,
          verified: true,
          via: 'native-jfjt',
          tier: 'lossless',
        };
      }
    } catch (e) { /* 原生取链失败继续走原有降级链 */ }
    return null;
  }

  // Meting 搜索返回 [{ name/artist 或 title/author, url(=…&id=歌曲ID), pic, lrc }]，统一成 Ausic 曲目结构
  function metingSearchTracks(arr, limit) {
    if (!Array.isArray(arr)) throw new Error('Meting 搜索返回格式不认识');
    const out = [];
    for (const it of arr) {
      let id = '';
      try { id = new URL(String(it.url || '')).searchParams.get('id') || ''; } catch (e) { /* 解析失败跳过 */ }
      if (!id) continue;
      const artist = String(it.artist || it.author || '未知歌手').split('/').map((x) => x.trim()).filter(Boolean).join(' / ');
      out.push({
        key: 'netease:' + id, source: 'netease', id: String(id), mid: String(id),
        title: it.name || it.title || '未知歌曲',
        artist: artist || '未知歌手',
        album: '',
        cover: coverOf(it.pic || ''),
        quality: '', qtag: '', tier: '', dur: null,
      });
      if (limit && out.length >= limit) break;
    }
    return out;
  }

  /* ---------------- 内置：网易云 ---------------- */

  const netease = {
    id: 'netease', name: '网易云', tone: 'wy',
    async search(q, page, limit) {
      const lim = limit || 20;
      const pg = page || 1;
      // 1) 主接口 vkeys：公共接口偶尔瞬时返回 503 / 超时，失败先原地重试一次（超时不重试）
      let primaryErr;
      try {
        const d = await retryOnce(() => getJSON(`${VKEYS}/netease?word=${enc(q)}&page=${pg}&num=${lim}`, { timeout: 6000 }));
        if (!d || d.code !== 200 || !Array.isArray(d.data)) throw new Error((d && d.message) || '网易云搜索失败');
        return d.data.map((s) => ({
          key: 'netease:' + s.id,
          source: 'netease', id: String(s.id), mid: String(s.id),
          title: s.song || '未知歌曲',
          artist: String(s.singer || '未知歌手').split('/').map(x => x.trim()).join(' / '),
          album: s.album || '',
          cover: coverOf(s.cover),
          quality: s.quality || '', qtag: shortQuality(s.quality),
          tier: '', dur: null,
        }));
      } catch (e1) { primaryErr = e1; }
      // 2) 备用一：Meting 公共实例（快、带封面；只覆盖第一页，每个实例试一次）
      if (pg === 1) {
        for (const base of METING_SEARCH) {
          try {
            const arr = await getJSON(`${base}?type=search&id=${enc(q)}&server=netease`, { timeout: 6000 });
            const list = metingSearchTracks(arr, lim);
            if (list.length) return list;
          } catch (e3) { /* 换下一个实例 */ }
        }
      }
      // 3) 备用二：gdstudio（信息更全但实测常在 13–17 秒 / 偶尔无跨域头的 503；超时给足 20 秒，否则兜底形同虚设；超时不重试）
      try {
        const arr = await retryOnce(() => gdSearch('netease', q, pg, lim), 350);
        return arr.map((it) => ({
          key: 'netease:' + (it.url_id || it.id),
          source: 'netease', id: String(it.url_id || it.id), mid: String(it.url_id || it.id),
          title: it.name || '未知歌曲',
          artist: Array.isArray(it.artist) ? it.artist.join(' / ') : String(it.artist || '未知歌手'),
          album: it.album || '',
          cover: '',
          quality: '', qtag: '',
          tier: '', dur: parseDur(it.duration),
        }));
      } catch (e2) { /* 全部备用都失败：把主接口的错误抛出去给用户看 */ }
      throw primaryErr;
    },

    // opts.quality：std / high（默认）/ lossless —— 用 qijieya 的 br 参数向网易云要对应档位（默认值本就是 320k）；
    // 所选档位拿不到音频时逐级降回 320k；网络层失败才走 gdstudio 备用与「外链直跳」。
    // 实测（2026-12-28）：br=128 约 5.1MB / br=320 约 12.7MB / br=999（无损 FLAC）约 64MB；qijieya 会自动给该曲可用的最高档。
    async stream(track, opts) {
      const id = enc(track.id);
      const tier = normTier(opts && opts.quality);
      let netErr = null;
      let noLink = false;
      const chain = tier === 'lossless' ? ['lossless', 'native', 'high'] : (tier === 'std' ? ['std', 'high'] : ['high']);
      for (const t of chain) {
        if (t === 'native') {
          const native = await nativeLossless(track);
          if (native) return native;
          continue;
        }
        try {
          const res = await fetchWithTimeout(`${QIJIEYA}?type=url&id=${id}&server=netease&br=${TIER_BR[t]}`, { redirect: 'follow' });
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && ct.indexOf('audio') === 0 && res.url) {
            return { url: res.url, quality: TIER_LABEL[t], verified: true, via: 'qijieya', tier: t };
          }
          // 200 + text/html 空体：这首歌需要会员 / 已下架，或这个档位没有音频
          noLink = true;
        } catch (e) { netErr = e; } // 网络层失败：继续试下一档 / 备用取链
      }
      if (noLink && !netErr) {
        const err = new Error('网易云没有给出这首歌的直链（需要会员或已下架）');
        err.code = 'NOLINK';
        throw err;
      }
      // 备用：gdstudio 取链（直接返回 mp3 / flac 地址；实测 13–17 秒，超时给足 20 秒）
      try {
        const g = await getJSON(`${GD}?types=url&source=netease&id=${id}&br=${TIER_BR[tier]}`, { timeout: 20000 });
        if (g && g.url) return { url: https(g.url), quality: TIER_LABEL[tier], verified: true, via: 'gdstudio', tier };
      } catch (e) { /* 落到外链 */ }
      // 外链：无法预检，直接交给 <audio>，失败会走 error 事件
      return {
        url: 'https://music.163.com/song/media/outer/url?id=' + id,
        quality: '标准 128k', verified: false, via: 'outer', tier: 'std',
      };
    },

    async lyric(track) {
      const id = enc(track.id);
      // 1) vkeys 歌词（带翻译）
      try {
        const d = await getJSON(`${VKEYS}/netease/lyric?id=${id}`);
        if (d && d.code === 200 && d.data && d.data.lrc) {
          return { lrc: d.data.lrc, trans: d.data.trans || '', via: 'vkeys' };
        }
      } catch (e) { /* 继续降级 */ }
      // 2) qijieya meting 歌词（纯文本）
      try {
        const text = await getText(`${QIJIEYA}?type=lrc&id=${id}&server=netease`);
        if (text && /\[\d{1,3}:\d{1,2}/.test(text)) return { lrc: text, trans: '', via: 'qijieya' };
      } catch (e) { /* 继续降级 */ }
      // 3) lrclib
      return await lrclibLyric(track);
    },
  };

  /* ---------------- 内置：QQ 音乐 ---------------- */

  const tencent = {
    id: 'tencent', name: 'QQ 音乐', tone: 'tx',
    async search(q, page, limit) {
      const d = await retryOnce(() => getJSON(`${VKEYS}/tencent?word=${enc(q)}&page=${page || 1}&num=${limit || 20}`, { timeout: 6000 }));
      if (!d || d.code !== 200 || !Array.isArray(d.data)) throw new Error((d && d.message) || 'QQ 音乐搜索失败');
      return d.data.map((s) => {
        const mid = s.mid || String(s.id);
        const dur = parseDur(s.interval);
        // 注：vkeys 搜索结果的 pay 字段时准时不准（同一首歌 num=4 给「付费」、num=20 给「免费」），不能当依据
        const tier = '';
        return {
          key: 'tencent:' + mid,
          source: 'tencent', id: String(s.id), mid: String(mid),
          title: s.song + (s.subtitle ? ' ' + s.subtitle : ''),
          artist: s.singer || '未知歌手',
          album: s.album || '',
          cover: coverOf(s.cover),
          quality: s.quality || '', qtag: shortQuality(s.quality),
          tier, dur,
        };
      });
    },

    // vkeys 的 quality 默认 14（接口自动给可用最高音质），不随「设置 → 音质」变化
    async stream(track) {
      const d = await getJSON(`${VKEYS}/tencent?id=${enc(track.id)}&mid=${enc(track.mid)}`);
      if (!d || d.code !== 200 || !d.data || !d.data.url) {
        // vkeys 对拿不到直链的 QQ 曲目固定回 503「系统运行错误」（实测同一首每次都是 503，多是会员曲），重试无意义
        const why = d && d.code === 503 ? '接口 503，多半是会员曲' : ((d && d.message) || '接口没有返回链接');
        const err = new Error('QQ 音乐没给直链（' + why + '）');
        err.code = 'NOLINK';
        throw err;
      }
      const x = d.data;
      const kbps = Number(x.kbps) || 0;
      const trial = /试听/.test(x.quality || '') || (kbps > 0 && kbps < 100);
      return {
        url: https(x.url),
        quality: trial ? `试听 ${kbps}kbps` : (kbps ? `高品质 ${kbps}kbps` : '标准'),
        trial, verified: true, via: 'vkeys',
      };
    },

    async lyric(track) {
      try {
        const d = await getJSON(`${VKEYS}/tencent/lyric?id=${enc(track.id)}&mid=${enc(track.mid)}`);
        if (d && d.code === 200 && d.data && d.data.lrc) {
          return { lrc: d.data.lrc, trans: d.data.trans || '', via: 'vkeys' };
        }
      } catch (e) { /* 降级 */ }
      return await lrclibLyric(track);
    },
  };

  /* ---------------- 内置：酷我（仅搜索，取链交给洛雪脚本） ---------------- */

  const kuwo = {
    id: 'kuwo', name: '酷我', tone: 'kw', needsLx: true,
    async search(q, page, limit) {
      const d = await getJSON(`${OIAPI}?msg=${enc(q)}&page=${page || 1}&limit=${limit || 20}`);
      if (!d || Number(d.code) !== 1 || !d.data || !Array.isArray(d.data.items)) {
        throw new Error((d && d.message) || '酷我搜索失败');
      }
      return d.data.items.map((s, i) => {
        const rid = String(s.rid || '').replace(/^MUSIC_/i, '');
        const types = Array.isArray(s.types) ? s.types : [];
        const best = types.slice().sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
        return {
          key: 'kuwo:' + (rid || i),
          source: 'kuwo', id: rid || String(i), mid: rid || String(i), hash: s.rid || '',
          title: s.song || '未知歌曲',
          artist: String(s.singer || '未知歌手').split(/\s*[&、\/]\s*/).map((x) => x.trim()).filter(Boolean).join(' / '),
          album: s.album || '',
          cover: coverOf(s.picture),
          quality: best ? [best.format, best.bitrate ? best.bitrate + 'k' : ''].filter(Boolean).join(' ') : '',
          qtag: best && Number(best.bitrate) >= 1000 ? '无损' : '',
          tier: '', dur: parseDur(s.time),
        };
      });
    },

    // 酷我没有可用的公开取链接口：必须由报名了 kw 的洛雪脚本给直链
    async stream() {
      const err = new Error('酷我没有内置取链');
      err.code = 'NEED_LX';
      throw err;
    },

    async lyric(track) {
      // oiapi 详情不带歌词，直接用 lrclib 按歌名 + 歌手查
      return await lrclibLyric(track);
    },
  };

  /* ---------------- lrclib（通用歌词兜底） ---------------- */

  async function lrclibLyric(track) {
    const title = String(track.title || '').replace(/\s*[\(（\[【].*?[\)）\]】]\s*/g, ' ').trim();
    const artist = firstArtist(track.artist);
    if (!title) throw new Error('没有歌名，无法查询歌词');
    const url = `${LRCLIB}/search?track_name=${enc(title)}&artist_name=${enc(artist)}`;
    const d = await getJSON(url);
    if (!Array.isArray(d) || !d.length) throw new Error('lrclib 没有收录这首歌的歌词');
    const hit = d.find((x) => x.syncedLyrics) || d.find((x) => x.plainLyrics) || d[0];
    const lrc = hit.syncedLyrics || '';
    if (lrc) return { lrc, trans: '', via: 'lrclib' };
    // 只有纯文本：按 4 秒一行摊平，至少能看
    const plain = (hit.plainLyrics || '').split(/\r?\n/).filter(Boolean);
    if (!plain.length) throw new Error('lrclib 只有空歌词');
    const fake = plain.map((line, i) => `[${String(Math.floor(i * 4 / 60)).padStart(2, '0')}:${String(i * 4 % 60).padStart(2, '0')}.00]${line}`).join('\n');
    return { lrc: fake, trans: '', via: 'lrclib-plain' };
  }

  /* ---------------- 公开歌单导入（走 Meting 的 type=playlist，带 CORS，无需后端） ---------------- */

  // 识别用户从网易云 / QQ 音乐分享出来的公开歌单链接（或纯网易云歌单 ID）
  function parsePlaylistLink(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    if (/^\d+$/.test(s)) return { server: 'netease', id: s };
    let u;
    try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); }
    catch (e) { return null; }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (/^(music\.163\.com|www\.music\.163\.com|y\.music\.163\.com)$/.test(host)) {
      const hashQuery = (u.hash.split('?')[1] || '');
      const id = u.searchParams.get('id') || new URLSearchParams(hashQuery).get('id');
      if (id && /^\d+$/.test(id) && /playlist/i.test(u.pathname + ' ' + u.hash)) {
        return { server: 'netease', id };
      }
      return null;
    }
    if (/(^|\.)y\.qq\.com$/i.test(host)) {
      const m = u.pathname.match(/\/playlist\/(\d+)/) || u.pathname.match(/\/playsquare\/(\d+)/);
      const id = (m && m[1]) || u.searchParams.get('disstid') || u.searchParams.get('id')
        || (u.hash.match(/[?&#]id=(\d+)/) || [])[1];
      return id && /^\d+$/.test(id) ? { server: 'tencent', id } : null;
    }
    return null;
  }

  // 读取公开歌单曲目列表；返回与 Ausic 搜索结果一致的曲目对象，可直接存进歌单
  async function fetchPlaylist(server, id, customBase) {
    const isTx = server === 'tencent';
    const base = String(customBase || QIJIEYA).trim().replace(/\/+$/, '');
    if (!base) throw new Error('没有可用的 Meting 服务地址');
    const url = `${base}/?type=playlist&id=${enc(id)}&server=${enc(isTx ? 'tencent' : 'netease')}`;
    const d = await getJSON(url, { timeout: 20000 });
    if (!Array.isArray(d)) {
      const err = String((d && (d.error || d.message)) || '接口返回的不是歌单列表');
      throw new Error(err === 'unknown playlist id'
        ? '没找到这个歌单，请确认链接复制完整、且是公开歌单'
        : err);
    }
    return d.map((it, i) => {
      const songUrl = String(it.url || '');
      let sid = '';
      try { sid = new URL(songUrl).searchParams.get('id') || ''; } catch (e) {}
      const title = String(it.name || '未知歌曲');
      const artist = String(it.artist || '未知歌手').replace(/\s*\/\s*/g, ' / ');
      const cover = coverOf(it.pic);
      if (isTx) {
        // Meting 的 QQ 歌单只给 mid，没有数字 id；挂 _apiUrl 让播放直接走 Meting 取链
        const mid = sid || ('p' + i);
        return {
          key: 'tencent:' + mid, source: 'tencent', id: '', mid,
          title, artist, album: '', cover,
          quality: '', qtag: '', tier: '', dur: null,
          _apiUrl: songUrl || undefined,
        };
      }
      const nid = sid || String(i);
      return {
        key: 'netease:' + nid, source: 'netease', id: nid, mid: nid,
        title, artist, album: '', cover,
        quality: '', qtag: '', tier: '', dur: null,
      };
    }).filter((t) => t.title !== '未知歌曲');
  }

  /* ---------------- 自定义：Meting 兼容服务 ---------------- */

  function metingProvider(cs) {
    const base = /\/$/.test(cs.base) ? cs.base : cs.base + '/';
    const server = cs.server || 'netease';
    return {
      id: 'meting:' + cs.id, name: cs.name || 'Meting 音源', tone: 'cus', custom: true, server,
      async search(q, page, limit) {
        const d = await getJSON(`${base}?type=search&id=${enc(q)}&limit=${limit || 20}&server=${enc(server)}`);
        const arr = Array.isArray(d) ? d : (d && Array.isArray(d.data) ? d.data : null);
        if (!arr) throw new Error((d && (d.error || d.message)) || '接口返回格式不认识');
        const list = arr.map((it, i) => {
          const url = it.url || it.src || it.link || '';
          const id = String(it.id || it.songid || it.songmid || it.mid || ('p' + (page || 1) + '_' + i));
          return {
            key: `meting:${cs.id}:${id}:${i}`,
            source: 'meting', csId: cs.id, id,
            title: it.title || it.name || it.song || '未知歌曲',
            artist: it.author || it.artist || it.singer || '未知歌手',
            album: it.album || '',
            cover: coverOf(it.pic || it.cover || it.img || ''),
            quality: it.level || it.quality || '', qtag: '',
            tier: '', dur: parseDur(it.duration || it.interval || it.time),
            _apiUrl: url, _lrcUrl: it.lrc || it.lyric || '',
          };
        });
        return list;
      },
      async stream(track, opts) {
        if (track._apiUrl) {
          // 有的 Meting 搜索直接给可播地址；有的是 ?type=url 端点，<audio> 跟 302 也行
          return { url: https(track._apiUrl), quality: '自定义音源', verified: false, via: 'meting' };
        }
        // Meting 标准参数 br：high（320k）是 Meting 的默认值，URL 保持原样；标准 / 无损才显式带上
        const tier = normTier(opts && opts.quality);
        const brq = tier === 'high' ? '' : `&br=${TIER_BR[tier]}`;
        const u = `${base}?type=url&id=${enc(track.id)}&server=${enc(server)}${brq}`;
        return { url: u, quality: '自定义音源', verified: false, via: 'meting' };
      },
      async lyric(track) {
        const url = track._lrcUrl || `${base}?type=lrc&id=${enc(track.id)}&server=${enc(server)}`;
        const text = await getText(url);
        if (!text || !/\[\d{1,3}:\d{1,2}/.test(text)) throw new Error('没有拿到歌词');
        return { lrc: text, trans: '', via: 'meting' };
      },
    };
  }

  global.MusicProviders = {
    BUILTIN: { netease, tencent, kuwo },
    ORDER: ['netease', 'tencent', 'kuwo'],
    metingProvider, lrclibLyric, parsePlaylistLink, fetchPlaylist,
    quality: { BR: TIER_BR, LABEL: TIER_LABEL, norm: normTier },
    helpers: { enc, https, coverOf, parseDur, fmtInterval, shortQuality, firstArtist, fetchWithTimeout, getText, getJSON },
  };
})(window);
