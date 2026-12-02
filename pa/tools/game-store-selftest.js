var assert = require("assert");
var S = require("../game-store.js");
var C = require("../idle-core.js");

var passed = 0;
function ok(c, m) { assert.ok(c, m); passed += 1; }
function eq(a, b, m) { assert.deepStrictEqual(a, b, m); passed += 1; }

var T0 = Date.UTC(2026, 11, 2, 2, 0);
var DAY = "2026-12-02";
var todo = function (done) { return { name: "P", state: "working", tasks: { kind: "todo", done: done, total: 5, tokens: 0 } }; };

var s = S.emptyStore();
var r = S.step(s, todo(1), { now: T0, day: DAY, stale: false });
eq(r.gain.task, 0, "第一次只建基线");
r = S.step(s, todo(1), { now: T0 + 30000, day: DAY, stale: false });
eq(r.gain.task, 0, "重复读取不发奖励");
r = S.step(s, todo(3), { now: T0 + 60000, day: DAY, stale: false });
eq(r.gain.task, 50, "完成 2 项按 M 怪发 50");
eq(s.games.P.xp, 50);
s.sizes.P = "L";
r = S.step(s, todo(4), { now: T0 + 90000, day: DAY, stale: false });
eq(r.gain.task, 60, "L 怪 60");

var st = S.emptyStore();
S.step(st, todo(1), { now: T0, day: DAY, stale: true });
var r2 = S.step(st, todo(4), { now: T0 + 1000, day: DAY, stale: true });
eq(r2.gain.task, 0, "过期不发奖励");
eq(st.seen.P, undefined, "过期不更新最后看到时间");

var rs = S.emptyStore();
var open = { name: "Q", state: "open", tasks: null };
S.step(rs, open, { now: T0, day: DAY, stale: false });
for (var i = 1; i <= 240; i++) S.step(rs, open, { now: T0 + i * 30000, day: DAY, stale: false });
eq(rs.games.Q.rest, 4, "每 30 秒轮询 2 小时 = 4 点，不因小数丢失");

var big = S.emptyStore();
S.step(big, open, { now: T0, day: DAY, stale: false });
S.step(big, open, { now: T0 + 3 * 86400000, day: DAY, stale: false });
eq(big.games.Q === undefined, false);
eq(big.games.Q.rest, 16, "断开很久再回来，单日最多 16 点（8 小时）");

var wk = S.emptyStore();
S.step(wk, open, { now: T0, day: DAY, stale: false });
S.step(wk, { name: "Q", state: "working", tasks: null }, { now: T0 + 3600000, day: DAY, stale: false });
eq(wk.games.Q.rest, 0, "工作中不累计休息值");

var nd = S.emptyStore();
S.step(nd, open, { now: T0, day: DAY, stale: false });
S.step(nd, open, { now: T0 + 3600000, day: DAY, stale: false });
S.step(nd, open, { now: T0 + 7200000, day: "2026-12-03", stale: false });
eq(nd.games.Q.restDay, "2026-12-03", "跨日重置当日休息计数");
ok(nd.games.Q.rest >= 2, "跨日不清总休息值");

var mem = {};
var storage = { getItem: function (k) { return mem[k] === undefined ? null : mem[k]; }, setItem: function (k, v) { mem[k] = v; } };
var s3 = S.emptyStore(); s3.sizes.X = "S";
S.save(storage, "k", s3);
eq(S.load(storage, "k").sizes.X, "S", "存取一致");
mem.k = "{bad";
eq(S.load(storage, "k"), S.emptyStore(), "损坏数据回到空状态，不抛错");
eq(S.load({ getItem: function () { throw new Error("x"); } }, "k"), S.emptyStore(), "读存储抛错也回到空状态");

var all = S.emptyStore();
var res = S.stepAll(all, [todo(1), { name: "Z", state: "open", tasks: null }], T0, false);
eq(Object.keys(res).sort(), ["P", "Z"]);
ok(C.level(all.games.P.xp).level === 1);

console.log("game-store: " + passed + " assertions passed");
