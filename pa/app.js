// PromptLedger 手机端：从 GitHub 私有仓库拉取电脑上传的加密数据包，在本机用 WebCrypto 解密后显示。
//
// - 配对：扫电脑上的二维码 → 打开 …/pa/#p=<base64url({r: 仓库, t: 只读令牌, k: 密钥})>
//   「#」后面的内容浏览器不会发给任何服务器；读到后存进本机 localStorage，并立刻从地址栏抹掉。
// - 每台电脑使用 dev-<设备名> 分支；bundle.json 是归档，live.json 是实时状态，两者都为 AES-256-GCM 密文。
// - 归档按打开和手动刷新拉取；实时状态只在页面前台每 30 秒轮询，支持 ETag。
(function () {
  "use strict";
  var VERSION = "0.5.5";
  var AAD = new TextEncoder().encode("prompt-archive/v1");   // 协议标识沿用旧名，与电脑端 sync.rs 一致
  var CFG_KEY = "pa.cfg", CACHE_KEY = "pa.cache";
  var $ = function (id) { return document.getElementById(id); };

  // ---------- 工具 ----------
  function fmt(n) {
    n = Number(n) || 0;
    if (n >= 1e8) return (n / 1e8).toFixed(2) + "亿";
    if (n >= 1e4) return (n / 1e4).toFixed(1) + "万";
    return String(n);
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;   // 一律 textContent：提示词原文不当 HTML 解析
    return e;
  }
  function fill(id, items, render, emptyText) {
    var ul = $(id);
    ul.replaceChildren();
    if (!items || !items.length) { ul.appendChild(el("li", "empty", emptyText)); return; }
    items.forEach(function (x) { ul.appendChild(render(x)); });
  }
  function b64ToBytes(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function banner(msg, isErr) {
    var b = $("banner");
    b.textContent = msg || "";
    b.hidden = !msg;
    b.classList.toggle("err", !!isErr);
  }
  function load(key, dflt) {
    try { return JSON.parse(localStorage.getItem(key)) || dflt; } catch (e) { return dflt; }
  }
  function save(key, v) { localStorage.setItem(key, JSON.stringify(v)); }

  // 配对信息的冗余备份（IndexedDB + Cache Storage）：localStorage 被系统清掉时用来恢复。
  var backup = null;
  try {
    if (typeof window !== "undefined" && window.PaPairBackup) {
      backup = window.PaPairBackup.create({
        indexedDB: typeof indexedDB !== "undefined" ? indexedDB : null,
        caches: typeof caches !== "undefined" ? caches : null,
        Response: typeof Response !== "undefined" ? Response : null
      });
    }
  } catch (_) { backup = null; }
  function backupPairing(cfg) { if (backup && cfg) backup.save(cfg).catch(function () {}); }

  // ---------- 配对 ----------
  // 从一段文本里取配对信息并保存。文本可以是整条链接、只有「p=…」的片段，或夹在一段话里。
  // 返回 true / false，不负责提示（调用方按场景决定怎么说）。
  function pairFromText(text) {
    var m = /(?:[#&?]|^|\s)p=([A-Za-z0-9_-]+)/.exec(String(text == null ? "" : text));
    if (!m) return false;
    try {
      var p = JSON.parse(new TextDecoder().decode(b64ToBytes(m[1])));
      if (!/^[\w.-]+\/[\w.-]+$/.test(p.r) || /(^|\/)\.+(\/|$)/.test(p.r) || b64ToBytes(p.k).length !== 32) return false;
      // 令牌可以为空：仓库公开时直接读密文，不需要凭证。分支优先用二维码里带的。
      var cfg = { repo: p.r, token: p.t || "", key: p.k, branch: p.d || "" };
      save(CFG_KEY, cfg);
      backupPairing(cfg);
      localStorage.removeItem(CACHE_KEY);
      return true;
    } catch (e) {
      return false;
    }
  }

  function readPairing() {
    if (!/[#&]p=/.test(location.hash)) return;
    if (pairFromText(location.hash)) {
      // 网页应用（添加到主屏幕）与 Safari 的存储互相独立：这里配好的，主屏幕图标打开是空的。
      banner("配对成功。若要用主屏幕图标打开，添加后需在图标里再配对一次（粘贴同一条配对链接）。");
    } else {
      banner("配对链接无效，请在电脑上重新生成二维码", true);
    }
    history.replaceState(null, "", location.pathname + location.search);   // 抹掉地址栏里的密钥
  }

  // 配对页的手动入口：粘贴电脑上复制出来的配对链接。主屏幕图标没有 #p= 可读，只能走这里。
  function pasteInto(box) {
    if (!navigator.clipboard || !navigator.clipboard.readText) return Promise.resolve();
    return navigator.clipboard.readText().then(function (t) { if (t) box.value = t; }).catch(function () {});
  }
  function bindPairForm() {
    var box = $("pair-text"), go = $("pair-go"), paste = $("pair-paste");
    if (!box || !go) return;
    function submit() {
      if (pairFromText(box.value)) {
        box.value = "";
        banner("配对成功");
        refresh();
      } else {
        banner("配对链接无效：请在电脑上点「手机配对」重新复制整条链接", true);
      }
    }
    go.onclick = submit;
    if (paste) paste.onclick = function () { pasteInto(box); };
  }

  // ---------- 拉取与解密 ----------
  function gh(cfg, path, etag, accept, signal) {
    var headers = { "Accept": accept || "application/vnd.github.raw+json", "X-GitHub-Api-Version": "2022-11-28" };
    if (cfg.token) headers["Authorization"] = "Bearer " + cfg.token;
    if (etag) headers["If-None-Match"] = etag;
    return fetch("https://api.github.com/repos/" + cfg.repo + path, { headers: headers, cache: "no-store", signal: signal });
  }
  // 公开仓库走 raw：不带令牌、不占 API 配额（未登录只有 60 次/小时，多刷几次就没了）
  function raw(cfg, br, etag, file) {
    var headers = { "Accept": "application/vnd.github.raw+json" };
    if (etag) headers["If-None-Match"] = etag;
    // 带一个时间戳参数：raw 的 CDN 会缓存旧文件，不带的话刚同步完手机还看到上一版
    return fetch("https://raw.githubusercontent.com/" + cfg.repo + "/" + br + "/" + (file || "bundle.json") + "?_=" + Date.now(),
                 { headers: headers, cache: "no-store" });
  }
  function apiError(r) {
    if (r.status === 401) return "令牌无效或已过期：请在电脑上换一个只读令牌，重新配对";
    if (r.status === 403 || r.status === 404) return "令牌没有读取同步仓库的权限，或仓库不存在（" + r.status + "）";
    return "GitHub 返回 " + r.status;
  }

  function pairingId(cfg) { return cfg ? JSON.stringify([cfg.repo, cfg.token, cfg.key, cfg.branch]) : ""; }
  function currentPairing(cfg) { return pairingId(cfg) === pairingId(load(CFG_KEY, null)); }

  function archiveRequest(cfg, branch, file, etag) {
    var ref = encodeURIComponent(branch);
    return cfg.token ? gh(cfg, "/contents/" + file + "?ref=" + ref, etag) : raw(cfg, ref, etag, file);
  }
  function resourceName(file) { return typeof file === "string" && /^pa-v1-[a-f0-9]{24}\.json$/.test(file); }
  async function fetchResource(ref, kind) {
    var cfg = load(CFG_KEY, null);
    if (!cfg || pairingId(cfg) !== ref.pairing || !resourceName(ref.file)) throw new Error("同步资料已更换，请刷新后重试");
    var r = await archiveRequest(cfg, ref.branch, ref.file);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(apiError(r));
    var data = await decryptOne(cfg.key, await r.text());
    if (data.kind !== kind || data.resource !== ref.file || !currentPairing(cfg)) throw new Error("同步资料不匹配，请刷新后重试");
    return data;
  }
  async function fetchArchive(cfg, branch, old) {
    var signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined;
    var summary = null, legacy = null, bundle = null;
    if (cfg.token) {
      var r = await gh(cfg, "/git/trees/" + encodeURIComponent(branch), null, "application/vnd.github+json", signal);
      if (!r.ok) throw new Error(apiError(r));
      var tree = await r.json();
      if (tree.truncated || !Array.isArray(tree.tree)) throw new Error("同步目录不完整");
      var oid = function (file) {
        var entry = tree.tree.find(function (e) { return e.path === file && e.type === "blob"; });
        return entry && /^[0-9a-f]{40}$/.test(entry.sha) ? entry.sha : null;
      };
      summary = oid("summary.json"); legacy = oid("bundle.json");
      if (old && old.summary === summary && old.legacy === legacy) return old;
      var read = async function (sha) {
        var data = await gh(cfg, "/git/blobs/" + sha, null, null, signal);
        if (!data.ok) throw new Error(apiError(data));
        return decryptOne(cfg.key, await data.text());
      };
      bundle = summary ? await read(summary) : null;
      if (!bundle || bundle.kind !== "pa-summary-v1" || (bundle.legacy_sha || null) !== legacy) {
        if (!legacy) throw new Error("仓库里还没有可读取的归档，请在电脑上点「立即同步」");
        bundle = await read(legacy);
      }
    } else {
      // 公开仓库没有令牌：api.github.com 匿名调用会 403，只能直接读 raw 文件。
      // 没有目录树就没有 blob 校验和，用文件正文做"是否变化"的依据。
      var rawText = async function (file) {
        var res = await raw(cfg, encodeURIComponent(branch), null, file);
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(apiError(res));
        return res.text();
      };
      var sText = await rawText("summary.json");
      var lText = sText ? null : await rawText("bundle.json");
      if (!sText && !lText) throw new Error("仓库里还没有可读取的归档，请在电脑上点「立即同步」");
      summary = sText || null; legacy = lText || null;
      if (old && old.summary === summary && old.legacy === legacy) return old;
      bundle = await decryptOne(cfg.key, sText || lText);
    }
    if (!bundle.snapshot) throw new Error("归档格式不支持，请更新客户端");
    function link(file) { return { file: file, branch: branch, pairing: pairingId(cfg) }; }
    if (bundle.kind === "pa-summary-v1") {
      ["reports", "manuals"].forEach(function (key) {
        bundle[key] = (bundle[key] || []).filter(function (item) { return item && resourceName(item.resource); })
          .map(function (item) { return Object.assign({}, item, { source: link(item.resource) }); });
      });
      var searchFiles = Array.isArray(bundle.search) ? bundle.search : [bundle.search];
      bundle.searchSources = searchFiles.filter(resourceName).map(link);
    }
    return { summary: summary, legacy: legacy, bundle: bundle };
  }

  async function fetchAll(cfg, previous, onProgress) {
    var branches = cfg.branch ? [{ name: cfg.branch }] : await gh(cfg, "/branches?per_page=100").then(function (r) {
      if (!r.ok) throw new Error(apiError(r));
      return r.json();
    });
    var names = branches.map(function (b) { return b.name; }).filter(function (n) { return /^dev-[\w.-]+$/.test(n); });
    if (!names.length) throw new Error("仓库里还没有数据：在电脑托盘 App 的设置里点「立即同步」");
    var entries = {}, failed = [], pending = names.length;
    names.forEach(function (name) { if (previous[name]) entries[name] = previous[name]; });
    await Promise.all(names.map(async function (name) {
      try { entries[name] = await fetchArchive(cfg, name, previous[name]); }
      catch (e) { failed.push(e); }
      pending--;
      if (pending && Object.keys(entries).length) onProgress(Object.assign({}, entries), pending);
    }));
    if (failed.length === names.length) throw failed[0];
    return { entries: entries, failedCount: failed.length };
  }

  function decryptOne(keyB64, body) {
    var env = JSON.parse(body);
    if (env.v !== 1 || env.alg !== "AES-256-GCM") throw new Error("数据格式版本不支持，请更新手机页面");
    return crypto.subtle.importKey("raw", b64ToBytes(keyB64), "AES-GCM", false, ["decrypt"]).then(function (key) {
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(env.iv), additionalData: AAD, tagLength: 128 },
                                   key, b64ToBytes(env.ct));
    }).then(function (plain) {
      var b = JSON.parse(new TextDecoder().decode(plain));
      b._device = env.device;
      return b;
    }, function () { throw new Error("解密失败：密钥不匹配，请重新配对"); });
  }

  // ---------- 多台电脑合并 ----------
  var NUM = ["turns", "requests", "total_tokens", "fresh_input", "output_tokens"];
  function addNums(a, b) { NUM.forEach(function (k) { a[k] = (a[k] || 0) + (b[k] || 0); }); return a; }
  // 合并规则只有三条，别混着用：
  //   ① 可相加 —— 按天的用量、每个项目的轮次 / Token。两台机做的是不同的会话，加起来才是对的
  //   ② 只能取最新 —— 额度（账号级，两台机读到同一份）、代码行数（同一份仓库两台机各有一份副本，
  //      数出来是同一个数，相加就翻倍，所以取 max）
  //   ③ 按仓库归并 —— 同一个项目在 Mac 上是 /Users/.../X、在 Windows 上是 C:\...\X，
  //      靠快照里带的 repo（git remote 规范化）把两边认成同一个项目；没有 repo 就退回用项目名
  var PADD = ["week_turns", "week_tokens", "d30_turns", "d30_tokens"];

  function mergeDay(a, b) {                        // 把 b 那天的账并进 a
    NUM.forEach(function (k) { a[k] = (a[k] || 0) + (b[k] || 0); });
    var mergeMap = function (dst, src) {
      Object.keys(src || {}).forEach(function (k) {
        var t = dst[k] || (dst[k] = { turns: 0, total_tokens: 0 });
        t.turns += (src[k] || {}).turns || 0;
        t.total_tokens += (src[k] || {}).total_tokens || 0;
      });
    };
    mergeMap(a.clients, b.clients);
    mergeMap(a.projects, b.projects);
  }

  function merge(bundles) {
    bundles.sort(function (a, b) { return a.built_at < b.built_at ? 1 : -1; });   // 最新的在前
    var base = JSON.parse(JSON.stringify(bundles[0]));
    var s = base.snapshot;

    // ---- 按天 / 按月明细：这是唯一「没有保质期」的事实，窗口全部由手机自己按今天的日期算 ----
    // days = 上月 1 号起（整月边界），months = 更早的整月。两者不重叠，相加即得任意窗口。
    var byDay = {};
    (s.days || []).forEach(function (d) { byDay[d.day] = JSON.parse(JSON.stringify(d)); });
    var byMonth = {};
    (s.months || []).forEach(function (m) { byMonth[m.month] = JSON.parse(JSON.stringify(m)); });

    // ---- 项目：父项合计 + 子项按机器分开 ----
    var proj = {};
    var order = [];
    function parentOf(p) {
      var key = p.repo || ("name:" + p.name);
      var t = proj[key];
      if (!t) {
        t = proj[key] = { name: p.name, repo: p.repo || "", week_turns: 0, week_tokens: 0,
                          d30_turns: 0, d30_tokens: 0, last_active: p.last_active || "",
                          recent: p.recent, loc: p.loc, devices: [] };
        order.push(key);
      }
      return t;
    }
    function addProject(p, dev) {
      var t = parentOf(p);
      PADD.forEach(function (k) { t[k] += p[k] || 0; });
      if ((p.last_active || "") > t.last_active) { t.last_active = p.last_active; t.recent = p.recent; }
      // 代码行数：同一份仓库各台机数出来是同一个数 → 取最大的那份，绝不相加
      if (p.loc && (!t.loc || (p.loc.code || 0) > (t.loc.code || 0))) t.loc = p.loc;
      t.devices.push({ device: dev, name: p.name, week_turns: p.week_turns || 0, week_tokens: p.week_tokens || 0,
                       d30_turns: p.d30_turns || 0, d30_tokens: p.d30_tokens || 0,
                       last_active: p.last_active || "", loc: p.loc, recent: p.recent });
    }
    (s.projects || []).forEach(function (p) { addProject(p, bundles[0]._device); });
    var allTime = s.all_time;

    bundles.slice(1).forEach(function (b) {
      var o = b.snapshot;
      ["all_time"].forEach(function (k) { if (o[k]) addNums(s[k] || (s[k] = {}), o[k]); });
      if (o.d30) {
        s.d30 = s.d30 || { total_tokens: 0, start: o.d30.start, unassigned_tokens: 0 };
        s.d30.total_tokens += o.d30.total_tokens || 0;
        s.d30.unassigned_tokens += o.d30.unassigned_tokens || 0;
      }
      // 额度是账号级的：多台电脑读到的是同一份，取最新的那次
      if (o.quota && (!s.quota || (o.quota.fetchedAt || 0) > (s.quota.fetchedAt || 0))) s.quota = o.quota;
      // 代码行数同理：同一份仓库各台机数出来是同一个数，取最新的那台（bundles[0]）即可，绝不相加
      if (o.loc && !s.loc) s.loc = o.loc;
      (o.days || []).forEach(function (d) {
        if (!byDay[d.day]) byDay[d.day] = JSON.parse(JSON.stringify(d));
        else mergeDay(byDay[d.day], d);
      });
      (o.months || []).forEach(function (m) {
        if (!byMonth[m.month]) byMonth[m.month] = JSON.parse(JSON.stringify(m));
        else mergeDay(byMonth[m.month], m);
      });
      (o.last7 || []).forEach(function (d) {
        var t = s.last7.filter(function (x) { return x.day === d.day; })[0];
        if (t) { t.turns += d.turns; t.total_tokens += d.total_tokens; }
      });
      (o.projects || []).forEach(function (p) {
        var t = parentOf(p);
        PADD.forEach(function (k) { t[k] += p[k] || 0; });
        if ((p.last_active || "") > t.last_active) { t.last_active = p.last_active; t.recent = p.recent; }
        if (p.loc && (!t.loc || (p.loc.code || 0) > (t.loc.code || 0))) t.loc = p.loc;
        t.devices.push({ device: b._device, name: p.name, week_turns: p.week_turns || 0, week_tokens: p.week_tokens || 0,
                         d30_turns: p.d30_turns || 0, d30_tokens: p.d30_tokens || 0,
                         last_active: p.last_active || "", loc: p.loc, recent: p.recent });
      });
      s.repeats = (s.repeats || []).concat(o.repeats || []);
      base.prompts = (base.prompts || []).concat(b.prompts || []);
      base.searchSources = (base.searchSources || []).concat(b.searchSources || []);
      var have = new Set((base.manuals || []).map(function (m) { return JSON.stringify([m.project, m.name]); }));
      base.manuals = (base.manuals || []).concat((b.manuals || []).filter(function (m) {
        var key = JSON.stringify([m.project, m.name]);
        if (have.has(key)) return false;
        have.add(key);
        return true;
      }));
    });

    s.days = Object.keys(byDay).sort().map(function (k) { return byDay[k]; });
    s.months = Object.keys(byMonth).sort().map(function (k) { return byMonth[k]; });
    s.projects = order.map(function (k) { return proj[k]; });
    s.projects.sort(function (a, b) { return b.week_turns - a.week_turns || b.d30_turns - a.d30_turns; });
    s.all_time = allTime || s.all_time;
    base._devices = bundles.map(function (x) { return x._device; });
    return base;
  }

  // 从按天明细算出某个窗口的合计（窗口由手机自己按 today_date 划，不信任电脑端算好的聚合值——
  // 那是有保质期的：一台机三天没开，它那包里的「今日」是三天前的，直接相加就把今天算虚高了）
  function sumDays(days, since, until) {
    var o = { turns: 0, requests: 0, total_tokens: 0, fresh_input: 0, output_tokens: 0,
              clients: {}, projects: {} };
    (days || []).forEach(function (d) {
      if (since && d.day < since) return;
      if (until && d.day > until) return;
      NUM.forEach(function (k) { o[k] += d[k] || 0; });
      ["clients", "projects"].forEach(function (g) {
        Object.keys(d[g] || {}).forEach(function (k) {
          var t = o[g][k] || (o[g][k] = { turns: 0, total_tokens: 0 });
          t.turns += (d[g][k] || {}).turns || 0;
          t.total_tokens += (d[g][k] || {}).total_tokens || 0;
        });
      });
    });
    return o;
  }

  // ISO 日期 → 那个周的周一。
  // 必须全程用 UTC 算：如果按本地时区解析、再用 toISOString() 输出，东八区会把周一定到前一天（周日）。
  // 固定取当天 12:00Z，这样地球上任何时区都不会因为换算跨到另一天。
  function mondayOf(iso) {
    var d = new Date(iso + "T12:00:00Z");
    var w = (d.getUTCDay() + 6) % 7;             // 周一=0
    d.setUTCDate(d.getUTCDate() - w);
    return d.toISOString().slice(0, 10);
  }
  function todayISO() {                          // 本机「今天」，不能用 UTC（东八区早上 8 点前会算成昨天）
    var d = new Date(), p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  // 把一整月并进窗口合计（months 里的月份都是 days 覆盖不到的更早整月，不会重复算）
  function addMonth(o, m) {
    NUM.forEach(function (k) { o[k] += m[k] || 0; });
    ["clients", "projects"].forEach(function (g) {
      Object.keys(m[g] || {}).forEach(function (k) {
        var t = o[g][k] || (o[g][k] = { turns: 0, total_tokens: 0 });
        t.turns += (m[g][k] || {}).turns || 0;
        t.total_tokens += (m[g][k] || {}).total_tokens || 0;
      });
    });
  }

  function sumRange(days, months, since, until) {
    var o = sumDays(days, since, until);
    (months || []).forEach(function (m) {
      if (m.month + "-31" < since.slice(0, 7) + "-01") return;   // 整月都在窗口之前
      if (m.month + "-01" > until) return;                       // 整月都在窗口之后
      addMonth(o, m);
    });
    return o;
  }

  // 四个窗口：今日 / 本周 / 本月 / 本年。
  // 全部由手机按 days（按天）+ months（整月）自己划；只有旧包（没有 days）才退回电脑端算好的聚合值。
  function windows(s) {
    var t = s.today_date || todayISO();
    var since = { today: t, week: mondayOf(t), month: t.slice(0, 8) + "01", year: t.slice(0, 4) + "-01-01" };
    var d = s.days, m = s.months;
    if (!d || !d.length) {
      return { from: "agg", since: since, today: s.today || {}, week: s.week || {},
               month: s.month || {}, year: s.year || {} };
    }
    return { from: "detail", since: since,
             today: sumRange(d, m, since.today, t), week: sumRange(d, m, since.week, t),
             month: sumRange(d, m, since.month, t), year: sumRange(d, m, since.year, t) };
  }

  // 按天明细里存的是客户端 id（codebuddy），显示要换成名字
  var CLIENT_NAME = { workbuddy: "WorkBuddy", codebuddy: "CodeBuddy", cursor: "Cursor", claude: "Claude Code",
                      codex: "Codex", gemini: "Gemini CLI", trae: "Trae", opencode: "OpenCode",
                      kiro: "Kiro", cline: "Cline" };
  function cname(id) {
    if (!id) return "未归类";
    return CLIENT_NAME[id] || id.charAt(0).toUpperCase() + id.slice(1);
  }

  // ---------- 简易 Markdown（先整体转义，再只加我们自己的标签，所以不会注入 HTML） ----------
  function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  function markdown(src) {
    var lines = (src || "").replace(/\r/g, "").split("\n"), out = [], i = 0;
    while (i < lines.length) {
      var l = lines[i];
      if (/^```/.test(l)) {
        var code = [];
        for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
        out.push("<pre><code>" + esc(code.join("\n")) + "</code></pre>"); i++; continue;
      }
      var h = /^(#{1,4})\s+(.*)$/.exec(l);
      if (h) { var n = Math.min(h[1].length, 3); out.push("<h" + n + ">" + inline(h[2]) + "</h" + n + ">"); i++; continue; }
      if (/^\s*\|.*\|\s*$/.test(l)) {
        var rows = [];
        for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(lines[i]);
        var html = "<div class=\"tbl\"><table>";
        rows.forEach(function (r, idx) {
          if (/^\s*\|[\s:|-]+\|\s*$/.test(r)) return;
          var cells = r.trim().replace(/^\||\|$/g, "").split("|");
          var tag = idx === 0 ? "th" : "td";
          html += "<tr>" + cells.map(function (c) { return "<" + tag + ">" + inline(c.trim()) + "</" + tag + ">"; }).join("") + "</tr>";
        });
        out.push(html + "</table></div>"); continue;
      }
      if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
        var ordered = /^\s*\d+\./.test(l), items = [];
        for (; i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]); i++) items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ""));
        var t = ordered ? "ol" : "ul";
        out.push("<" + t + ">" + items.map(function (x) { return "<li>" + inline(x) + "</li>"; }).join("") + "</" + t + ">"); continue;
      }
      if (/^>\s?/.test(l)) {
        var q = [];
        for (; i < lines.length && /^>\s?/.test(lines[i]); i++) q.push(inline(lines[i].replace(/^>\s?/, "")));
        out.push("<blockquote>" + q.join("<br>") + "</blockquote>"); continue;
      }
      if (/^\s*(---|\*\*\*)\s*$/.test(l)) { out.push("<hr>"); i++; continue; }
      if (!l.trim()) { i++; continue; }
      var para = [];
      for (; i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*\||\s*([-*]|\d+\.)\s|>)/.test(lines[i]); i++) para.push(inline(lines[i]));
      out.push("<p>" + para.join("<br>") + "</p>");
    }
    return out.join("\n");
  }

  // ---------- 渲染 ----------
  function kpis(prefix, s) {
    $(prefix + "-turns").textContent = s.turns;
    $(prefix + "-tokens").textContent = fmt(s.total_tokens);
    $(prefix + "-fresh").textContent = fmt(s.fresh_input);
    $(prefix + "-out").textContent = fmt(s.output_tokens);
  }
  function pct(n, total) {
    if (!total) return "";
    var v = n * 100 / total;
    return (v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)) + "%";
  }
  function clientRow(c) {
    var li = el("li");
    li.appendChild(el("span", "grow", c.name));
    li.appendChild(el("span", "tag", c.turns + " 轮 · " + (c.token_tracked ? fmt(c.total_tokens) + " Token" : "本地无 Token 记录")));
    if (c.token_tracked && c.total_tokens) li.appendChild(el("span", "pct", (c.share || 0) + "%"));
    return li;
  }
  // 按天明细里只有客户端 id 和项目名，这里补上显示名并排序
  function fillClients(id, map, total, empty) {
    var rows = Object.keys(map || {}).map(function (k) { return { k: k, v: map[k] }; })
      .sort(function (a, b) { return b.v.total_tokens - a.v.total_tokens || b.v.turns - a.v.turns; })
      .filter(function (x) { return x.v.turns || x.v.total_tokens; });
    fill(id, rows, function (x) {
      var li = el("li");
      li.appendChild(el("span", "grow", cname(x.k)));
      li.appendChild(el("span", "tag", x.v.turns + " 轮 · " + fmt(x.v.total_tokens) + " Token"));
      if (total) li.appendChild(el("span", "pct", pct(x.v.total_tokens, total)));
      return li;
    }, empty);
  }
  function fillProjects(id, map, total, empty) {
    var rows = Object.keys(map || {}).map(function (k) { return { k: k, v: map[k] }; })
      .sort(function (a, b) { return b.v.total_tokens - a.v.total_tokens || b.v.turns - a.v.turns; })
      .filter(function (x) { return x.v.turns; })
      .slice(0, 12);
    fill(id, rows, function (x) { return projStatRow(x.k, x.v, total); }, empty);
  }
  // 代码行数：各台电脑数的是同一份仓库 → 电脑端已经取过最新的一份，这里只显示
  function renderLoc(s) {
    var l = s.loc || {};
    $("k-loc").textContent = l.code ? fmt(l.code) : "–";
    [["today", "k-loc-today"], ["week", "k-loc-week"], ["month", "k-loc-month"], ["year", "k-loc-year"]]
      .forEach(function (kv) { $(kv[1]).textContent = "+" + fmt((l[kv[0]] || {}).add || 0); });
  }
  // 本月额度：电脑端读到后随数据包一起发过来，这里只显示（金额和百分比都在电脑端算好）
  function money(n) {
    var parts = (Number(n) || 0).toFixed(2).split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return parts.join(".");
  }
  function pct1(n) {
    var v = Number(n) || 0;
    return (v % 1 === 0 ? String(v) : v.toFixed(1)) + "%";
  }
  function ago(ts) {
    var s = Math.max(0, Math.floor(Date.now() / 1000 - (Number(ts) || 0)));
    if (s < 60) return "刚刚";
    if (s < 3600) return Math.floor(s / 60) + " 分钟前";
    if (s < 86400) return Math.floor(s / 3600) + " 小时前";
    return Math.floor(s / 86400) + " 天前";
  }
  function renderQuota(s) {
    var box = $("quota");
    box.replaceChildren();
    var q = s.quota || {};
    if (!q.ok) return;                         // 电脑上没读到就不占地方
    var used = Number(q.usagePercent) || 0, left = Number(q.remainingPercent) || 0;
    var low = left <= 15;
    box.appendChild(el("div", "qh", "本月额度 · 来自额度面板"));
    var top = el("div", "qbig");
    top.appendChild(el("b", "qnum" + (low ? " low" : ""), pct1(used)));
    top.appendChild(el("small", "", low ? "已用 · 快用完了" : "已用"));
    box.appendChild(top);
    var bar = el("div", "qbar"), seg = el("span", low ? "low" : "");
    seg.style.width = Math.min(100, used) + "%";
    bar.appendChild(seg);
    box.appendChild(bar);
    box.appendChild(el("div", "qmeta", "¥" + money(q.usedCny) + " / ¥" + money(q.quotaCny)
      + " · 剩余 ¥" + money(q.remainingCny) + "（" + pct1(left) + "）"));
    box.appendChild(el("div", "qmeta", [q.user, q.dailyUsedCny ? "今日 ¥" + money(q.dailyUsedCny) : "",
      (q.stale ? "上次取到 " : "") + ago(q.fetchedAt)].filter(Boolean).join(" · ")));
    if (q.resetAt) {
      var gap = Number(q.shortDays) > 0;
      box.appendChild(el("div", "qplan" + (gap ? " warn" : ""),
        "重置 " + shortTime(q.resetAt) + "（" + day1(q.resetInDays) + " 天后）"
        + (q.exhaustAt ? " · 日均 ¥" + money(q.avgDailyCny) + "，预计 " + shortTime(q.exhaustAt) + " 耗尽"
            + (gap ? "，空窗 " + day1(q.shortDays) + " 天" : "") : "")));
    }
  }
  function shortTime(x) {
    var m = /(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(x || "");
    return m ? m[2] + "-" + m[3] + " " + m[4] + ":" + m[5] : (x || "");
  }
  function day1(n) { return (Number(n) || 0).toFixed(1); }
  // 30 天各项目 Token 占比条（前 5 个 + 其他 + 未归类）
  var SHARE_COLORS = ["#ff9f43", "#5b8def", "#34c759", "#af52de", "#ff6b81"];
  function renderShare(s) {
    var box = $("share");
    box.replaceChildren();
    var d = s.d30 || {}, total = d.total_tokens || 0;
    if (!total) return;
    var ps = (s.projects || []).filter(function (p) { return p.d30_tokens; })
      .sort(function (a, b) { return b.d30_tokens - a.d30_tokens; });
    var segs = ps.slice(0, 5).map(function (p, i) { return { name: p.name, n: p.d30_tokens, color: SHARE_COLORS[i] }; });
    var rest = ps.slice(5).reduce(function (a, p) { return a + p.d30_tokens; }, 0);
    if (rest) segs.push({ name: "其他", n: rest, color: "var(--dim)" });
    if (d.unassigned_tokens) segs.push({ name: "未归类", n: d.unassigned_tokens, color: "var(--line)" });
    box.appendChild(el("div", "share-h", "最近 30 天 Token · 共 " + fmt(total)));
    var bar = el("div", "share-bar");
    segs.forEach(function (x) {
      var seg = el("span");
      seg.style.width = (x.n * 100 / total) + "%";
      seg.style.background = x.color;
      bar.appendChild(seg);
    });
    box.appendChild(bar);
    var lg = el("div", "share-legend");
    segs.forEach(function (x) {
      var it = el("span"), dot = el("i");
      dot.style.background = x.color;
      it.appendChild(dot);
      it.appendChild(document.createTextNode(x.name + " " + pct(x.n, total)));
      lg.appendChild(it);
    });
    box.appendChild(lg);
  }
  // 项目页的卡片：父项 = 各台电脑合并后的合计；点开「N 台电脑」看每台机各自的数字
  function devName(d) { return (d || "").replace(/^dev-/, "") || "这台电脑"; }
  function projectCard(p) {
    var li = el("li"), head = el("div", "head");
    head.appendChild(el("span", "name", p.name));
    head.appendChild(el("span", "nums",
      "本周 " + p.week_turns + " 轮 · 30 天 " + p.d30_turns + " 轮 · " + fmt(p.d30_tokens)));
    li.appendChild(head);
    if (p.recent && p.recent.length) {
      var r = el("div", "recent");
      p.recent.forEach(function (t) { r.appendChild(el("div", "", t)); });
      li.appendChild(r);
    }
    var l = p.loc;
    if (l && l.code) {
      var langs = (l.langs || []).slice(0, 2).map(function (x) { return x.name; }).join("、");
      li.appendChild(el("div", "tag", "代码 " + fmt(l.code) + " 行 · " + l.files + " 个文件" + (langs ? " · " + langs : "")));
    }
    if (p.last_active) li.appendChild(el("div", "tag", "最近活动 " + p.last_active));

    var devs = (p.devices || []).slice().sort(function (a, b) { return b.d30_turns - a.d30_turns; });
    if (devs.length > 1) {
      var btn = el("button", "more", devs.length + " 台电脑 ›");
      var sub = el("ul", "subs");
      sub.hidden = true;
      btn.onclick = function () {
        sub.hidden = !sub.hidden;
        btn.classList.toggle("on", !sub.hidden);
        btn.textContent = devs.length + " 台电脑 " + (sub.hidden ? "›" : "⌄");
      };
      devs.forEach(function (d) {
        var row = el("li"), top = el("div", "dline");
        top.appendChild(el("span", "dname", devName(d.device)));
        top.appendChild(el("span", "dnums", "本周 " + d.week_turns + " 轮 · 30 天 " + d.d30_turns
          + " 轮 · " + fmt(d.d30_tokens)));
        row.appendChild(top);
        row.appendChild(el("div", "dnums", "最近活动 " + (d.last_active || "–")
          + (d.loc && d.loc.code ? " · 代码 " + fmt(d.loc.code) + " 行" : "")));
        sub.appendChild(row);
      });
      li.appendChild(btn);
      li.appendChild(sub);
    } else if (devs.length === 1) {
      li.appendChild(el("div", "tag", devName(devs[0].device)));
    }
    return li;
  }
  // 今日 / 本周 / 本月 / 本年页里的「按项目」：来自按天明细，只有轮次和 Token
  function projStatRow(name, v, total) {
    var li = el("li");
    li.appendChild(el("span", "grow", name));
    li.appendChild(el("span", "tag", v.turns + " 轮 · " + fmt(v.total_tokens) + " Token"));
    if (total) li.appendChild(el("span", "pct", pct(v.total_tokens, total)));
    return li;
  }
  function openDoc(title, md) {
    $("reader-title").textContent = title;
    $("reader-body").innerHTML = markdown(md);
    $("main").hidden = true; $("tabs").hidden = true; $("reader").hidden = false;
    window.scrollTo(0, 0);
    history.pushState({ reader: 1 }, "");
  }
  async function latestArchive(ref) {
    var cfg = load(CFG_KEY, null);
    if (!cfg || pairingId(cfg) !== ref.pairing) throw new Error("同步资料已更换，请刷新后重试");
    var entry = await fetchArchive(cfg, ref.branch, null);
    if (!currentPairing(cfg)) throw new Error("同步资料已更换，请刷新后重试");
    return entry.bundle;
  }

  var readerRequest = 0;
  function closeDoc() { readerRequest++; $("reader").hidden = true; $("main").hidden = false; $("tabs").hidden = false; }
  async function openArchiveDoc(title, item) {
    var request = ++readerRequest;
    if (!item.source) { openDoc(title, item.markdown); return; }
    openDoc(title, "正在加载文档…");
    try {
      var data = await fetchResource(item.source, "pa-doc-v1");
      if (!data && request === readerRequest) {
        var latest = await latestArchive(item.source);
        var selected = item.week != null
          ? (latest.reports || []).find(function (r) { return r.week === item.week; })
          : (latest.manuals || []).find(function (m) { return m.project === item.project && m.name === item.name; });
        if (selected && request === readerRequest) data = selected.source ? await fetchResource(selected.source, "pa-doc-v1") : selected;
      }
      if (!data) throw new Error("文档已移除或仍在更新，请刷新总览后重试");
      if (typeof data.markdown !== "string") throw new Error("文档格式不支持");
      if (request === readerRequest) $("reader-body").innerHTML = markdown(data.markdown);
    } catch (e) {
      if (request === readerRequest) $("reader-body").textContent = "无法加载文档：" + e.message;
    }
  }

  async function loadSearchGroup(refs) {
    function pull(files) { return Promise.all(files.map(function (ref) { return fetchResource(ref, "pa-search-v1"); })); }
    var chunks = await pull(refs);
    if (chunks.some(function (chunk) { return !chunk; })) {
      var latest = await latestArchive(refs[0]);
      if (!latest.searchSources || !latest.searchSources.length) return latest.prompts || [];
      chunks = await pull(latest.searchSources);
    }
    if (chunks.some(function (chunk) { return !chunk || !Array.isArray(chunk.prompts); })) throw new Error("搜索索引仍在更新或格式不支持");
    return chunks.flatMap(function (chunk) { return chunk.prompts; });
  }
  var searchIndex = [], searchSources = [], searchBatch = null;
  async function search() {
    var query = ($("s-q").value || "").trim();
    if (query.length < 2 || !searchSources.length) { renderSearch(); return; }
    if (searchBatch) return searchBatch;
    var byBranch = new Map();
    searchSources.forEach(function (ref) {
      if (!byBranch.has(ref.branch)) byBranch.set(ref.branch, []);
      byBranch.get(ref.branch).push(ref);
    });
    var groups = Array.from(byBranch.values());
    var batch = Promise.allSettled(groups.map(loadSearchGroup)).then(function (results) {
      if (searchBatch !== batch) return;
      searchSources = [];
      results.forEach(function (result, i) {
        if (result.status === "fulfilled") searchIndex = searchIndex.concat(result.value);
        else searchSources = searchSources.concat(groups[i]);
      });
      renderSearch();
      if (searchSources.length && ($("s-q").value || "").trim().length >= 2) {
        $("s-results").appendChild(el("li", "empty", "部分搜索索引暂不可用，修改关键词可重试"));
      }
    }).finally(function () { if (searchBatch === batch) searchBatch = null; });
    searchBatch = batch;
    $("s-results").replaceChildren(el("li", "empty", "正在加载搜索索引…"));
    return batch;
  }
  function renderSearch() {
    var q = ($("s-q").value || "").trim().toLowerCase();
    var box = $("s-results");
    box.replaceChildren();
    if (q.length < 2) {
      box.appendChild(el("li", "empty", "输入两个字以上搜索历史提示词"));
      return;
    }
    if (!searchIndex.length) {
      box.appendChild(el("li", "empty", "这台电脑还没同步可搜索的提示词"));
      return;
    }
    var hit = searchIndex.filter(function (x) {
      return (x.t + " " + x.p).toLowerCase().indexOf(q) >= 0;
    }).slice(0, 80);
    if (!hit.length) { box.appendChild(el("li", "empty", "没有匹配的提示词")); return; }
    hit.forEach(function (x) {
      var li = el("li");
      li.appendChild(el("span", "grow", x.t));
      li.appendChild(el("span", "tag", (x.d || "").slice(5) + " · " + (x.p || "未归类")));
      box.appendChild(li);
    });
    if (hit.length === 80) box.appendChild(el("li", "empty", "只显示前 80 条，再输入几个字缩小范围"));
  }

  var LIVE_LABEL = { working: "生成中", waiting: "等你回复", deciding: "等你决策" };
  var LIVE_ATTENTION = { deciding: 1, waiting: 1 };
  function liveAlerts(projects) {
    var items = (projects || []).filter(function (x) { return LIVE_ATTENTION[x.state]; })
      .map(function (x) { return { project: x.project, label: LIVE_LABEL[x.state] || x.state }; });
    return { visible: items.length > 0, count: items.length, items: items };
  }
  function renderLive(projects) {
    var box = $("live");
    var alerts = liveAlerts(projects);
    if (!alerts.visible) { box.hidden = true; return; }
    box.hidden = false;
    $("live-head").textContent = alerts.count + " 个会话在等你";
    fill("live-list", alerts.items, function (it) {
      return el("li", "", it.project + " · " + it.label);
    }, "");
  }


  var liveEntries = [], liveRefresh = null, branchCache = null, liveStatus = "loading";

  function applyLive(status) {
    var pl = window.PaLive;
    if (!pl) return;
    var model = pl.campModel(liveEntries, status, Date.now());
    renderLive(model.projects.map(function (p) { return { project: p.display, state: p.state }; }));
    if (window.PaGame) window.PaGame.update(model);
  }

  function liveBranches(cfg) {
    var pinned = /^dev-[\w.-]+$/.test(cfg.branch) ? [cfg.branch] : [];
    var known = pinned.concat(liveEntries.map(function (e) { return e.branch; }), Object.keys(load(CACHE_KEY, {})));
    function unique(names) { return Array.from(new Set(names.filter(function (n) { return /^dev-[\w.-]+$/.test(n); }))); }
    if (!cfg.token && pinned.length) return Promise.resolve(pinned);
    if (!cfg.token && branchCache && Date.now() < branchCache.until) return Promise.resolve(unique(known.concat(branchCache.names)));
    return gh(cfg, "/branches?per_page=100").then(function (r) {
      if (!r.ok) throw new Error(apiError(r));
      return r.json();
    }).then(function (branches) {
      var names = unique(pinned.concat(branches.map(function (b) { return b.name; })));
      branchCache = { names: names, until: Date.now() + 300000 };
      return names;
    }).catch(function (err) {
      if (!cfg.token) branchCache = { names: [], until: Date.now() + 300000 };
      return known.length ? unique(known) : Promise.reject(err);
    });
  }

  function fetchLiveEntry(cfg, name) {
    var old = liveEntries.find(function (entry) { return entry.branch === name; }) || {};
    function entry(status, live, etag) { return { branch: name, status: status, live: live, etag: etag }; }
    var get = cfg.token
      ? gh(cfg, "/contents/live.json?ref=" + encodeURIComponent(name), old.etag)
      : raw(cfg, encodeURIComponent(name), old.etag, "live.json");
    return get.then(function (r) {
      if (r.status === 304 && old.live) return entry("fresh", old.live, old.etag);
      if (r.status === 404) return entry("missing", old.live);
      if (!r.ok) return entry("unreachable", old.live, old.etag);
      return r.text().then(function (body) {
        return Promise.resolve().then(function () { return decryptOne(cfg.key, body); }).then(function (live) {
          if (!Array.isArray(live.projects) || window.PaLive.liveTimeMs(live) === null) return entry("invalid", old.live);
          return entry("fresh", live, r.headers.get("ETag"));
        }).catch(function () { return entry("invalid", old.live); });
      });
    }).catch(function () { return entry("unreachable", old.live, old.etag); });
  }

  function refreshLive() {
    var cfg = load(CFG_KEY, null);
    if (!cfg) { applyLive("unpaired"); return Promise.resolve(); }
    if (navigator.onLine === false) { applyLive("offline"); return Promise.resolve(); }
    var pl = window.PaLive;
    if (pl && liveEntries.some(function (e) { return e.status === "fresh" && pl.isStale(e.live, Date.now()); })) applyLive(liveStatus);
    if (liveRefresh) return liveRefresh;
    liveRefresh = liveBranches(cfg).then(function (names) {
      return Promise.all(names.map(function (name) { return fetchLiveEntry(cfg, name); }));
    }).then(function (entries) {
      liveEntries = entries;
      liveStatus = entries.length ? "ready" : "no-devices";
    }).catch(function () {
      liveStatus = "unreachable";
    }).then(function () {
      liveRefresh = null;
      applyLive(navigator.onLine === false ? "offline" : liveStatus);
    });
    return liveRefresh;
  }

  function render(b) {
    searchIndex = (b.prompts || []).slice();
    searchSources = b.searchSources || [];
    searchBatch = null;
    var s = b.snapshot;
    var W = windows(s), t = W.since.today;
    kpis("t", W.today); kpis("w", W.week); kpis("m", W.month); kpis("y", W.year);
    $("w-range").textContent = W.since.week + " ~ " + t + "（周一至今）";
    $("m-range").textContent = W.since.month + " ~ " + t + "（本月 1 号至今）";
    $("y-range").textContent = W.since.year + " ~ " + t + "（今年 1 月 1 号至今）";

    var max = Math.max.apply(null, s.last7.map(function (d) { return d.total_tokens; }).concat([1]));
    var bars = $("bars");
    bars.replaceChildren();
    s.last7.forEach(function (d, i) {
      var bar = el("div", "bar" + (i === s.last7.length - 1 ? " today" : ""));
      var col = el("span");
      col.style.height = Math.round(d.total_tokens * 100 / max) + "%";
      bar.appendChild(col);
      bar.appendChild(el("small", "", d.day.slice(5).replace("-", "/")));
      bars.appendChild(bar);
    });

    renderQuota(s);
    renderShare(s);
    renderLoc(s);
    if (W.from === "agg") {          // 旧包：没有按天明细，只能用电脑端算好的那份
      fill("t-clients", ((s.clients || {}).today || []).filter(function (c) { return c.turns || c.total_tokens; }), clientRow, "今天还没有记录");
    } else {
      fillClients("t-clients", W.today.clients, W.today.total_tokens, "今天还没有记录");
    }
    ["week", "month", "year"].forEach(function (k) {
      var p = k.charAt(0);                       // week→w / month→m / year→y
      fillClients(p + "-clients", W[k].clients, W[k].total_tokens,
                  ({ week: "本周", month: "本月", year: "今年" })[k] + "还没有记录");
      fillProjects(p + "-projects", W[k].projects, W[k].total_tokens,
                   ({ week: "本周", month: "本月", year: "今年" })[k] + "还没有项目活动");
    });
    fill("repeats", s.repeats, function (r) {
      var li = el("li");
      li.appendChild(el("span", "count", "×" + r.count));
      li.appendChild(el("span", "grow", r.sample));
      li.appendChild(el("span", "tag", r.projects.join("、")));
      return li;
    }, "本周没有重复提问");
    fill("projects", s.projects, projectCard, "最近 30 天没有项目活动");
    fill("reports", b.reports, function (r) {
      var li = el("li");
      li.appendChild(el("a", "grow", r.week + " 周报"));
      li.onclick = function () { return openArchiveDoc(r.week + " 周报", r); };
      return li;
    }, "还没有周报（每周一 09:00 在电脑上自动生成）");
    fill("manuals", b.manuals, function (m) {
      var li = el("li");
      li.appendChild(el("a", "grow", m.project + " · " + m.name));
      li.onclick = function () { return openArchiveDoc(m.project + " · " + m.name, m); };
      return li;
    }, "还没有项目手册");

    var t = new Date(b.built_at);
    var devs = b._devices ? b._devices.length + " 台电脑" : (b._device || "");
    $("updated").textContent = "归档时间 " + t.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) +
      (devs ? " · " + devs : "");
  }

  // ---------- 主流程 ----------
  function showPaired(paired) {
    $("pair").hidden = paired;
    $("tabs").hidden = !paired; $("main").hidden = !paired;
    $("refresh").hidden = !paired; $("unpair").hidden = !paired;
  }

  var archiveEntries = {}, archivePairing = "", archiveRefresh = null, legacyCacheCleared = false;
  function refresh() {
    var cfg = load(CFG_KEY, null), id = pairingId(cfg);
    if (id !== archivePairing) {
      archivePairing = id;
      archiveEntries = {}; archiveRefresh = null;
      searchIndex = []; searchSources = []; searchBatch = null;
      closeDoc();
    }
    if ($("reader").hidden !== false || !cfg) showPaired(!!cfg);
    var live = refreshLive();
    if (!cfg) return live;
    if (archiveRefresh) return archiveRefresh;
    $("refresh").disabled = true;
    function showEntries(fresh) {
      var names = Object.keys(fresh);
      if (names.length !== Object.keys(archiveEntries).length || names.some(function (name) { return fresh[name] !== archiveEntries[name]; })) {
        render(merge(names.map(function (name) { return fresh[name].bundle; })));
        archiveEntries = fresh;
      }
    }
    var batch = fetchAll(cfg, archiveEntries, function (fresh, remaining) {
      if (!currentPairing(cfg)) return;
      showEntries(fresh);
      banner("已显示可用数据，另有 " + remaining + " 台设备正在加载");
    }).then(function (result) {
      if (!currentPairing(cfg)) return;
      showEntries(result.entries);
      if (($("s-q").value || "").trim().length >= 2) search();
      if (!legacyCacheCleared) {
        try { localStorage.removeItem(CACHE_KEY); legacyCacheCleared = true; } catch (_) {}
      }
      var snapshots = Object.values(result.entries).map(function (entry) { return entry.bundle.snapshot; });
      var aggregate = snapshots.filter(function (s) { return !Array.isArray(s.days) || !s.days.length; }).length;
      var excluded = aggregate === snapshots.length ? Math.max(0, aggregate - 1) : aggregate;
      var notices = [];
      if (result.failedCount) notices.push(result.failedCount + " 台设备暂不可同步，已显示可用数据");
      if (excluded) notices.push(excluded + " 台设备缺少分日明细，未计入今日至本年的汇总");
      if (notices.length) banner(notices.join("；"));
      else if (!/配对成功|配对已恢复/.test($("banner").textContent)) banner("");
    }).catch(function (e) {
      if (!currentPairing(cfg)) return;
      var offline = navigator.onLine === false || /fetch|network|Load failed/i.test(String(e.message));
      var cached = Object.keys(archiveEntries).length > 0;
      banner(offline ? (cached ? "网络不可用：显示本次打开后上次取得的归档" : "网络不可用：请联网后刷新归档") : e.message, !offline);
    }).finally(function () {
      if (archiveRefresh === batch) { archiveRefresh = null; $("refresh").disabled = false; }
    });
    archiveRefresh = batch;
    return batch;
  }

  $("s-q").addEventListener("input", search);
  $("tabs").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) return;
    document.querySelectorAll(".tabs button").forEach(function (x) { x.classList.toggle("on", x === b); });
    document.querySelectorAll(".tab").forEach(function (x) { x.hidden = x.id !== "tab-" + b.dataset.tab; });
  });
  $("refresh").onclick = refresh;
  $("reader-back").onclick = function () { history.back(); };
  window.addEventListener("popstate", closeDoc);
  $("unpair").onclick = function () {
    if (!confirm("解除配对会删除这台手机上保存的密钥和缓存数据，确定吗？")) return;
    localStorage.removeItem(CFG_KEY); localStorage.removeItem(CACHE_KEY);
    // 备份也要清掉，否则重开后又被恢复；最多等 1.5 秒，清不掉也不能卡住界面
    var done = function () { location.reload(); };
    if (!backup) return done();
    Promise.race([backup.clear(), new Promise(function (r) { setTimeout(r, 1500); })]).then(done, done);
  };
  document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });
  window.addEventListener("offline", function () { if (load(CFG_KEY, null)) applyLive("offline"); });
  window.addEventListener("online", function () { if (!document.hidden) refreshLive(); });
  $("version").textContent = "v" + VERSION;

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {});
  if (typeof setInterval === "function") setInterval(function () { if (!document.hidden) return refreshLive(); }, 30000);
  bindPairForm();
  // 申请持久存储：配对信息丢了用户只能重新配对，不让系统在空间紧张时顺手清掉。
  if (navigator.storage && navigator.storage.persist) { try { navigator.storage.persist().catch(function () {}); } catch (_) {} }
  readPairing();
  refresh();
  // 备份与恢复：localStorage 有配对 → 补写备份（备份被清了也能自愈）；没有 → 尝试从备份恢复。
  (function () {
    var cur = load(CFG_KEY, null);
    if (cur) return backupPairing(cur);
    if (!backup) return;
    backup.restore().then(function (cfg) {
      if (!cfg || load(CFG_KEY, null)) return;
      save(CFG_KEY, cfg);
      banner("配对已恢复（从本机备份读回）");
      refresh();
    }).catch(function () {});
  })();

  window.__pa = { markdown: markdown, merge: merge, decryptOne: decryptOne,   // 给自动化测试用
                  windows: windows, sumRange: sumRange, render: render, projectCard: projectCard };
  window.__pa.pairFromText = pairFromText;
  window.__pa.backupReady = !!backup;
  window.__pa.liveAlerts = liveAlerts;
  window.__pa.renderLive = renderLive;
  window.__pa.applyLive = applyLive;
})();
