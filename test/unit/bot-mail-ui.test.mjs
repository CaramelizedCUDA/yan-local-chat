import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("信件入口只显示对方，双向往来按顺序排除失败和其他收件人", () => {
  const f = load(["relayHtml", "botMailParts", "botLetters", "setup: () => { const bots = [{ id: 'b', name: '青笺' }]; allBots = () => bots; }"]);
  f.setup();
  const m = { id: "m", content: "［信 · 寄件 b · 差事 差-2］\n正文<script>", relay: [{ kind: "mail", title: "b" }] };
  const html = f.relayHtml(m);
  assert.match(html, /收到消息：.*青笺/);
  assert.doesNotMatch(html, /正文|data-relay-reveal/);
  const send = { name: "fleet_send", arguments: JSON.stringify({ bot: "青笺", message: "写秋诗", taskId: "差-2" }) };
  const steps = [{ ...send, id: "a", status: "error" }, { ...send, id: "b", status: "done" },
    { id: "c", name: "user_note", mailId: "m1", mailFrom: "b", note: "已完成" }];
  const parts = f.botMailParts(steps);
  assert.equal(parts.length, 2);
  assert.match(parts[0].html(), /已发消息给.*青笺/);
  assert.match(parts[1].html(), /收到消息：.*青笺/);
  const letters = f.botLetters([{ steps }, m, { ...m, relay: [{ kind: "mail", title: "other" }] }], "b");
  assert.deepEqual(Array.from(letters, l => [l.key, l.outgoing, l.text]), [
    ["b", true, "写秋诗"], ["c", false, "已完成"], ["m", false, "正文<script>"]
  ]);
});
