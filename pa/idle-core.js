(function (root) {
  "use strict";
  // 挂机养成的纯逻辑：不碰 DOM、不读时钟、不读网络，输入什么就算什么，方便单测。
  // 铁律：养成数值只由「已发生且可去重的真实事件」推出；没有数据就不发奖励。
  var SIZE_XP = { S: 10, M: 25, L: 60 };
  var DAILY_TOKEN_XP_CAP = 100;
  var REST_CAP_MINUTES = 8 * 60;

  function isTodo(t) {
    return !!t && !t.unknown && !t.retired && t.kind !== "activity" &&
      Number.isInteger(t.done) && Number.isInteger(t.total) && t.total > 0 && t.done >= 0 && t.done <= t.total;
  }
  function isActivity(t) { return !!t && t.kind === "activity"; }

  // 场景：由真实状态决定，绝不由养成数值决定
  function sceneFor(project, opts) {
    var stale = !!(opts && opts.stale);
    var s = project.state, t = project.tasks;
    if (stale) return { mode: "stale", text: "数据已旧，暂停演出" };
    if (s === "deciding" || s === "waiting") return { mode: "gate", text: s === "deciding" ? "等你决策" : "等你回复" };
    if (s === "working") {
      if (isTodo(t) && t.done < t.total) return { mode: "work", text: "挑战中 · 清单 " + t.done + "/" + t.total };
      return { mode: "explore", text: isActivity(t) ? "探索中 · 今日 " + (t.rounds || 0) + " 轮" : "探索中 · 暂无清单" };
    }
    if (s === "active") return { mode: "rest", text: "刚用过，营地休整" };
    if (s === "open") return { mode: "rest", text: "待命 · 营地休息" };
    return { mode: "rest", text: "没运行" };
  }

  // 清单完成数增加才发奖励；清单换了（total 变）只重置基线，不发奖励
  function taskReward(prevBase, tasks, size) {
    if (!isTodo(tasks)) return { delta: 0, xp: 0, base: prevBase || null };
    var base = { done: tasks.done, total: tasks.total };
    if (!prevBase || prevBase.total !== tasks.total) return { delta: 0, xp: 0, base: base };
    var delta = Math.max(0, tasks.done - prevBase.done);
    return { delta: delta, xp: delta * (SIZE_XP[size] || SIZE_XP.M), base: base };
  }

  // 当天累计 Token 的经验：对数+日上限；按「累计值」算再减去已发，重复读包不会重复发
  function tokenXpTotal(tokensToday) {
    var t = Number(tokensToday);
    if (!Number.isFinite(t) || t <= 0) return 0;
    return Math.min(DAILY_TOKEN_XP_CAP, Math.floor(Math.log2(1 + t / 1000)) * 5);
  }

  // 休息值：只是陪伴，封顶 8 小时，和开发经验分开存
  function restGain(minutes) {
    var m = Math.max(0, Math.min(Number(minutes) || 0, REST_CAP_MINUTES));
    return Math.floor(m / 30);
  }

  function level(xp) {
    var x = Math.max(0, xp | 0);
    var lv = Math.floor(Math.sqrt(x / 20)) + 1;
    var lo = 20 * (lv - 1) * (lv - 1), hi = 20 * lv * lv;
    return { level: lv, into: x - lo, need: hi - lo };
  }

  function newGame() { return { xp: 0, rest: 0, day: "", tokenAwarded: 0, base: null }; }

  // 一次观察 = 一份 live 里某项目的数据；返回新的游戏态和本次明细（给界面显示）
  function observe(game, obs) {
    var g = JSON.parse(JSON.stringify(game || newGame()));
    var gain = { task: 0, token: 0, items: 0 };
    if (g.day !== obs.day) { g.day = obs.day; g.tokenAwarded = 0; }
    if (!obs.stale) {
      var r = taskReward(g.base, obs.tasks, obs.size);
      g.base = r.base; g.xp += r.xp; gain.task = r.xp; gain.items = r.delta;
      var tokens = obs.tasks && obs.tasks.tokens != null ? obs.tasks.tokens : obs.tokensToday;
      var total = tokenXpTotal(tokens);
      if (total > g.tokenAwarded) { gain.token = total - g.tokenAwarded; g.xp += gain.token; g.tokenAwarded = total; }
    }
    return { game: g, gain: gain };
  }

  var api = { sceneFor: sceneFor, taskReward: taskReward, tokenXpTotal: tokenXpTotal, restGain: restGain,
              level: level, newGame: newGame, observe: observe, isTodo: isTodo, SIZE_XP: SIZE_XP };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.IdleCore = api;
})(typeof window !== "undefined" ? window : this);
