(function () {
  "use strict";
  var C = window.IdleCore;
  var $ = function (id) { return document.getElementById(id); };
  var NS = "http://www.w3.org/2000/svg";
  var LABEL = { working: "生成中", waiting: "等你回复", deciding: "等你决策", active: "刚用过", open: "待命", off: "没运行" };
  var DEVICE = { fresh: "已收到实时状态", stale: "实时状态已过期", missing: "缺少实时文件", invalid: "实时文件无效或无法解密", unreachable: "未能读取实时文件", offline: "离线，未核验状态" };
  var EMPTY = { unpaired: "还没有配对，请先用这台设备扫描电脑上的配对二维码。", offline: "这台设备已离线，不显示实时状态。",
    loading: "正在读取配对设备的实时状态…", "no-devices": "同步仓库还没有设备快照；请在电脑上开启手机同步。",
    unreachable: "无法读取同步设备，请检查网络或配对权限。" };
  var ARMOR = [["#2e6d53", "#97b473"], ["#9e473f", "#dd9066"], ["#43627d", "#93aeb1"], ["#75597f", "#bda2a6"], ["#8e683d", "#d8ac6a"]];
  var previousProjects = "", previousDevices = "";

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function general(p) {
    var hash = 0, key = p.name + " " + p.device;
    for (var i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) % 997;
    var ink = "#191a20", gold = "#e7bd74", skin = "#e6ab78", armor = ARMOR[hash % ARMOR.length];
    var s = document.createElementNS(NS, "svg");
    s.setAttribute("viewBox", "0 0 24 28");
    s.setAttribute("width", "48");
    s.setAttribute("height", "56");
    s.setAttribute("aria-hidden", "true");
    var pixels = [["#192228", 3, 26, 18, 2], [ink, 5, 15, 13, 9], [ink, 7, 8, 10, 8],
      [ink, 8, 5, 8, 2], [ink, 6, 7, 12, 4], [ink, 10, 3, 4, 2], [armor[0], 8, 6, 8, 4],
      [armor[0], 6, 17, 11, 5], [armor[1], 5, 16, 4, 3], [armor[1], 14, 16, 5, 3],
      [skin, 8, 10, 8, 4], [skin, 10, 14, 4, 2], [ink, 9, 11, 2, 1], [ink, 14, 11, 1, 1],
      [ink, 9, 14, 2, 2], [ink, 13, 14, 2, 2], [gold, 7, 9, 10, 1], [gold, 6, 21, 11, 2],
      [gold, 10, 21, 2, 2], [ink, 7, 23, 4, 3], [ink, 13, 23, 4, 3], ["#7a594b", 6, 25, 5, 1],
      ["#7a594b", 13, 25, 5, 1], ["#a98050", 20, 5, 1, 20], [gold, 19, 4, 4, 2], [armor[0], 17, 5, 6, 5],
      [armor[1], 17, 10, 5, 2], [skin, 18, 19, 3, 3]];
    if (hash % 2 === 0) pixels.push([armor[1], 11, 1, 2, 5], [gold, 11, 7, 2, 2]);
    else pixels.push([armor[1], 11, 3, 5, 2], [armor[1], 7, 12, 1, 2], [ink, 11, 16, 2, 2]);
    pixels.forEach(function (p) {
      var r = document.createElementNS(NS, "rect");
      r.setAttribute("fill", p[0]); r.setAttribute("x", p[1]); r.setAttribute("y", p[2]);
      r.setAttribute("width", p[3]); r.setAttribute("height", p[4]); s.appendChild(r);
    });
    return s;
  }

  function unit(p) {
    var card = el("li", "camp-unit");
    card.dataset.state = p.state;
    var art = el("span", "camp-general");
    art.appendChild(general(p));
    card.appendChild(art);
    var info = el("div", "camp-unit-info");
    info.appendChild(el("b", "camp-project", p.display));
    info.appendChild(el("span", "camp-state", LABEL[p.state]));
    var t = p.tasks, meta = [p.agent, p.device].filter(Boolean).join(" · ");
    if (meta) info.appendChild(el("small", "camp-meta", meta));
    var basis = C.isTodo(t) ? "清单 " + t.done + "/" + t.total : "暂无可验证清单";
    if (C.isTodo(t) && t.current) basis += " · " + t.current;
    else if (t && t.kind === "activity" && Number.isFinite(t.rounds) && t.rounds >= 0) basis += " · 今日 " + t.rounds + " 轮";
    info.appendChild(el("small", "camp-basis", basis));
    card.appendChild(info);
    return card;
  }

  function update(model) {
    var projects = model.projects, devices = model.devices;
    var attention = projects.filter(function (p) { return p.state === "deciding" || p.state === "waiting"; }).length;
    $("camp-stage").hidden = !projects.length;
    $("camp-empty").hidden = !!projects.length;
    $("camp-empty").textContent = EMPTY[model.status] || (devices.some(function (d) { return d.status === "fresh"; })
      ? "设备已同步，当前没有项目状态。" : "目前没有可用的实时状态，请查看下方设备原因。");
    $("camp-count").textContent = projects.length + " 个项目 · " + attention + " 个等你";
    $("camp-sources").hidden = !devices.length;
    var projectKey = JSON.stringify(projects), deviceKey = JSON.stringify(devices);
    if (projectKey !== previousProjects) {
      $("camp-roster").replaceChildren.apply($("camp-roster"), projects.map(unit));
      previousProjects = projectKey;
    }
    if (deviceKey !== previousDevices) {
      $("camp-devices").replaceChildren.apply($("camp-devices"), devices.map(function (d) {
        var item = el("li", "camp-device");
        item.appendChild(el("b", "", d.label));
        item.appendChild(el("span", "", (DEVICE[d.status] || "状态未知") + (d.ts ? " · 状态时间 " + d.ts : "")));
        return item;
      }));
      previousDevices = deviceKey;
    }
  }

  $("camp-plain").addEventListener("change", function (e) { $("camp-stage").dataset.plain = e.target.checked ? "1" : ""; });
  window.PaGame = { update: update };
})();
