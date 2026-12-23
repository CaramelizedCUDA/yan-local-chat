// 言 · 名册：页面侧的 bots.json 镜像与按会话认 Bot——工具过滤（00-registry.js）与桥接写护栏（workScope 带 bot 编号）都据此查档位。
// 真本在桥接（server/bots.js）：这里只缓存。启动时重读一遍；fleet 工具写完名册、点卯面板开窗时都会再重读。
const botsCache = { bots: [], updatedAt: 0, loaded: false };
// 名册位各自记事的页面镜像：按 bot 编号存 { content, updatedAt }。记事真本在存储根的 memoryRef 文件里，
// 跟着 Bot 走不跟会话——换段（activeConversationId 换去新会话）后新会话照读同一份，经验不断。
// 系统提示同步取用（50-prompt.js），刷新全走异步：启动/名册写回时的 syncBots、recollect 写后
const botMemoryCache = new Map();
/** 这只 Bot 此刻镜像里的记事（没读过或没有即空串） @param {string} botId */
function botMemoryOf(botId) {
  return String(botMemoryCache.get(botId)?.content || "");
}
/** 重读一只 Bot 的记事进镜像；写回后的 updatedAt 也走这里对齐 @param {string} botId */
async function syncBotMemory(botId, signal) {
  const data = await storeBridge("/api/bots/memory", { id: botId }, signal).catch(() => null);
  if (!data) return botMemoryCache.get(botId) || null;
  const entry = { content: String(data.content || ""), updatedAt: Number(data.updatedAt) || 0 };
  botMemoryCache.set(botId, entry);
  return entry;
}
/** 只重读名册本身（不带记事镜像）：管事的差遣执行前对齐授权用——轻，一回桥接调用 */
async function syncRoster(signal) {
  const data = await storeBridge("/api/bots/load", {}, signal).catch(() => null);
  if (data?.bots) {
    botsCache.bots = data.bots;
    botsCache.updatedAt = Number(data.updatedAt) || 0;
  }
  botsCache.loaded = true;
  return botsCache.bots;
}
/** 重读名册；桥接不在线（纯阅读等）时保留旧值，只标 loaded。顺路把各只的记事镜像刷一遍——
 *  名册位的系统提示带自己的记事，换段继承靠它 */
async function syncBots(signal) {
  const bots = await syncRoster(signal);
  const ids = new Set(bots.map(bot => bot.id));
  for (const key of [...botMemoryCache.keys()]) if (!ids.has(key)) botMemoryCache.delete(key);
  for (const bot of bots) void syncBotMemory(bot.id, signal);
  // 侧栏的「卯」组照名册归属成形：名册到位、写回、除名后都重画一遍（轻量 syncRoster 不动它——那是验权用的）
  if (typeof renderHistory === "function" && $("#history")) renderHistory();
  // 开页恢复的正是一段名册位会话时，首画常赶在名册回来前：到位后把头卡补上，别让信息台入口凭空缺席
  if (typeof renderBotHead === "function" && typeof currentConversation === "function" && view === "chat") renderBotHead(currentConversation());
  // 首画可能早于名册，补上信件两端的名字和印记。
  if (typeof document !== "undefined") {
    for (const el of document.querySelectorAll("[data-letter-peer]")) {
      const peer = el.getAttribute("data-letter-peer");
      el.innerHTML = letterIdentity(peer);
    }
  }
  return bots;
}
function allBots() {
  return botsCache.bots;
}
/** 这段对话是谁的：名册里 activeConversationId 指到它的那只 Bot；普通对谈没有名册位。
 *  换段退下的旧段照名册的 priorConversationIds 认：它收尾那一程仍旧是这只 Bot 在做——
 *  写护栏、游目闸、向上回报都不能半路卸掉。除名（名册上没了）即回到普通对谈 */
function botOf(conversation) {
  const id = conversation?.id;
  return botsCache.bots.find(bot => bot.activeConversationId === id || (bot.priorConversationIds || []).includes(id)) || null;
}
/** 写名册：整份交回 normalizeBot 校验，带 base 时间戳防别处的写被盖掉；写完把缓存换新 */
async function saveBots(bots, signal) {
  const data = await storeBridge("/api/bots/save", { bots, base: botsCache.updatedAt }, signal);
  await syncBots(signal);
  return data;
}
// 名册写护栏的页面侧一层：toolDefinitions 先按档位不给（模型看不见），这里是它照名字硬调的兜底——
// 帮手与主模型共用 runTool，同一道闸。readonly：写文件的工具与写型指令都拦；chiefOnly 只认主簿。
/** @param {Tool} tool @param {Record<string, any>} args @param {Conversation} conversation */
function botToolBlock(tool, args, conversation) {
  const bot = botOf(conversation);
  // 名册位专属：普通对谈不在名册，offer 闸之外这里再拦一道（镜像空窗、跨页陈旧都绕不过）
  if (!bot) return tool?.botOnly ? t`${tool.name} 只有名册上的 Bot 能用——这段对话不在名册上` : null;
  if (tool.chiefOnly && bot.role !== "chief") return t`名册里的 ${bot.id} 不是主簿（chief），用不了 ${tool.name}`;
  if (tool.managerOnly && bot.role !== "chief" && bot.role !== "lead") return t`名册里的 ${bot.id} 不是管事的位（chief/lead），用不了 ${tool.name}`;
  if (bot.browserPolicy === "none" && tool.usesBrowser) return t`名册里的 ${bot.id} 的 browserPolicy 是 none，不许动浏览器`;
  // run_command 的 writes 恒真（能不能写看参数）：只读档只拦非只读的那类指令，只读的照样放行
  const writes = tool.name === "run_command" ? !isReadOnlyCommand(args.command) : tool.writes;
  if (String(bot.writePolicy) === "readonly" && writes)
    return t`名册里的 ${bot.id} 是只读档位，写文件与写型指令都拦下了`;
  return null;
}
