// 点卯选中册：主区正开着哪只的会话，侧栏选中就是哪只——总览页点行、刷新恢复这类不经过侧栏点选的进路，
// 不许名册与主区各说各话；旧段（换段退下的）也认归属。用 vm 单独装配这份逻辑，名册与会话都由桩代替。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function selectedHarness() {
  const source = readFileSync(new URL("../../src/08-trail/25-fleet.js", import.meta.url), "utf8"),
    chief = { id: "chief-1", role: "chief", activeConversationId: "conv-chief" },
    worker = { id: "bot-w", role: "worker", activeConversationId: "conv-w", priorConversationIds: ["conv-w-old"] },
    convs = [{ id: "conv-chief" }, { id: "conv-w" }, { id: "conv-w-old" }, { id: "conv-plain" }],
    state = { currentId: null };
  const bots = [chief, worker],
    globals = {
      defineLayer() {},
      allBots: () => bots,
      botOf: c => bots.find(bot => bot.activeConversationId === c?.id || (bot.priorConversationIds || []).includes(c?.id)) || null,
      currentConversation: () => convs.find(c => c.id === state.currentId) || null,
      view: "chat",
      store: { conversations: convs, settings: {} },
      t: value => value,
      escapeHtml: value => String(value)
    };
  const context = vm.createContext(globals);
  vm.runInContext(source, context);
  return { state, run: code => vm.runInContext(code, context) };
}

test("点卯选中册：主区开着哪只的会话选中就是哪只，fleetPick 只在没开着时作数", () => {
  const { state, run } = selectedHarness();
  // 复现路：侧栏点了 worker（fleetPick 记下它），总览里点开主簿的会话——选中要跟着主区走
  run('fleetPick = "bot-w"');
  state.currentId = "conv-chief";
  assert.equal(run("fleetSelected().id"), "chief-1", "主区是主簿的会话，侧栏选中还赖在 worker 就是各说各话");
  // 换段退下的旧段也认归属：看着旧段时选中仍是它的主
  state.currentId = "conv-w-old";
  assert.equal(run("fleetSelected().id"), "bot-w");
  // 没开着名册位的会话：照 fleetPick
  state.currentId = null;
  assert.equal(run("fleetSelected().id"), "bot-w");
  // 普通对谈不认归属，也照 fleetPick
  state.currentId = "conv-plain";
  assert.equal(run("fleetSelected().id"), "bot-w");
  // fleetPick 空着又没开着：回默认（主簿优先）
  run('fleetPick = ""');
  state.currentId = null;
  assert.equal(run("fleetSelected().id"), "chief-1");
});
