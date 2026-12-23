// 桥接的候 · 等时刻（server/timers.js）：到点落一回等页面来取、几页同时认领只一页拿到、等的时候跳过的不回、
// 周期排下一回、取消了与对话已删的不叫、重启后补叫并记迟了多久
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const createTimers = createRequire(import.meta.url)("../../server/timers.js");

async function serve(home, known = id => id === "c1") {
  const { routes } = createTimers({ home: () => home, known });
  const server = http.createServer((req, res) => routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (route, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(r => r.json());
  return { post, close: () => new Promise(resolve => server.close(resolve)) };
}
const soon = () => Date.now() + 150;
const settle = () => new Promise(resolve => setTimeout(resolve, 400));

test("到点：落一回等页面来取；两页同时认领只一页拿到", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  const { post, close } = await serve(home);
  try {
    await post("/api/timer/set", { to: "c1", step: "s1", note: "看一眼", due: soon() });
    await settle();
    const { fired } = await post("/api/timer/wait", {});
    assert.equal(fired.length, 1);
    assert.deepEqual([fired[0].to, fired[0].timer.step, fired[0].timer.note], ["c1", "s1", "看一眼"]);
    const [a, b] = await Promise.all([post("/api/timer/take", { ids: [fired[0].id] }), post("/api/timer/take", { ids: [fired[0].id] })]);
    assert.equal(a.fired.length + b.fired.length, 1);
    assert.equal(fs.readdirSync(path.join(home, "到点")).length, 1, "领到 HTTP 回话还不能删正本");
    assert.deepEqual((await post("/api/timer/ack", { ids: [fired[0].id] })).acknowledged, [fired[0].id]);
    assert.equal(fs.readdirSync(path.join(home, "到点")).length, 0);
    assert.deepEqual((await post("/api/timer/ack", { ids: [fired[0].id] })).acknowledged, [fired[0].id], "确认可重试");
  } finally {
    await close();
  }
});

test("等着：跳过的那几回不回，新到点的一来就回", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  const { post, close } = await serve(home);
  try {
    await post("/api/timer/set", { to: "c1", step: "s1", note: "一", due: soon() });
    await settle();
    const first = (await post("/api/timer/wait", {})).fired[0];
    const waiting = post("/api/timer/wait", { skip: [first.id] });
    await post("/api/timer/set", { to: "c1", step: "s2", note: "二", due: soon() });
    const { fired } = await waiting;
    assert.deepEqual(
      fired.map(item => item.timer.note),
      ["二"]
    );
  } finally {
    await close();
  }
});

test("周期的排到下一回；取消了的不再叫；对话已删的连同周期一并撤去", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  const { post, close } = await serve(home);
  try {
    const every = await post("/api/timer/set", { to: "c1", step: "s2", note: "周期", due: soon(), every: 60000 });
    // 这一条要在三次往返之后才被撤掉：与 t1 同一个 150ms，慢机上撤之前就已到点，found 成了 false
    const gone = await post("/api/timer/set", { to: "c1", step: "s3", note: "取消的", due: Date.now() + 3000 });
    await post("/api/timer/set", { to: "deleted", step: "s4", note: "对话已删", due: soon(), every: 60000 });
    assert.deepEqual([every.id, gone.id], ["t1", "t2"]);
    assert.equal((await post("/api/timer/cancel", { id: "t2" })).found, true);
    await settle();
    const { fired } = await post("/api/timer/wait", {});
    assert.deepEqual(
      fired.map(item => item.timer.id),
      ["t1"]
    );
    assert.ok(fired[0].timer.next > Date.now() + 50000, "周期的下一回排在一分钟后");
    const { timers: left } = await post("/api/timer/list", {});
    assert.deepEqual(
      left.map(timer => timer.id),
      ["t1"]
    );
  } finally {
    await close();
  }
});

test("周期迟到后仍对齐原约定的时刻，而不是按实际投递时刻重新起算", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-phase-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const due = Date.now() - 90000,
    every = 60000,
    next = due + 2 * every;
  fs.writeFileSync(
    path.join(home, "约.json"),
    JSON.stringify({ seq: 1, timers: [{ id: "t1", to: "c1", note: "周期", due, every, created: 0 }] })
  );
  const { post, close } = await serve(home);
  try {
    const { fired } = await post("/api/timer/wait", {});
    assert.equal(fired.length, 1);
    assert.equal(fired[0].timer.next, next);
    assert.equal((await post("/api/timer/list", {})).timers[0].due, next);
  } finally {
    await post("/api/timer/cancel", { id: "t1" });
    await close();
  }
});

test("桥接重启后读回，错过的当场补叫并记下迟了多久；编号接着往下数", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  fs.writeFileSync(
    path.join(home, "约.json"),
    JSON.stringify({ seq: 4, timers: [{ id: "t4", to: "c1", step: "s4", note: "早该叫了", due: Date.now() - 3600000, created: 0 }] })
  );
  const { post, close } = await serve(home);
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    const { fired } = await post("/api/timer/wait", {});
    assert.equal(fired.length, 1);
    assert.ok(fired[0].timer.late >= 3600000);
    assert.equal((await post("/api/timer/set", { to: "c1", note: "下一个", due: Date.now() + 60000 })).id, "t5");
  } finally {
    await close();
  }
});

