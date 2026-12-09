import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const createBots = createRequire(import.meta.url)("../../server/bots.js");

async function serve(home) {
  const routes = createBots({ home: () => home }).routes,
    server = http.createServer((req, res) => (routes[`${req.method} ${req.url}`] || (() => res.writeHead(404).end()))(req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (path, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: "POST", body: JSON.stringify(body) }).then(async r => ({
      status: r.status,
      body: await r.json()
    }));
  return { post, close: () => server.close() };
}

function tmpHome() {
  const parent = path.resolve("test/.tmp");
  fs.mkdirSync(parent, { recursive: true });
  return fs.mkdtempSync(path.join(parent, "bots-"));
}

test("名册：空目录读出空册；写回补齐定稿字段，再读回来一致", async () => {
  const home = tmpHome(),
    { post, close } = await serve(home);
  try {
    assert.deepEqual((await post("/api/bots/load", {})).body, { bots: [], updatedAt: 0 });
    const saved = await post("/api/bots/save", {
      bots: [{ id: "bot-a", name: "探子", role: "helper", activeConversationId: "c-1", profileHint: "p-9", writePolicy: "readonly" }]
    });
    assert.equal(saved.status, 200);
    const { bots, updatedAt } = (await post("/api/bots/load", {})).body;
    assert.equal(updatedAt, saved.body.updatedAt);
    assert.deepEqual(bots, [
      {
        id: "bot-a",
        name: "探子",
        driver: "native",
        role: "helper",
        instructions: "",
        // 旧档的 profileHint 并进 profileId
        profileId: "p-9",
        activeConversationId: "c-1",
        memoryRef: "bots/bot-a/memory.md",
        scope: { groups: [], botIds: [] },
        identity: { gitName: "", gitEmail: "" },
        writePolicy: "readonly",
        browserPolicy: "none",
        workRoot: "",
        capabilities: [],
        groups: [],
        priorConversationIds: [],
        status: "active"
      }
    ]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, "bots.json"), "utf8")).言, "名册");
  } finally {
    close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("名册：不合规的项整份拒落；带旧 base 的写回撞 409 并交回磁盘上那份", async () => {
  const home = tmpHome(),
    { post, close } = await serve(home);
  try {
    for (const bad of [
      { id: "x", role: "boss" },
      { id: "x", driver: "acp" },
      { id: "x", status: "gone" },
      { id: "x", writePolicy: "casual" },
      { id: "x", browserPolicy: "any" },
      { name: "没号" }
    ]) {
      const denied = await post("/api/bots/save", { bots: [bad] });
      assert.equal(denied.status, 400, JSON.stringify(bad));
      assert.equal(fs.existsSync(path.join(home, "bots.json")), false);
    }
    const dup = await post("/api/bots/save", { bots: [{ id: "a" }, { id: "a" }] });
    assert.equal(dup.status, 400);
    const first = await post("/api/bots/save", { bots: [{ id: "a", name: "一号" }] });
    await post("/api/bots/save", { bots: [{ id: "b", name: "二号" }], base: first.body.updatedAt });
    const stale = await post("/api/bots/save", { bots: [{ id: "c" }], base: first.body.updatedAt });
    assert.equal(stale.status, 409);
    assert.deepEqual(
      stale.body.bots.map(bot => bot.id),
      ["b"]
    );
  } finally {
    close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("记忆：照 memoryRef 读出来；缺文件回空，越出存储根的拒读", async () => {
  const home = tmpHome(),
    { post, close } = await serve(home);
  try {
    await post("/api/bots/save", {
      bots: [
        { id: "mem-a" },
        { id: "mem-b", memoryRef: "bots/mem-b/note.md" },
        { id: "rogue", memoryRef: "../outside.md" }
      ]
    });
    fs.mkdirSync(path.join(home, "bots", "mem-b"), { recursive: true });
    fs.writeFileSync(path.join(home, "bots", "mem-b", "note.md"), "记着的事");
    assert.deepEqual((await post("/api/bots/memory", { id: "mem-a" })).body, {
      id: "mem-a",
      ref: "bots/mem-a/memory.md",
      content: null
    });
    const hit = await post("/api/bots/memory", { id: "mem-b" });
    assert.equal(hit.body.content, "记着的事");
    assert.equal(hit.body.ref, "bots/mem-b/note.md");
    const rogue = await post("/api/bots/memory", { id: "rogue" });
    assert.equal(rogue.status, 400);
    assert.match(rogue.body.error, /越出存储根/);
  } finally {
    close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("记忆：memoryRef 读写往返——越界拒、带旧 base 撞 409、空文件读出 null", async () => {
  const home = tmpHome(),
    { post, close } = await serve(home);
  try {
    await post("/api/bots/save", { bots: [{ id: "bot-a", memoryRef: "bots/bot-a/memory.md" }] });
    // 还没写过：content 是 null
    const first = await post("/api/bots/memory", { id: "bot-a" });
    assert.equal(first.body.content, null);
    // 写整份，读回来一致；updatedAt 跟着真本走
    const written = await post("/api/bots/memory/write", { id: "bot-a", content: "【要领】先查后写", base: 0 });
    assert.equal(written.status, 200);
    const read = await post("/api/bots/memory", { id: "bot-a" });
    assert.equal(read.body.content, "【要领】先查后写");
    // 带旧 base 的写撞 409，磁盘真本不动
    const stale = await post("/api/bots/memory/write", { id: "bot-a", content: "覆盖", base: 1 });
    assert.equal(stale.status, 409);
    assert.equal((await post("/api/bots/memory", { id: "bot-a" })).body.content, "【要领】先查后写");
    // 带新 base 写得进
    const fresh = await post("/api/bots/memory/write", { id: "bot-a", content: "v2", base: read.body.updatedAt });
    assert.equal(fresh.status, 200);
    assert.equal((await post("/api/bots/memory", { id: "bot-a" })).body.content, "v2");
    // 越出存储根的 memoryRef 读写都拒
    await post("/api/bots/save", { bots: [{ id: "bot-a", memoryRef: "../outside.md" }] });
    assert.equal((await post("/api/bots/memory", { id: "bot-a" })).status, 400);
    assert.equal((await post("/api/bots/memory/write", { id: "bot-a", content: "x" })).status, 400);
  } finally {
    close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("记忆路径借 junction 跳出存储根：写与读都拒——字符串在内不算数，照真实落点验", async () => {
  const home = tmpHome(),
    outside = fs.mkdtempSync(path.join(path.resolve("test/.tmp"), "outside-")),
    { post, close } = await serve(home);
  try {
    await post("/api/bots/save", { bots: [{ id: "w-1", memoryRef: "bots/linked/memory.md" }] });
    // bots/linked 是 junction 指到存储根外：字符串看在根内，落点在外
    fs.mkdirSync(path.join(home, "bots"), { recursive: true });
    fs.symlinkSync(outside, path.join(home, "bots", "linked"), "junction");
    const written = await post("/api/bots/memory/write", { id: "w-1", content: "越界", base: 0 });
    assert.notEqual(written.status, 200, "借链接跳出的写要拒");
    assert.equal(fs.existsSync(path.join(outside, "memory.md")), false, "根外一个字节都不能落");
    fs.writeFileSync(path.join(outside, "memory.md"), "外头的秘密");
    const read = await post("/api/bots/memory", { id: "w-1" });
    assert.notEqual(read.status, 200, "借链接跳出的读也要拒");
  } finally {
    close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
