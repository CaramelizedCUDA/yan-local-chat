// 名册位信息台的写回竞态：记事缓存只记真正落盘的那份；名册 base 跟本次写回响应走，不被随后读到的别处更新冒领；
// 没编辑的会话设置不因保存名册位其他字段而被覆盖。用 vm 单独装配这份 UI 逻辑，桥接与 DOM 都由桩代替。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function deskHarness() {
  const source = readFileSync(new URL("../../src/08-trail/26-fleet-desk.js", import.meta.url), "utf8"),
    a = { id: "a", instructions: "old", profileId: "p", writePolicy: "serialized", browserPolicy: "none", workRoot: "", activeConversationId: "conv-a" },
    b = { id: "b" },
    botsCache = { updatedAt: 1, bots: [a, b] },
    area = { value: "submitted" },
    fields = { instructions: "local", profileId: "p", reasoning: "", workRoot: "", writePolicy: "serialized", browserPolicy: "none" },
    status = { innerHTML: "" },
    state = { resolveMemory: null, lastSave: null, saves: 0, prepareCalls: [] };
  const globals = {
    defineLayer() {},
    $: selector => {
      if (selector.includes("[data-bot-memory]")) return area;
      if (selector === "#botDeskStatus") return status;
      const match = String(selector).match(/data-bot-field="([^"]+)"/);
      return match ? { value: fields[match[1]] } : null;
    },
    allBots: () => botsCache.bots,
    botsCache,
    botMemoryCache: new Map(),
    store: { conversations: [{ id: "conv-a", profileId: "live-profile", reasoning: "", workdir: "D:/live" }] },
    normalizeReasoning: value => value || "",
    t: value => value,
    escapeHtml: value => String(value),
    render() {},
    renderHistory() {},
    markDirty() {},
    saveStore() {},
    AbortSignal: { timeout: () => undefined },
    workdirLocked: () => false,
    bridge: async (route, body) => {
      state.prepareCalls.push(body);
      return { workdir: "D:/prepared" };
    },
    storeBridge: async (route, body) => {
      state.lastSave = body;
      state.saves++;
      if (route.endsWith("/memory/write")) return new Promise(resolve => (state.resolveMemory = resolve));
      return { updatedAt: 1 + state.saves };
    },
    syncBots: async () => {
      botsCache.updatedAt = 99;
      botsCache.bots = [{ ...a, instructions: "new from another page" }, b];
    }
  };
  const context = vm.createContext(globals);
  vm.runInContext(source, context);
  return { context, globals, fields, area, state, run: code => vm.runInContext(code, context) };
}

test("信息台记事写回：缓存留在提交的 snapshot，迟到的响应不串到另一张信息台", async () => {
  const { globals, area, state, run } = deskHarness();
  run('botDeskState={id:"a",rosterBase:1,memoryBase:1,epoch:1,initial:null}');
  const pending = run("saveBotDeskMemory()");
  area.value = "not submitted";
  run('botDeskState={id:"b",rosterBase:1,memoryBase:3,epoch:2,initial:null}');
  state.resolveMemory({ updatedAt: 9 });
  await pending;
  assert.equal(state.lastSave.content, "submitted");
  assert.equal(globals.botMemoryCache.get("a").content, "submitted");
  assert.equal(run("botDeskState.memoryBase"), 3, "B 信息台的 base 不被 A 的迟到响应替换");
});

test("信息台名册写回：base 取本次响应；未编辑的会话模型、档位与目录不被覆盖", async () => {
  const { globals, fields, state, run } = deskHarness();
  const initial = JSON.stringify(fields);
  run(`botDeskState={id:"a",rosterBase:1,memoryBase:1,epoch:1,initial:${initial}}`);
  await run("saveBotDesk()");
  assert.equal(run("botDeskState.rosterBase"), 2, "同步读到别处更新的 99 也不冒领");
  assert.deepEqual(
    globals.store.conversations[0],
    { id: "conv-a", profileId: "live-profile", reasoning: "", workdir: "D:/live" },
    "只保存 instructions 不动会话现行设置"
  );
  fields.profileId = "p2";
  fields.reasoning = "low";
  await run("saveBotDesk()");
  assert.equal(state.lastSave.base, 2, "第二次仍以本台自己写回的版本为 base");
  assert.equal(globals.store.conversations[0].profileId, "p2");
  assert.equal(globals.store.conversations[0].reasoning, "low");
  assert.equal(globals.store.conversations[0].workdir, "D:/live", "目录字段没编辑就不动");
});

test("信息台改目录：作答中不落地；空闲时先备目录再写规范后的路径", async () => {
  const { globals, fields, state, run } = deskHarness();
  fields.workRoot = "relative";
  const initial = JSON.stringify({ ...fields, workRoot: "" });
  run(`botDeskState={id:"a",rosterBase:1,memoryBase:1,epoch:1,initial:${initial}}`);
  globals.workdirLocked = () => true;
  await run("saveBotDesk()");
  assert.equal(state.saves, 0, "忙碌时不写名册");
  assert.equal(state.prepareCalls.length, 0, "忙碌时也不先建目录");
  globals.workdirLocked = () => false;
  await run("saveBotDesk()");
  assert.equal(state.prepareCalls.length, 1);
  assert.equal(state.lastSave.bots[0].workRoot, "D:/prepared");
  assert.equal(globals.store.conversations[0].workdir, "D:/prepared");
});
