// 配对冗余备份自测：localStorage 被清后，能从 IndexedDB / Cache Storage 恢复；解除配对要清干净。
var fs = require("fs");
var vm = require("vm");
var path = require("path");
var ROOT = path.join(__dirname, "..");
var Backup = require("../pair-backup.js");
var appSource = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
var swSource = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
var html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

var passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log("  [PASS] " + name); } else { failed += 1; console.log("  [FAIL] " + name); }
}
function tick() { return new Promise(function (r) { setTimeout(r, 5); }); }

// ---------- 假 IndexedDB / Cache Storage ----------
function fakeIDB(opts) {
  opts = opts || {};
  var data = {};
  return {
    data: data,
    open: function () {
      var req = {};
      setTimeout(function () {
        if (opts.failOpen) { req.error = new Error("denied"); return req.onerror && req.onerror(); }
        var db = {
          createObjectStore: function () {},
          close: function () {},
          transaction: function () {
            var tx = {};
            tx.objectStore = function () {
              function op(fn) {
                var r = {};
                setTimeout(function () { r.result = fn(); tx.oncomplete && tx.oncomplete(); }, 0);
                return r;
              }
              return {
                put: function (v, k) { return op(function () { data[k] = v; }); },
                get: function (k) { return op(function () { return data[k]; }); },
                delete: function (k) { return op(function () { delete data[k]; }); }
              };
            };
            return tx;
          }
        };
        req.result = db;
        req.onupgradeneeded && req.onupgradeneeded();
        req.onsuccess && req.onsuccess();
      }, 0);
      return req;
    }
  };
}
function fakeCaches(opts) {
  opts = opts || {};
  var store = {};
  function Response(t) { this.t = t; }
  Response.prototype.text = function () { return Promise.resolve(this.t); };
  return {
    store: store, Response: Response,
    caches: { open: function () {
      if (opts.fail) return Promise.reject(new Error("denied"));
      return Promise.resolve({
        put: function (u, r) { store[u] = r; return Promise.resolve(); },
        match: function (u) { return Promise.resolve(store[u]); },
        delete: function (u) { delete store[u]; return Promise.resolve(true); }
      });
    } }
  };
}

var KEY = Buffer.alloc(32, 7).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
var CFG = { repo: "mackhan/pa-sync", token: "", key: KEY, branch: "dev-a" };

