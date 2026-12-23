import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("DeepSeek 工具续轮保留原思考，空思考也有字段，缺失报错不污染后续请求", async () => {
  const f = load(["requestChat", "thoughtEcho", "dropThoughtEcho", "setup: capture => { bridgeFetch = async (_, body) => capture(JSON.parse(body)); }"]);
  const profile = { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash", api: "openai" };
  const first = { role: "assistant", tool_calls: [{ id: "a" }], ...f.thoughtEcho({ reasoning: "甲" }, 0, profile) };
  const last = { role: "assistant", tool_calls: [{ id: "b" }], ...f.thoughtEcho({ reasoning: "甲" }, 1, profile) };
  const history = [first, { role: "tool", content: "ok" }, last];
  assert.equal(f.dropThoughtEcho(history, profile, "The `reasoning_content` in the thinking mode must be passed back to the API."), false);
  assert.equal(f.thoughtEcho({ reasoning: "乙" }, 0, profile).reasoning_content, "乙");
  const sent = [];
  f.setup(body => sent.push(body.messages));
  for (const baseUrl of [profile.baseUrl, "https://other.invalid/v1"])
    await f.requestChat({ ...profile, baseUrl }, history, undefined, { tools: [{ type: "function" }] });
  assert.deepEqual(sent[0].map(m => m.reasoning_content), ["甲", undefined, ""]);
  assert.equal(sent[1][2].reasoning_content, undefined);
  assert.equal(last.reasoning_content, undefined);
});
