(function (root) {
  "use strict";
  var C = typeof module !== "undefined" && module.exports ? require("./idle-core.js") : root.IdleCore;
  var L = typeof module !== "undefined" && module.exports ? require("./live.js") : root.PaLive;
  var REST_DAY_CAP_MIN = 480;
  var MAX_GAP_MIN = 480;

  function emptyStore() { return { v: 1, games: {}, sizes: {}, seen: {}, plain: false }; }

  function load(storage, key) {
    try {
      var s = JSON.parse(storage.getItem(key));
      if (s && s.v === 1 && s.games && s.sizes && s.seen) return s;
    } catch (e) {}
    return emptyStore();
  }

  function save(storage, key, store) {
    try { storage.setItem(key, JSON.stringify(store)); } catch (e) {}
  }

  function step(store, p, ctx) {
    var key = p.name;
    var g = store.games[key] || C.newGame();
    var size = store.sizes[key] || "M";
    var r = C.observe(g, { day: ctx.day, tasks: p.tasks, size: size, stale: !!ctx.stale });
    g = r.game;
    if (g.restDay !== ctx.day) { g.restDay = ctx.day; g.restMin = 0; g.restGiven = 0; }
    g.rest = g.rest || 0;
    var restGain = 0;
    var last = store.seen[key];
    if (!ctx.stale) {
      if (typeof last === "number" && (p.state === "open" || p.state === "active")) {
        var gap = Math.min(Math.max(0, (ctx.now - last) / 60000), MAX_GAP_MIN);
        g.restMin = Math.min(REST_DAY_CAP_MIN, g.restMin + gap);
        var due = Math.floor(g.restMin / 30);
        restGain = due - g.restGiven;
        g.restGiven = due;
        g.rest += restGain;
      }
      store.seen[key] = ctx.now;
    }
    store.games[key] = g;
    return { gain: r.gain, rest: restGain };
  }

  function stepAll(store, projects, nowMs, stale) {
    var day = L.dayKey(nowMs);
    var out = {};
    projects.forEach(function (p) { out[p.name] = step(store, p, { now: nowMs, day: day, stale: stale }); });
    return out;
  }

  var api = { emptyStore: emptyStore, load: load, save: save, step: step, stepAll: stepAll };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PaGameStore = api;
})(typeof window !== "undefined" ? window : this);