test("换了存储位置：读那边的约，不把这边的带过去盖掉", async () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-")),
    b = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  fs.writeFileSync(
    path.join(b, "约.json"),
    JSON.stringify({ seq: 7, timers: [{ id: "t7", to: "c1", step: "s7", note: "那边的", due: Date.now() + 3600000, created: 1 }] })
  );
  let home = a;
  const { routes } = createTimers({ home: () => home, known: () => true });
  const server = http.createServer((req, res) => routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (route, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(r => r.json());
  try {
    await post("/api/timer/set", { to: "c1", step: "s1", note: "这边的", due: Date.now() + 3600000 });
    home = b;
    assert.deepEqual(
      (await post("/api/timer/list", {})).timers.map(timer => timer.note),
      ["那边的"]
    );
    assert.equal((await post("/api/timer/set", { to: "c1", step: "s8", note: "又一个", due: Date.now() + 3600000 })).id, "t8");
    home = a;
    assert.deepEqual(
      (await post("/api/timer/list", {})).timers.map(timer => timer.note),
      ["这边的"]
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("领取后未确认就重启：正本仍可重投，确认后不再留下", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  let first = await serve(home);
  let id;
  try {
    await first.post("/api/timer/set", { to: "c1", step: "s1", note: "补叫", due: soon() });
    await settle();
    id = (await first.post("/api/timer/wait", {})).fired[0].id;
    assert.equal((await first.post("/api/timer/take", { ids: [id] })).fired.length, 1);
  } finally {
    await first.close();
  }
  const second = await serve(home);
  try {
    assert.equal((await second.post("/api/timer/wait", {})).fired[0].id, id);
    assert.equal((await second.post("/api/timer/take", { ids: [id] })).fired.length, 1);
    assert.deepEqual((await second.post("/api/timer/ack", { ids: [id] })).acknowledged, [id]);
    assert.equal(fs.readdirSync(path.join(home, "到点")).length, 0);
  } finally {
    await second.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("名册位的约照 botId 路由：发射时现查名册，换段后自动跟到新段；名册没了落回原段", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  // resolveBot 是可变的：模拟换段——第一回发射时名册还指旧段，第二回指新段
  let active = "c-old";
  const { routes } = createTimers({ home: () => home, known: () => true, resolveBot: () => active });
  const server = http.createServer((req, res) => routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (route, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(r => r.json());
  try {
    // 名册位的周期约：第一回到点时名册已换新段——投递该去新段，且带着 bot 标记
    await post("/api/timer/set", { to: "c-old", step: "s1", bot: "w-1", note: "巡检", due: soon(), every: 60000 });
    active = "c-new";
    await settle();
    const { fired } = await post("/api/timer/wait", {});
    assert.equal(fired.length, 1);
    assert.equal(fired[0].to, "c-new", "换段后投递自动跟到新段");
    assert.equal(fired[0].timer.bot, "w-1", "bot 标记随投递交出");
    // 名册上没了（resolveBot 空）：落回发约时的那段
    active = "";
    const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
    const fallback = createTimers({ home: () => home2, known: () => true, resolveBot: () => "" });
    const server2 = http.createServer((req, res) => fallback.routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
    await new Promise(resolve => server2.once("listening", resolve));
    const post2 = (route, body) =>
      fetch(`http://127.0.0.1:${server2.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(r => r.json());
    await post2("/api/timer/set", { to: "c-old", step: "s1", bot: "w-gone", note: "巡检", due: soon() });
    await settle();
    const second = (await post2("/api/timer/wait", {})).fired;
    assert.equal(second[0].to, "c-old", "名册没了落回发约时的那段");
    server2.close();
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("删了归档旧段不退约：名册指着活的新段，到点照送新段——存亡照解析后的投递目标论", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  // 归档旧段已删：只有新段活着。发射前若照原 to 验存，周期约会被静默退掉（Codex P2 复审 Block）
  const { routes } = createTimers({ home: () => home, known: id => id === "c-new", resolveBot: () => "c-new" });
  const server = http.createServer((req, res) => routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (route, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(r => r.json());
  try {
    await post("/api/timer/set", { to: "c-old", step: "s1", bot: "w-1", note: "巡检", due: soon(), every: 60000 });
    await settle();
    const { fired } = await post("/api/timer/wait", {});
    assert.equal(fired.length, 1, "旧段删了也要照名册新指的新段投递");
    assert.equal(fired[0].to, "c-new");
    // 周期的还要排在簿上，没被退掉
    const { timers } = await post("/api/timer/list", {});
    assert.equal(timers.length, 1, "周期约要续排，不能因旧段删除静默退掉");
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("撤约认名册归属：换段后新段照名册现指的归属撤得掉，不相干的段撤不动", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-"));
  let active = "c-new";
  const { routes } = createTimers({ home: () => home, known: () => true, resolveBot: () => active });
  const server = http.createServer((req, res) => routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (route, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(r => r.json());
  try {
    // 约发在旧段（to: c-old）：换段后名册指 c-new
    const timer = await post("/api/timer/set", { to: "c-old", step: "s1", bot: "w-1", note: "巡检", due: Date.now() + 600000 });
    // 不相干的段报自己的编号撤不动
    const stranger = await post("/api/timer/cancel", { id: timer.id, to: "c-stranger" });
    assert.equal(stranger.found, false, "不相干的段撤不动");
    // 新段凭名册归属撤：to 虽不是发约的旧段，名册现指它，撤得掉
    const owned = await post("/api/timer/cancel", { id: timer.id, to: "c-new" });
    assert.equal(owned.found, true, "新段凭名册归属要撤得掉");
    assert.deepEqual((await post("/api/timer/list", {})).timers, [], "撤完簿上不留");
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
