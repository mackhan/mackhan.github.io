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
var updates = [], calls = [], listeners = {}, saved = {}, interval, urlResponder;
var win = { addEventListener: function (k, f) { listeners[k] = f; }, scrollTo: function () {}, PaLive: L,
  PaGame: { update: function (model) { updates.push(model); } } };
var currentTime = Date.UTC(2026, 11, 2, 2, 5);
class Clock extends Date { static now() { return currentTime; } }
var sandbox = {
  window: win,
  document: { hidden: false, getElementById: dummy, createElement: dummy,
    querySelectorAll: function () { return []; }, addEventListener: function (k, f) { listeners[k] = f; } },
  location: { hash: "", pathname: "/pa/", search: "", reload: function () {} },
  history: { replaceState: function () {}, pushState: function () {}, back: function () {} },
  localStorage: { getItem: function (k) { return saved[k] || null; }, setItem: function (k, v) { saved[k] = v; }, removeItem: function () {} },
  navigator: { onLine: true }, TextEncoder: TextEncoder, TextDecoder: TextDecoder, atob: atob,
  crypto: require("crypto").webcrypto,
  fetch: async function (url, opts) { calls.push([url, opts]); return urlResponder(url, opts); },
  setInterval: function (fn, ms) { interval = { fn: fn, ms: ms }; },
  confirm: function () { return false; }, console: console, Promise: Promise, Date: Clock
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), sandbox, { filename: "app.js" });
var fixtureKey = Buffer.from(sandbox.crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

async function seal(live, device) {
  const iv = sandbox.crypto.getRandomValues(new Uint8Array(12));
  const key = await sandbox.crypto.subtle.importKey("raw", Buffer.from(fixtureKey, "base64url"), "AES-GCM", false, ["encrypt"]);
  const ct = await sandbox.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv, additionalData: new TextEncoder().encode("prompt-archive/v1") },
    key, new TextEncoder().encode(JSON.stringify(live)));
  return JSON.stringify({ v: 1, alg: "AES-256-GCM", device: device, iv: Buffer.from(iv).toString("base64url"), ct: Buffer.from(ct).toString("base64url") });
}
function response(status, body, etag) {
  return { status: status, ok: status >= 200 && status < 300, json: async () => body, text: async () => body,
    headers: { get: () => etag } };
}
function latest() { return JSON.parse(JSON.stringify(updates.at(-1) || null)); }
async function tick() { await interval.fn(); await new Promise(setImmediate); }
async function transport() {
  ok(latest() && latest().status === "unpaired", "未配对在营地给出原因，不请求任何数据");
  eq(calls.length, 0);
  saved["pa.cfg"] = JSON.stringify({ repo: "fixture/repo", token: "fixture-not-a-real-token", key: fixtureKey });
  var first = await seal({ ts: "2026-12-02 10:02", projects: [{ project: "A", state: "working" }, { project: "B", state: "waiting" }] }, "设备甲");
  var second = await seal({ ts: "2026-12-02 10:01", projects: [{ project: "C", state: "deciding" }] }, "设备乙");
  var old = await seal({ ts: "2026-12-02 09:50", projects: [{ project: "旧项目", state: "waiting" }] }, "设备旧");
  var mode = 0;
  urlResponder = function (url) {
    if (url.includes("/branches?")) return response(200, ["dev-a", "dev-b", "dev-old", "dev-missing", "dev-invalid", "dev-unreachable"].map(name => ({ name })));
    if (url.includes("dev-b")) return response(200, second, "b");
    if (url.includes("dev-old")) return response(200, old, "old");
    if (url.includes("dev-missing")) return response(404);
    if (url.includes("dev-invalid")) return response(200, "{格式无效", "invalid");
    if (url.includes("dev-unreachable")) throw new TypeError("Load failed");
    if (mode === 2) throw new TypeError("Load failed");
    return mode === 1 ? response(304) : response(200, first, "a");
  };
  eq(interval.ms, 30000, "前台 30 秒刷新独立实时文件");
  sandbox.document.hidden = true;
  await tick();
  eq(calls.length, 0, "后台不请求");
  sandbox.document.hidden = false;
  await tick();
  eq(latest().projects.map(p => p.name), ["C", "B", "A"], "等待优先，多个设备同屏，旧项目不冒充实时");
  eq(latest().devices.map(d => d.status).sort(), ["fresh", "fresh", "invalid", "missing", "stale", "unreachable"], "每台设备独立显示原因");
  ok(calls.some(c => c[0].includes("/contents/live.json?ref=dev-a")), "独立 live.json");
  ok(calls.every(c => !c[0].includes("bundle.json")), "轮询不下载归档");
  mode = 1;
  await tick();
  ok(calls.some(c => c[1].headers["If-None-Match"] === "a"), "发送真实 ETag");
  eq(latest().projects.map(p => p.name), ["C", "B", "A"], "304 保留本次已确认的真实数据");
  mode = 2;
  await tick();
  eq(latest().projects.map(p => p.name), ["C"], "拉取失败的设备立即退出实时提示，即使旧样本仍在有效期内");
  eq(latest().devices.find(d => d.branch === "dev-a").ts, "2026-12-02 10:02", "仍标出最后有效状态时间");
  sandbox.navigator.onLine = false;
  listeners.offline();
  eq(latest().status, "offline");
  eq(latest().projects, [], "系统离线立即清除全场实时反馈");
  ok(!Object.keys(saved).some(k => k !== "pa.cfg"), "实时数据不写入持久缓存");
}

async function testSyntheticEnvelope() {
  var sample = { ts: "2026-12-02 10:00", projects: [{ project: "fixture-project", state: "working" }] };
  var raw = await seal(sample, "fixture-device");
  var plain = await win.__pa.decryptOne(fixtureKey, raw);
  eq(plain._device, "fixture-device");
  var host = JSON.parse(JSON.stringify(plain));
  delete host._device;
  eq(host, sample, "解开的明文与临时合成数据一致");
  var tampered = JSON.parse(raw);
  tampered.ct = (tampered.ct[0] === "A" ? "B" : "A") + tampered.ct.slice(1);
  await assert.rejects(win.__pa.decryptOne(fixtureKey, JSON.stringify(tampered)), /解密失败/);
  passed += 1;
}

testSyntheticEnvelope().then(transport).then(function () {
  console.log("live-sync: " + passed + " assertions passed");
}).catch(function (e) { console.error(e); process.exit(1); });
