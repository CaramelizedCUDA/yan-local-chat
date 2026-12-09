import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { load } from "./harness.mjs";

const prompts = {};
const dir = new URL("../../prompts/", import.meta.url);
for (const name of readdirSync(dir).filter(file => file.endsWith(".js")))
  new Function("window", readFileSync(new URL(name, dir), "utf8"))({ YAN_PROMPTS: prompts });

const f = load([
  "systemPrompt",
  "toolDefinitions",
  "botsCache",
  "botMemoryCache",
  `setup: prompts => {
    Object.assign(PROMPTS, prompts);
    bootstrap = { work: { archive: "C:/卷宗", platform: "win32", shell: "PowerShell 7", scratch: ".草稿" } };
  }`
]);
f.setup(prompts);

const work = { id: "w", messages: [], workdir: "E:/demo" },
  chat = { id: "c", messages: [] },
  system = (conversation, role) => f.systemPrompt(conversation, f.toolDefinitions(conversation, { sub: role === "sub" }), { role });

test("言的账号与署共创的写法，言、行、帮手、旁注都读得到", () => {
  const trailer = "Co-Authored-By: Agent-Yan <352840372+Agent-Yan@users.noreply.github.com>";
  for (const text of [system(chat, "main"), system(work, "main"), system(work, "sub"), system(work, "side")])
    assert.ok(text.includes(trailer));
});

test("收尾交代只给主答：帮手的末条是回报，长短由任务说明定", () => {
  const closing = "收尾时用几句话";
  assert.ok(system(work, "main").includes(closing));
  assert.ok(!system(work, "sub").includes(closing));
  assert.ok(!system(chat, "main").includes(closing));
});

test("日期写本地的年月日与星期", () => {
  const date = new Date(),
    pad = n => String(n).padStart(2, "0"),
    day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  assert.ok(system(chat, "main").includes(`今日${day}，周${"日一二三四五六"[date.getDay()]}。`));
});

test("名册位的身份与规程进系统提示；普通对谈与帮手、旁注都不带这段", () => {
  f.botsCache.bots.splice(0, f.botsCache.bots.length, {
    id: "w-1",
    name: "文书",
    role: "worker",
    instructions: "专司誊写与归档，办完照信封回话。",
    activeConversationId: "w"
  });
  const mine = system(work, "main");
  assert.ok(mine.includes("你是名册上的 Bot「文书」（w-1，worker）。"), "身份行要在");
  assert.ok(mine.includes("专司誊写与归档"), "长期规程要在");
  assert.ok(mine.includes("［信 · 寄件"), "信封的读法要在");
  // 记事进系统提示：镜像没刷到时不称空不称有（磁盘上可能已有，不能说空诱导覆盖）；
  // 确认了是空簿才给引路句；有记事就带全文——换段也跟着这只 Bot 的经验就带在身份段里
  assert.ok(system(work, "main").includes("你的记事跟着你，换段也不断"), "镜像未至要不称空");
  assert.ok(!system(work, "main").includes("你的记事簿还空着"), "镜像未至不能称空");
  f.botMemoryCache.set("w-1", { content: "", updatedAt: 1 });
  assert.ok(system(work, "main").includes("你的记事簿还空着"), "确认空簿才有引路句");
  f.botMemoryCache.set("w-1", { content: "【要领】先查后写", updatedAt: 2 });
  const withMemo = system(work, "main");
  assert.ok(withMemo.includes("你的记事（换段也跟着你；recollect 翻与写）："), "记事引题要在");
  assert.ok(withMemo.includes("【要领】先查后写"), "记事正文要在");
  f.botMemoryCache.delete("w-1");
  // 规程没写的补一句照办的，不留半截话
  f.botsCache.bots[0].instructions = "";
  assert.ok(system(work, "main").includes("立册时没定差事规程"), "空规程要有兜底句");
  // 名册位挂着的会话，帮手与旁注也不带这段（只给主答）；普通对谈本就不带
  assert.ok(!system(work, "sub").includes("你是名册上的 Bot"), "帮手不带");
  assert.ok(!system(work, "side").includes("你是名册上的 Bot"), "旁注不带");
  assert.ok(!system(chat, "main").includes("你是名册上的 Bot"), "普通对谈不带");
  f.botsCache.bots.splice(0);
});
