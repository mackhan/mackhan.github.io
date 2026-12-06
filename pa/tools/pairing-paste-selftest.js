// 配对入口自测：能手动粘贴配对链接，主屏幕图标（没有 #p= 的 start_url）也能配上。
// 背景：网页应用（添加到主屏幕）与 Safari 的 localStorage 互相独立。在 Safari 里扫码配好、
// 再添加到主屏幕，从图标打开就是空存储，只能显示「还没有配对」。所以配对页必须有粘贴入口。
var fs = require("fs");
var vm = require("vm");
var path = require("path");
var ROOT = path.join(__dirname, "..");
var appSource = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
var html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

var passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log("  [PASS] " + name); } else { failed += 1; console.log("  [FAIL] " + name); }
}
function noop() {}
function makeElement() {
  var e = { hidden: false, textContent: "", value: "", disabled: false, className: "", style: {}, dataset: {}, children: [],
    classList: { toggle: noop, add: noop, remove: noop }, addEventListener: noop, appendChild: function (c) { e.children.push(c); return c; },
    replaceChildren: function () { e.children = []; }, setAttribute: noop, querySelectorAll: function () { return []; },
    closest: function () { return null; }, focus: noop, onclick: null };
  return e;
}
var els = {};
var store = {};
var persistCalls = 0;
var windowStub = { addEventListener: noop, scrollTo: noop };
var sandbox = {
  window: windowStub,
  document: { getElementById: function (id) { return els[id] || (els[id] = makeElement()); }, createElement: makeElement, querySelectorAll: function () { return []; }, addEventListener: noop },
  location: { hash: "", pathname: "/pa/", search: "", origin: "https://example.test", reload: noop },
  history: { replaceState: noop, pushState: noop, back: noop },
  localStorage: { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); }, removeItem: function (k) { delete store[k]; } },
  navigator: { storage: { persist: function () { persistCalls += 1; return Promise.resolve(true); } } },
  TextEncoder: TextEncoder, TextDecoder: TextDecoder, atob: atob, btoa: btoa,
  fetch: function () { return new Promise(function () {}); }, confirm: function () { return false; }, console: console
};
vm.runInNewContext(appSource, sandbox, { filename: "app.js" });
var pa = windowStub.__pa;

function b64url(obj) { return Buffer.from(JSON.stringify(obj)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
var key = Buffer.alloc(32, 7).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
var payload = b64url({ r: "mackhan/pa-sync", t: "", k: key, d: "dev-macbookpro16m3", l: "http://x.local:47821" });
var link = "https://mackhan.github.io/pa/#p=" + payload;

console.log("[配对入口]");
check("window.__pa.pairFromText 已暴露", typeof pa.pairFromText === "function");
check("页面有粘贴配对链接的输入框与按钮", /id="pair-text"/.test(html) && /id="pair-go"/.test(html));
check("启动时申请持久存储（降低被系统清理的概率）", persistCalls >= 1);

if (typeof pa.pairFromText === "function") {
  check("整条链接 → 配对成功", pa.pairFromText(link) === true);
  var cfg = JSON.parse(store["pa.cfg"] || "null");
  check("存下仓库、密钥、分支", cfg && cfg.repo === "mackhan/pa-sync" && cfg.key === key && cfg.branch === "dev-macbookpro16m3");
  delete store["pa.cfg"];
  check("只粘贴「p=…」片段也行", pa.pairFromText("p=" + payload) === true);
  delete store["pa.cfg"];
  check("前后带空白和换行（从备忘录 / 剪贴板复制）也行", pa.pairFromText("  \n" + link + "\n ") === true);
  delete store["pa.cfg"];
  check("链接夹在一段话里也行", pa.pairFromText("配对链接：" + link + " 请尽快使用") === true);
  delete store["pa.cfg"];
  check("坏链接 → 失败且不写存储", pa.pairFromText("https://x/#p=@@@") === false && !("pa.cfg" in store));
  check("空文本 → 失败", pa.pairFromText("") === false && pa.pairFromText(undefined) === false);
  var badKey = b64url({ r: "a/b", k: "AAAA" });
  check("密钥长度不对 → 失败", pa.pairFromText("#p=" + badKey) === false);
}
check("配对成功提示不再无条件建议添加到主屏幕", !/建议现在「添加到主屏幕」/.test(appSource));
check("提示里说明主屏幕图标要单独配对一次", /主屏幕/.test(appSource) && /再配对一次|单独配对/.test(appSource));

console.log("\n[PairingPaste] " + (passed + failed) + " 条断言 / " + passed + " 通过 / " + failed + " 失败");
process.exit(failed ? 1 : 0);
