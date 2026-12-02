var assert = require("assert");
var fs = require("fs");
var path = require("path");
var vm = require("vm");
var L = require("../live.js");

var passed = 0;
function ok(c, m) { assert.ok(c, m); passed += 1; }
function eq(a, b, m) { assert.deepStrictEqual(a, b, m); passed += 1; }

eq(L.parseTs("2026-12-02 10:00"), Date.UTC(2026, 11, 2, 2, 0), "ts 是东八区，需减 8 小时");
eq(L.parseTs("2026-12-02 03:30"), Date.UTC(2026, 11, 1, 19, 30), "跨日");
eq(L.parseTs("bad"), null);
eq(L.parseTs(undefined), null);

eq(L.liveTimeMs({ ts: "2026-12-02 10:00" }), Date.UTC(2026, 11, 2, 2, 0));
eq(L.liveTimeMs(null), null);
eq(L.liveTimeMs({}), null);

var now = Date.UTC(2026, 11, 2, 2, 10);
var base = { ts: "2026-12-02 10:00", projects: [] };
eq(L.ageSec(base, now), 600);
ok(!L.isStale(base, now), "刚好 600 秒不算过期");
ok(L.isStale(base, now + 1000), "601 秒起过期");
ok(L.isStale({ projects: [] }, now), "没有时间一律过期");
eq(L.ageSec(base, now - 3600000), 0, "时钟偏差不出现负数");

var a = { ts: "2026-12-02 10:00", projects: [{ project: "A" }] };
var b = { ts: "2026-12-02 10:05", projects: [{ project: "B" }] };
eq(L.pickLatest([a, b]), b);
eq(L.pickLatest([b, a]), b);
eq(L.pickLatest([null, { ts: "x" }, a]), a, "没有 projects 数组的忽略");
eq(L.pickLatest([]), null);
eq(L.pickLatest(null), null);

var np = L.normalizeProjects({ projects: [
  { project: "P", display_name: "显示名", agent: "CodeBuddy", state: "working", tasks: { kind: "todo", done: 1, total: 2 } },
  { project: "Q", state: "weird", tasks: "x" },
  { display_name: "无标识" }
] });
eq(np.length, 2, "缺 project 字段的丢弃");
eq(np[0].display, "显示名");
eq(np[1].state, "off", "未知状态归 off");
eq(np[1].tasks, null, "tasks 不是对象归 null");
eq(np[1].display, "Q");
eq(L.normalizeProjects(null), []);

eq(L.dayKey(Date.UTC(2026, 11, 1, 16, 30)), "2026-12-02", "东八区跨日");
eq(L.dayKey(Date.UTC(2026, 11, 1, 15, 59)), "2026-12-01");

function dummy() {
  return new Proxy(function () {}, {
    get: function (t, k) { if (k === Symbol.toPrimitive) return function () { return ""; }; if (k === "children") return []; return dummy(); },
    set: function () { return true; },
    apply: function () { return dummy(); }
  });
}
var win = { addEventListener: function () {}, scrollTo: function () {} };
var sandbox = {
  window: win,
  document: { getElementById: dummy, createElement: dummy, querySelectorAll: function () { return []; }, addEventListener: function () {} },
  location: { hash: "", pathname: "/pa/", search: "", reload: function () {} },
  history: { replaceState: function () {}, pushState: function () {}, back: function () {} },
  localStorage: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
  navigator: {}, TextEncoder: TextEncoder, TextDecoder: TextDecoder, atob: atob,
  crypto: require("crypto").webcrypto, fetch: function () { return Promise.resolve(); },
  confirm: function () { return false; }, console: console, Promise: Promise, Date: Date
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), sandbox, { filename: "app.js" });
var fx = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "sync-envelope-v1.json"), "utf8"));

win.__pa.decryptOne(fx.key, JSON.stringify(fx.envelope)).then(function (plain) {
  eq(plain._device, "mac-test");
  var host = JSON.parse(JSON.stringify(plain));
  delete host._device;
  eq(host, fx.plain, "解开的明文与向量一致");
  var tampered = JSON.parse(JSON.stringify(fx.envelope));
  tampered.ct = tampered.ct.slice(0, -4) + "AAAA";
  return win.__pa.decryptOne(fx.key, JSON.stringify(tampered)).then(function () { ok(false, "篡改必须失败"); }, function (e) { ok(/解密失败/.test(e.message)); });
}).then(function () {
  console.log("live-sync: " + passed + " assertions passed");
}).catch(function (e) { console.error(e); process.exit(1); });