async function main() {
  console.log("[模块]");
  var idb = fakeIDB(), fc = fakeCaches();
  var b = Backup.create({ indexedDB: idb, caches: fc.caches, Response: fc.Response });
  check("save 写入两个后端", (await b.save(CFG)) === 2);
  check("IndexedDB 里有一份", !!idb.data.cfg);
  check("Cache Storage 里有一份", Object.keys(fc.store).length === 1);
  var r = await b.restore();
  check("restore 读回同样的配对", r && r.repo === CFG.repo && r.key === KEY && r.branch === "dev-a");

  delete idb.data.cfg;
  r = await b.restore();
  check("IndexedDB 被清后从 Cache Storage 恢复", r && r.key === KEY);
  idb.data.cfg = JSON.stringify(CFG);
  Object.keys(fc.store).forEach(function (k) { delete fc.store[k]; });
  r = await b.restore();
  check("Cache Storage 被清后从 IndexedDB 恢复", r && r.key === KEY);
  delete idb.data.cfg;
  check("两处都被清 → null（整站清理时只能重新配对）", (await b.restore()) === null);

  await b.save(CFG);
  await b.clear();
  check("clear 清掉全部备份", !idb.data.cfg && Object.keys(fc.store).length === 0 && (await b.restore()) === null);

  var half = Backup.create({ indexedDB: fakeIDB({ failOpen: true }), caches: fakeCaches().caches, Response: fakeCaches().Response });
  check("一个后端不可用，另一个仍可保存", (await half.save(CFG)) === 1);
  check("一个后端不可用，另一个仍可恢复", (await half.restore()) && true);
  var none = Backup.create({ indexedDB: null, caches: null, Response: null });
  check("两个后端都不存在也不抛错", (await none.save(CFG)) === 0 && (await none.restore()) === null && (await none.clear()) === true);

  idb.data.cfg = JSON.stringify({ repo: "bad repo", key: "x" });
  var bad = Backup.create({ indexedDB: idb, caches: null, Response: null });
  check("备份内容不合法（被改坏）→ 当作没有", (await bad.restore()) === null);
  check("不合法的配对不写入备份", (await bad.save({ repo: "../x", key: KEY })) === 0);

  console.log("\n[接入 app.js]");
  var store = {};
  var els = {};
  function noop() {}
  function makeElement() {
    var e = { hidden: false, textContent: "", value: "", disabled: false, className: "", style: {}, dataset: {}, children: [],
      classList: { toggle: noop, add: noop, remove: noop }, addEventListener: noop, appendChild: function (c) { e.children.push(c); return c; },
      replaceChildren: function () { e.children = []; }, setAttribute: noop, querySelectorAll: function () { return []; },
      closest: function () { return null; }, focus: noop, onclick: null };
    return e;
  }
  var reloaded = 0;
  function boot(hash, idbF, fcF) {
    var win = { addEventListener: noop, scrollTo: noop, PaPairBackup: Backup };
    var sb = {
      window: win,
      document: { getElementById: function (id) { return els[id] || (els[id] = makeElement()); }, createElement: makeElement, querySelectorAll: function () { return []; }, addEventListener: noop },
      location: { hash: hash || "", pathname: "/pa/", search: "", origin: "https://example.test", reload: function () { reloaded += 1; } },
      history: { replaceState: noop, pushState: noop, back: noop },
      localStorage: { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } },
      navigator: { storage: { persist: function () { return Promise.resolve(true); } } },
      indexedDB: idbF, caches: fcF.caches, Response: fcF.Response,
      TextEncoder: TextEncoder, TextDecoder: TextDecoder, atob: atob, btoa: btoa, setTimeout: setTimeout,
      fetch: function () { return new Promise(function () {}); }, confirm: function () { return true; }, console: console
    };
    vm.runInNewContext(appSource, sb, { filename: "app.js" });
    return win;
  }
  function b64url(o) { return Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  var link = "#p=" + b64url({ r: "mackhan/pa-sync", t: "", k: KEY, d: "dev-a" });

  var idb2 = fakeIDB(), fc2 = fakeCaches();
  var w = boot(link, idb2, fc2);
  await tick(); await tick();
  check("window.__pa.backupReady 为真", w.__pa.backupReady === true);
  check("配对后 localStorage 有配对", !!store["pa.cfg"]);
  check("配对后 IndexedDB 与 Cache Storage 都有备份", !!idb2.data.cfg && Object.keys(fc2.store).length === 1);

  delete store["pa.cfg"];
  els.banner = makeElement();
  boot("", idb2, fc2);
  await tick(); await tick(); await tick();
  var restored = JSON.parse(store["pa.cfg"] || "null");
  check("localStorage 被清、重新打开后自动恢复配对", restored && restored.repo === "mackhan/pa-sync" && restored.key === KEY && restored.branch === "dev-a");
  check("恢复时提示用户", /配对已恢复/.test(els.banner.textContent));

  delete idb2.data.cfg;
  Object.keys(fc2.store).forEach(function (k) { delete fc2.store[k]; });
  boot("", idb2, fc2);
  await tick(); await tick();
  check("备份被清、localStorage 还在 → 启动时自动补写备份", !!idb2.data.cfg && Object.keys(fc2.store).length === 1);

  els.unpair = makeElement();
  var w3 = boot("", idb2, fc2);
  await tick();
  await els.unpair.onclick();
  await tick(); await tick();
  check("解除配对：localStorage 与备份一起清掉", !store["pa.cfg"] && !idb2.data.cfg && Object.keys(fc2.store).length === 0);
  check("解除配对后会刷新页面", reloaded >= 1);
  boot("", idb2, fc2);
  await tick(); await tick(); await tick();
  check("解除后重新打开不会被「恢复」回来", !store["pa.cfg"]);

  console.log("\n[Service Worker 与页面]");
  check("sw.js 升级外壳缓存时保留配对备份缓存", /k !== "pa-pair"/.test(swSource));
  check("sw.js 外壳缓存包含 pair-backup.js", /pair-backup\.js/.test(swSource));
  check("index.html 在 app.js 之前加载 pair-backup.js", html.indexOf("pair-backup.js") > 0 && html.indexOf("pair-backup.js") < html.indexOf("app.js"));

  console.log("\n[PairBackup] " + (passed + failed) + " 条断言 / " + passed + " 通过 / " + failed + " 失败");
  process.exit(failed ? 1 : 0);
}
main().catch(function (e) { console.error(e); process.exit(1); });
