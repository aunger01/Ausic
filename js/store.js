/* store.js — 本地持久化：IndexedDB（音频文件 / 歌词）+ localStorage（歌单 / 收藏 / 偏好 / 音源） */
(function (global) {
  'use strict';

  const DB_NAME = 'aunger-music';
  const DB_VER = 1;
  const LS_PREFIX = 'aunger-music:v1:';

  let dbPromise = null;
  let memFallback = null; // IndexedDB 不可用时退回内存

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VER); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
        if (!db.objectStoreNames.contains('lyrics')) db.createObjectStore('lyrics');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
      req.onblocked = () => reject(new Error('IndexedDB 被其他标签页占用'));
    }).catch((e) => { memFallback = new Map(); throw e; });
    return dbPromise;
  }

  function run(store, mode, fn) {
    return openDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const os = tx.objectStore(store);
      const req = fn(os);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  }

  const idb = {
    async put(store, key, val) {
      try { await run(store, 'readwrite', (os) => os.put(val, key)); }
      catch (e) { if (memFallback) memFallback.set(store + ':' + key, val); else throw e; }
    },
    async get(store, key) {
      try { return await run(store, 'readonly', (os) => os.get(key)); }
      catch (e) { if (memFallback) return memFallback.get(store + ':' + key); throw e; }
    },
    async del(store, key) {
      try { await run(store, 'readwrite', (os) => os.delete(key)); }
      catch (e) { if (memFallback) memFallback.delete(store + ':' + key); }
    },
    async keys(store) {
      try { return await run(store, 'readonly', (os) => os.getAllKeys()); }
      catch (e) { return memFallback ? [...memFallback.keys()].filter(k => k.startsWith(store + ':')).map(k => k.slice(store.length + 1)) : []; }
    },
  };

  const ls = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem(LS_PREFIX + key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    },
    set(key, val) {
      try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(val)); return true; }
      catch (e) { return false; }
    },
    del(key) {
      try { localStorage.removeItem(LS_PREFIX + key); } catch (e) {}
    },
  };

  global.MusicStore = { idb, ls, PREFIX: LS_PREFIX };
})(window);
