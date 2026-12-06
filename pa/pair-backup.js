// 配对信息的冗余备份：localStorage 之外，再放一份到 IndexedDB 和 Cache Storage。
// 背景：iOS 的 WebKit 会清理长时间没打开的网站数据，localStorage 被清后配对就丢了。
// 三处存储由系统独立管理，常常只丢其中一部分，启动时发现 localStorage 空了就从另外两处恢复。
// 限制（诚实说明）：系统整站清理时三处会一起消失，这时只能重新配对；想彻底不丢要用原生 App 的钥匙串。
(function (root) {
  "use strict";
  var DB = "pa-pair", STORE = "kv", KEY = "cfg";
  var CACHE = "pa-pair", URL_KEY = "./__pa-pairing__";

  function valid(cfg) {
    return !!cfg && typeof cfg === "object" && /^[\w.-]+\/[\w.-]+$/.test(String(cfg.repo || "")) &&
           !/(^|\/)\.+(\/|$)/.test(String(cfg.repo)) &&
           typeof cfg.key === "string" && cfg.key.length >= 40;
  }
  function parse(text) {
    try { var c = JSON.parse(text); return valid(c) ? c : null; } catch (e) { return null; }
  }

  function create(env) {
    function idb(mode, run) {
      return new Promise(function (resolve, reject) {
        if (!env.indexedDB) return reject(new Error("no indexedDB"));
        var open = env.indexedDB.open(DB, 1);
        open.onupgradeneeded = function () { open.result.createObjectStore(STORE); };
        open.onerror = function () { reject(open.error || new Error("idb open")); };
        open.onblocked = function () { reject(new Error("idb blocked")); };
        open.onsuccess = function () {
          var db = open.result, req;
          try {
            var tx = db.transaction(STORE, mode);
            req = run(tx.objectStore(STORE));
            tx.oncomplete = function () { db.close(); resolve(req && req.result); };
            tx.onerror = tx.onabort = function () { db.close(); reject(tx.error || new Error("idb tx")); };
          } catch (e) { try { db.close(); } catch (_) {} reject(e); }
        };
      });
    }
    function cache(run) {
      if (!env.caches) return Promise.reject(new Error("no caches"));
      return env.caches.open(CACHE).then(run);
    }

    var backends = [
      { name: "indexedDB",
        save: function (text) { return idb("readwrite", function (s) { return s.put(text, KEY); }); },
        read: function () { return idb("readonly", function (s) { return s.get(KEY); }); },
        clear: function () { return idb("readwrite", function (s) { return s.delete(KEY); }); } },
      { name: "cache",
        save: function (text) { return cache(function (c) { return c.put(URL_KEY, new env.Response(text)); }); },
        read: function () { return cache(function (c) { return c.match(URL_KEY); }).then(function (r) { return r ? r.text() : null; }); },
        clear: function () { return cache(function (c) { return c.delete(URL_KEY); }); } }
    ];
    function swallow(p) { return p.then(function () { return true; }, function () { return false; }); }

    return {
      // 写入所有可用后端；任何一个失败都不影响其它，返回成功的后端数。
      save: function (cfg) {
        if (!valid(cfg)) return Promise.resolve(0);
        var text = JSON.stringify(cfg);
        return Promise.all(backends.map(function (b) { return swallow(b.save(text)); })).then(function (rs) {
          return rs.filter(Boolean).length;
        });
      },
      // 依次读，取到第一份合法的；都没有返回 null。
      restore: function () {
        return backends.reduce(function (acc, b) {
          return acc.then(function (found) {
            if (found) return found;
            return b.read().then(function (t) { return t ? parse(t) : null; }, function () { return null; });
          });
        }, Promise.resolve(null));
      },
      clear: function () {
        return Promise.all(backends.map(function (b) { return swallow(b.clear()); })).then(function () { return true; });
      }
    };
  }

  var api = { create: create, valid: valid };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PaPairBackup = api;
})(typeof window !== "undefined" ? window : this);
