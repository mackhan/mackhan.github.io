(function (root) {
  "use strict";
  var MAX_AGE_SEC = 600;
  var STATES = { deciding: 1, working: 1, waiting: 1, active: 1, open: 1, off: 1 };

  function parseTs(ts) {
    var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(String(ts || ""));
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5]);
  }

  function liveTimeMs(live) {
    if (!live || typeof live !== "object") return null;
    return parseTs(live.ts);
  }

  function ageSec(live, nowMs) {
    var t = liveTimeMs(live);
    return t === null ? null : Math.max(0, Math.round((nowMs - t) / 1000));
  }

  function isStale(live, nowMs) {
    var a = ageSec(live, nowMs);
    return a === null || a > MAX_AGE_SEC;
  }

  function pickLatest(lives) {
    var best = null, bestT = -1;
    (lives || []).forEach(function (l) {
      if (!l || !Array.isArray(l.projects)) return;
      var t = liveTimeMs(l);
      var v = t === null ? 0 : t;
      if (best === null || v > bestT) { best = l; bestT = v; }
    });
    return best;
  }

  function normalizeProjects(live) {
    if (!live || !Array.isArray(live.projects)) return [];
    return live.projects.filter(function (p) { return p && typeof p.project === "string" && p.project; }).map(function (p) {
      return {
        name: p.project,
        display: p.display_name || p.project,
        agent: p.agent || "",
        state: STATES[p.state] ? p.state : "off",
        quiet: !!p.quiet,
        tasks: p.tasks && typeof p.tasks === "object" ? p.tasks : null
      };
    });
  }

  function dayKey(nowMs) {
    return new Date(nowMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  var api = { MAX_AGE_SEC: MAX_AGE_SEC, parseTs: parseTs, liveTimeMs: liveTimeMs, ageSec: ageSec, isStale: isStale,
              pickLatest: pickLatest, normalizeProjects: normalizeProjects, dayKey: dayKey };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PaLive = api;
})(typeof window !== "undefined" ? window : this);
