(function () {
  "use strict";
  var C = window.IdleCore, L = window.PaLive, S = window.PaGameStore;
  var KEY = "pa.game";
  var store = S.load(localStorage, KEY);
  var current = "";
  var lastLive = null;
  var lastNow = 0;
  var $ = function (id) { return document.getElementById(id); };
  var NS = "http://www.w3.org/2000/svg";
  var LABEL = { working: "生成中", waiting: "等你回复", deciding: "等你决策", active: "刚用过", open: "待命", off: "没运行" };
  var PALETTE = ["#c89862", "#dfcf9b", "#8ba9c3", "#9cbea0", "#aaa3be", "#d7a3a3", "#a3c7d7", "#c7d7a3"];

  function colorOf(name) {
    var h = 0, i;
    for (i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) % 997;
    return PALETTE[h % PALETTE.length];
  }

  function svg(w, h, vb, rects) {
    var s = document.createElementNS(NS, "svg");
    s.setAttribute("width", String(w));
    s.setAttribute("height", String(h));
    s.setAttribute("viewBox", vb);
    rects.forEach(function (r) {
      var e = document.createElementNS(NS, "rect");
      e.setAttribute("x", String(r[0]));
      e.setAttribute("y", String(r[1]));
      e.setAttribute("width", String(r[2]));
      e.setAttribute("height", String(r[3]));
      e.setAttribute("fill", r[4]);
      s.appendChild(e);
    });
    return s;
  }
  function hero(c) {
    return svg(64, 80, "0 0 16 20", [[4, 1, 8, 2, "#7c5cff"], [3, 3, 10, 5, c], [5, 5, 2, 2, "#171a21"], [9, 5, 2, 2, "#171a21"],
      [4, 8, 8, 6, "#3d4f7c"], [2, 9, 2, 4, c], [12, 8, 2, 2, c], [13, 2, 1, 8, "#cfd6e4"], [4, 14, 3, 5, "#503a2b"], [9, 14, 3, 5, "#503a2b"]]);
  }
  function monster(size) {
    var k = { S: 56, M: 84, L: 120 }[size] || 84;
    return svg(k, k, "0 0 14 14", [[2, 3, 10, 9, "#6f4e8f"], [1, 5, 1, 5, "#6f4e8f"], [12, 5, 1, 5, "#6f4e8f"], [3, 1, 2, 2, "#6f4e8f"],
      [9, 1, 2, 2, "#6f4e8f"], [4, 5, 2, 2, "#ffd9d9"], [8, 5, 2, 2, "#ffd9d9"], [5, 9, 4, 1, "#2a1a35"]]);
  }
  function fire() {
    return svg(36, 40, "0 0 9 10", [[3, 1, 3, 2, "#ffb547"], [2, 3, 5, 4, "#ff8a3d"], [3, 4, 3, 3, "#ffd36a"], [1, 8, 7, 2, "#503a2b"]]);
  }

  function projects() { return L.normalizeProjects(lastLive); }
  function stale() { return L.isStale(lastLive, lastNow); }
  function pick() {
    var list = projects();
    var found = list.filter(function (p) { return p.name === current; })[0];
    return found || list[0] || null;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function renderRoster(list) {
    var box = $("camp-roster");
    var sel = pick();
    box.replaceChildren();
    list.forEach(function (p) {
      var sc = C.sceneFor(p, { stale: stale() });
      var b = el("button", "rcard");
      b.type = "button";
      b.setAttribute("aria-pressed", String(!!sel && p.name === sel.name));
      b.appendChild(el("span", "dotx " + (stale() ? "stale" : p.state)));
      var mid = el("span");
      mid.appendChild(el("b", "", p.display));
      mid.appendChild(el("small", "", sc.text));
      b.appendChild(mid);
      b.appendChild(el("span", "lv", "Lv." + C.level((store.games[p.name] || C.newGame()).xp).level));
      b.addEventListener("click", function () { current = p.name; draw(); });
      box.appendChild(b);
    });
  }

  function row(dl, k, v) {
    var d = el("div");
    d.appendChild(el("dt", "", k));
    d.appendChild(el("dd", "", v));
    dl.appendChild(d);
  }

  function renderEvidence(p) {
    var dl = $("camp-evidence");
    var t = p.tasks;
    dl.replaceChildren();
    row(dl, "Agent", p.agent || "—");
    row(dl, "状态", LABEL[p.state] || p.state);
    if (C.isTodo(t)) {
      row(dl, "清单进度", t.done + " / " + t.total);
      row(dl, "当前步骤", t.current || "—");
    } else if (t && t.kind === "activity") {
      row(dl, "今日回合", (t.rounds || 0) + " 轮");
    } else {
      row(dl, "进展", "暂无清单 / 活动记录");
    }
    if (t && t.tokens) row(dl, "项目已记录 Token", Math.round(t.tokens / 1000) + "K");
    $("camp-note").textContent = stale() ? "数据已旧：保留数字，暂停演出，不发任何奖励。"
      : (C.isTodo(t) ? "怪物对应这份清单的剩余任务；只有清单真的完成一项才结束一场战斗。" : "没有清单，所以没有任务怪；只展示探索与活动。");
  }

  function renderGame(p) {
    var g = store.games[p.name] || C.newGame();
    var lv = C.level(g.xp);
    var size = store.sizes[p.name] || "M";
    $("camp-lv").textContent = String(lv.level);
    $("camp-xp-fill").style.width = Math.round(lv.into * 100 / lv.need) + "%";
    $("camp-xp-text").textContent = lv.into + " / " + lv.need + " 经验";
    $("camp-x-task").textContent = "每项 +" + C.SIZE_XP[size];
    $("camp-x-size").textContent = size;
    $("camp-x-token").textContent = "+" + (g.tokenAwarded || 0) + " / 100";
    $("camp-x-rest").textContent = String(g.rest || 0);
    $("camp-size").value = size;
  }

  function renderStage(p) {
    var sc = C.sceneFor(p, { stale: stale() });
    var t = p.tasks;
    var show = sc.mode === "work" && C.isTodo(t);
    $("camp-stage").dataset.mode = sc.mode;
    $("camp-hero").replaceChildren(hero(colorOf(p.name)));
    $("camp-monster").replaceChildren(monster(store.sizes[p.name] || "M"));
    $("camp-fire").replaceChildren(fire());
    $("camp-tag").textContent = sc.text;
    $("camp-bubble").hidden = sc.mode !== "gate";
    $("camp-bubble").textContent = p.state === "deciding" ? "等你决策…" : "等你回复…";
    $("camp-hp").hidden = !show;
    if (show) $("camp-hp-fill").style.width = Math.round((t.total - t.done) * 100 / t.total) + "%";
    $("camp-plain-title").textContent = p.display + " · " + sc.text;
    $("camp-plain-body").textContent = C.isTodo(t) ? "清单 " + t.done + "/" + t.total + "，当前「" + (t.current || "—") + "」。"
      : (t && t.kind === "activity" ? "今日 " + (t.rounds || 0) + " 轮。" : "暂无清单或活动记录。");
  }

  function draw() {
    var list = projects();
    $("camp-empty").hidden = list.length > 0;
    $("camp-body").hidden = list.length === 0;
    $("camp-sync").textContent = lastLive ? "数据时间 " + lastLive.ts + (stale() ? "（已旧）" : "") : "";
    if (!list.length) return;
    var p = pick();
    current = p.name;
    renderRoster(list);
    renderEvidence(p);
    renderGame(p);
    renderStage(p);
  }

  function update(live, nowMs) {
    lastLive = live;
    lastNow = nowMs;
    if (live && Array.isArray(live.projects)) {
      S.stepAll(store, projects(), nowMs, L.isStale(live, nowMs));
      S.save(localStorage, KEY, store);
    }
    draw();
  }

  $("camp-size").addEventListener("change", function (e) {
    var p = pick();
    if (!p) return;
    store.sizes[p.name] = e.target.value;
    S.save(localStorage, KEY, store);
    draw();
  });
  $("camp-plain").addEventListener("change", function (e) {
    document.body.dataset.plain = e.target.checked ? "1" : "";
  });

  window.PaGame = { update: update, store: function () { return store; } };
})();
