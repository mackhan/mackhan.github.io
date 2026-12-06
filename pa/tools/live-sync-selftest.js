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
var ids = {}, archiveWrites = 0, archiveQuotaExceeded = false;
function node() {
  return { textContent: "", style: {}, children: [], classList: { toggle: function () {} },
    replaceChildren: function () { this.children = []; }, appendChild: function (child) { this.children.push(child); },
    addEventListener: function (name, handler) { this[name] = handler; } };
}
function element(id) {
  if (!ids[id]) ids[id] = node();
  return ids[id];
}
var win = { addEventListener: function (k, f) { listeners[k] = f; }, scrollTo: function () {}, PaLive: L,
  PaGame: { update: function (model) { updates.push(model); } } };
var currentTime = Date.UTC(2026, 11, 2, 2, 5);
class Clock extends Date { static now() { return currentTime; } }
var sandbox = {
  window: win,
  document: { hidden: false, getElementById: element, createElement: node,
    querySelectorAll: function () { return []; }, addEventListener: function (k, f) { listeners[k] = f; } },
  location: { hash: "", pathname: "/pa/", search: "", reload: function () {} },
  history: { replaceState: function () {}, pushState: function () {}, back: function () {} },
  localStorage: {
    getItem: function (k) { return saved[k] || null; },
    setItem: function (k, v) {
      if (k === "pa.cache") {
        archiveWrites += 1;
        if (archiveQuotaExceeded) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      saved[k] = v;
    },
    removeItem: function (k) { delete saved[k]; }
  },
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

async function testArchiveWhenStorageIsFull() {
  var pairing = JSON.stringify({ repo: "fixture/repo", token: "fixture-not-a-real-token", key: fixtureKey, branch: "dev-a" });
  saved["pa.cfg"] = pairing;
  saved["pa.cache"] = "{}";
  sandbox.navigator.onLine = true;
  function resource(letter) { return "pa-v1-" + letter.repeat(24) + ".json"; }
  var day = "2026-12-02", doc = resource("a"), search = resource("b");
  var newDoc = resource("c"), newSearch1 = resource("d"), newSearch2 = resource("e");
  function archive(tokens, file, index) {
    var data = { built_at: day + "T02:00:00Z", snapshot: { today_date: day,
      days: [{ day: day, total_tokens: tokens }], last7: [] }, reports: [], manuals: [] };
    if (file) Object.assign(data, { kind: "pa-summary-v1", search: index,
      manuals: [{ project: "示例", name: "项目手册", resource: file }] });
    return seal(data, "fixture-device");
  }
  var first = await archive(1234, doc, [search]), second = await archive(1234, newDoc, [newSearch1, newSearch2]);
  var legacy = await archive(2345);
  var docBody = await seal({ kind: "pa-doc-v1", resource: newDoc, markdown: "# 示例文档正文" }, "fixture-device");
  var searchBody = await seal({ kind: "pa-search-v1", resource: newSearch1, prompts: [] }, "fixture-device");
  var secondSearchBody = await seal({ kind: "pa-search-v1", resource: newSearch2,
    prompts: [{ t: "合成提示词可检索", d: day, p: "示例" }] }, "fixture-device");
  var mode = 200, latest = false, overwritten = false;
  var firstSha = "1".repeat(40), secondSha = "2".repeat(40), legacySha = "3".repeat(40);
  urlResponder = function (url) {
    if (url.includes("/live.json")) return response(404);
    if (url.includes(doc) || url.includes(search)) return response(404);
    if (url.includes(newDoc)) return response(200, docBody);
    if (url.includes(newSearch1)) return response(200, searchBody);
    if (url.includes(newSearch2)) return response(200, secondSearchBody);
    if (url.includes("/git/trees/dev-a")) {
      if (mode === 403) return response(403);
      var tree = [];
      if (mode !== 404) tree.push({ path: "summary.json", type: "blob", sha: latest ? secondSha : firstSha });
      if (overwritten || mode === 404) tree.push({ path: "bundle.json", type: "blob", sha: legacySha });
      return response(200, { tree: tree });
    }
    if (url.includes("/git/blobs/" + firstSha)) return response(200, first);
    if (url.includes("/git/blobs/" + secondSha)) return response(200, second);
    if (url.includes("/git/blobs/" + legacySha)) return response(200, legacy);
    if (url.includes("/summary.json")) return response(200, latest ? second : first);
    if (url.includes("/bundle.json")) return response(200, legacy);
    throw Error("意外请求 " + url);
  };
  archiveQuotaExceeded = true;
  var start = calls.length;
  await ids.refresh.onclick();
  eq(element("t-tokens").textContent, "1234", "浏览器配额耗尽时首屏仍显示摘要");
  eq(calls.slice(start).filter(c => !c[0].includes("live.json") && !c[0].includes("/branches?")).map(c => c[0].split("/").at(-1)), ["dev-a", firstSha], "首屏只读设备树和摘要，不下载整包、正文或搜索索引");
  eq(archiveWrites, 0, "不会写入完整归档");
  eq(saved["pa.cache"], undefined, "确认在线可用后移除旧归档缓存");
  eq(saved["pa.cfg"], pairing, "配对不变");
  start = calls.length;
  await ids.refresh.onclick();
  ok(!calls.slice(start).some(c => c[0].includes("/git/blobs/")), "摘要 SHA 不变时同页不重下密文");
  eq(ids.banner.hidden, true, "无变化不显示同步错误");
  latest = true;
  await ids.manuals.children[0].onclick();
  ok(ids["reader-body"].innerHTML.includes("示例文档正文"), "旧正文失效后自动定位当前正文");
  element("s-q").value = "合成提示";
  await ids["s-q"].input();
  eq(ids["s-results"].children[0].children[0].textContent, "合成提示词可检索", "旧索引失效后重取新分片");
  start = calls.length;
  mode = 403;
  await ids.refresh.onclick();
  eq(ids["t-tokens"].textContent, "1234", "在线失败不擦掉已显示内容");
  ok(!calls.slice(start).some(c => c[0].includes(legacySha)), "权限错误不回退旧格式");
  mode = 200;
  overwritten = true;
  await ids.refresh.onclick();
  eq(ids["t-tokens"].textContent, "2345", "旧桌面覆盖后即使旧摘要仍在也显示新归档");
  overwritten = false;
  await ids.refresh.onclick();
  eq(ids["t-tokens"].textContent, "1234", "新桌面重新发布后恢复摘要模式");
  mode = 404;
  await ids.refresh.onclick();
  eq(ids["t-tokens"].textContent, "2345", "旧桌面只提供整包时仍能显示");
  eq(archiveWrites, 0);
}

async function testSlowLegacyDeviceDoesNotBlockOverview() {
  var day = "2026-12-02", summarySha = "4".repeat(40), legacySha = "5".repeat(40);
  var summary = await seal({ kind: "pa-summary-v1", built_at: day + "T02:00:00Z", snapshot: {
    today_date: day, days: [{ day: day, total_tokens: 1234 }], last7: [] }, manuals: [], reports: [] }, "新版设备");
  var legacy = await seal({ built_at: day + "T01:00:00Z", snapshot: { today_date: day,
    today: { total_tokens: 100 }, last7: [], clients: { today: [] } }, manuals: [], reports: [] }, "旧版设备");
  saved["pa.cfg"] = JSON.stringify({ repo: "fixture/repo", token: "fixture-not-a-real-token", key: fixtureKey });
  var finish;
  urlResponder = function (url) {
    if (url.includes("/live.json")) return response(404);
    if (url.includes("/branches?")) return response(200, [{ name: "dev-new" }, { name: "dev-old" }]);
    if (url.includes("/git/trees/dev-new")) return response(200, { tree: [{ path: "summary.json", type: "blob", sha: summarySha }] });
    if (url.includes("/git/trees/dev-old")) return response(200, { tree: [{ path: "bundle.json", type: "blob", sha: legacySha }] });
    if (url.includes(summarySha)) return response(200, summary);
    if (url.includes(legacySha)) return new Promise(function (resolve) { finish = function () { resolve(response(200, legacy)); }; });
    throw Error("意外请求 " + url);
  };
  var refreshing = ids.refresh.onclick();
  for (var i = 0; i < 100 && ids["t-tokens"].textContent !== "1234"; i++) await new Promise(function (r) { setTimeout(r, 2); });
  eq(ids["t-tokens"].textContent, "1234", "慢旧包未返回时先显示已解开的摘要");
  ok(ids.banner.textContent.includes("加载"), "部分结果注明其他设备仍在加载");
  finish();
  await refreshing;
  eq(ids["t-tokens"].textContent, "1234", "不把无明细的旧统计误加入明细汇总");
  ok(ids.banner.textContent.includes("未计入"), "口径不完整需明确标识");
}

async function testPublicRepoWithoutToken() {
  var day = "2026-12-02";
  var summary = await seal({ kind: "pa-summary-v1", built_at: day + "T02:00:00Z", snapshot: {
    today_date: day, days: [{ day: day, total_tokens: 4321 }], last7: [] }, manuals: [], reports: [] }, "新版设备");
  var legacy = await seal({ built_at: day + "T01:00:00Z", snapshot: { today_date: day,
    days: [{ day: day, total_tokens: 777 }], last7: [] }, manuals: [], reports: [] }, "旧版设备");
  saved["pa.cfg"] = JSON.stringify({ repo: "fixture/repo", token: "", key: fixtureKey, branch: "dev-a" });
  var hasSummary = true;
  urlResponder = function (url) {
    if (url.includes("api.github.com")) return response(403);
    if (url.includes("/live.json")) return response(404);
    if (url.includes("/summary.json")) return hasSummary ? response(200, summary) : response(404);
    if (url.includes("/bundle.json")) return response(200, legacy);
    throw Error("意外请求 " + url);
  };
  var start = calls.length;
  await ids.refresh.onclick();
  eq(ids["t-tokens"].textContent, "4321", "公开仓库没有令牌时走 raw 读到摘要");
  ok(!calls.slice(start).some(c => c[0].includes("api.github.com")), "没有令牌不碰 api.github.com");
  hasSummary = false;
  await ids.refresh.onclick();
  eq(ids["t-tokens"].textContent, "777", "没有摘要时 raw 回退读整包");
}

testSyntheticEnvelope().then(transport).then(testArchiveWhenStorageIsFull).then(testSlowLegacyDeviceDoesNotBlockOverview).then(testPublicRepoWithoutToken).then(function () {
  console.log("live-sync: " + passed + " assertions passed");
}).catch(function (e) { console.error(e); process.exit(1); });
