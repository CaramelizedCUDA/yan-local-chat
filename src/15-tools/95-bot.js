// 言 · 点卯 · 主簿与房长的差遣工具：fleet_* 给名册里管事的位（chief/lead，00-registry.js 的 managerOnly 双闸），
// fleet_scope 扩圈是授权本身，只认主簿（chiefOnly）。房长的圈是扁平两级：scope.botIds 点名、scope.groups 挂组牌，
// 房长立不了房长（spawn_bot 在房长手里强压 worker），也碰不到圈外——圈在每只工具里再验，不靠模型自觉。
// 普通对谈、其它名册位与帮手都拿不到。名册真本在桥接（server/bots.js），页面按 04-bots.js 的镜像认人；
// 会话统一走 SessionDriver 四动词（94-driver.js）：native 走磁盘信箱与叫停。
// taskId + maxReassigns 防环：同一件差反复重派，记在主簿会话的 taskReassigns 账上，到第三回即转人工，不再递——
// 两个 Bot 不该靠来回写信踢皮球。普通进展回报（kind:"progress"）收信那边只登记不叫醒（见 94-driver.js 的 send）。

// 同一件差至多再派几回：超限转人工，由人定夺
const MAX_REASSIGNS = 3;

/** 名册里的一只 Bot：按 id 或名字认 @param {Record<string, any>} args */
function fleetBot(args) {
  const key = String(args.bot || "").trim();
  return allBots().find(bot => bot.id === key || bot.name === key) || null;
}
const fleetGone = key => ({
  ok: false,
  content: t`名册里没有「${key}」——先 fleet_list 点卯核对名字`,
  display: "名册无此人"
});
/** 这只 Bot 挂着的会话（没有会话或会话不在本页册里都如实说） @param {object} bot */
function fleetConversation(bot) {
  const id = String(bot?.activeConversationId || "");
  return id ? { id, c: store.conversations.find(item => item.id === id) || null } : { id: "", c: null };
}
// 接管/放还的对象：名册位挂着的会话，或一段普通会话（按会话 id 或标题认）——
// 接管的本就不必是先立了册的 Bot：普通会话被主簿看上，一样收归名下
/** @param {Record<string, any>} args */
function adoptTarget(args) {
  const bot = fleetBot(args);
  if (bot) return { bot, ...fleetConversation(bot), key: bot.id };
  const key = String(args.bot || "").trim();
  return { bot: null, c: store.conversations.find(item => item.id === key || item.title === key) || null, key };
}

/** 逗号分的名单（中英文逗号都认） @param {any} v */
function parseList(v) {
  return String(v || "")
    .split(/[,，]/)
    .map(item => item.trim())
    .filter(Boolean);
}
/** 这只在不在 caller 的圈里：主簿的圈是整份名册；房长的圈是 scope.botIds 点名的、或组牌（groups）与 scope.groups 有交的。
 *  房长的差遣手只落在 worker/helper 身上：就算主簿误把房长或主簿划进它的圈，圈验也不认——认了扁平两级就破了 @param {object} caller @param {object} bot */
function fleetInScope(caller, bot) {
  if (!caller || !bot) return false;
  if (caller.role === "chief") return true;
  if (caller.role !== "lead") return false;
  if (bot.role === "chief" || bot.role === "lead") return false;
  const scope = caller.scope || {};
  return (scope.botIds || []).includes(bot.id) || (bot.groups || []).some(group => (scope.groups || []).includes(group));
}
/** 越圈的一律回绝：房长差遣圈外，跟它说不通——扩圈得请主簿 fleet_scope 划转 @param {object} caller @param {object} bot */
function fleetScopeBlock(caller, bot) {
  if (fleetInScope(caller, bot)) return null;
  return {
    ok: false,
    content: t`「${bot.id}」不在你的圈内——房长只能差遣 scope 内的名册位，要扩圈请主簿 fleet_scope 划转`,
    display: "越圈"
  };
}

defineTool({
  name: "fleet_list",
  group: "delegate",
  label: t("点卯"),
  managerOnly: true,
  mainOnly: true,
  run: (step, args, ctx) => {
    const caller = botOf(ctx.conversation),
      seen = caller?.role === "chief" ? allBots() : allBots().filter(bot => bot.id === caller?.id || fleetInScope(caller, bot)),
      rows = seen.map(bot => {
      const st = sessionDriver(bot).status(bot.activeConversationId),
        flags = [st.waitingApproval ? t("待你定夺") : "", st.holdingWriteLock ? t("持写锁") : "", st.state]
          .filter(Boolean)
          .join(" / ");
      const ring = bot.role === "lead" ? `｜圈 ${(bot.scope?.botIds || []).length} 名 / ${(bot.scope?.groups || []).length} 组` : "";
      return `${bot.id}｜${bot.name}｜${bot.role}｜写 ${bot.writePolicy}｜${flags}${ring}`;
    });
    return {
      ok: true,
      content: rows.length ? rows.join("\n") : "名册是空的——先 spawn_bot 立册",
      display: `${rows.length} 只`
    };
  }
});
defineTool({
  name: "fleet_read",
  group: "delegate",
  label: t("翻阅"),
  managerOnly: true,
  mainOnly: true,
  run: async (step, args, ctx) => {
    const bot = fleetBot(args);
    if (!bot) return fleetGone(args.bot);
    const outOfRing = fleetScopeBlock(botOf(ctx.conversation), bot);
    if (outOfRing) return outOfRing;
    const { id } = fleetConversation(bot);
    if (!id) return { ok: false, content: t`名册里的 ${bot.id} 还没挂会话`, display: "无会话" };
    const trace = await sessionDriver(bot).readTrace(id, {
      tail: Math.max(1, Math.min(50, Number(args.tail) || 20)),
      chars: Math.max(200, Math.min(8000, Number(args.chars) || 4000))
    });
    return { ok: !!trace.found, content: JSON.stringify(trace, null, 1), display: trace.found ? "行迹交回" : "会话认不得" };
  }
});
defineTool({
  name: "fleet_send",
  group: "delegate",
  label: t("寄信"),
  botOnly: true,
  mainOnly: true,
  sideEffect: true,
  run: async (step, args, ctx) => {
    const bot = fleetBot(args);
    if (!bot) return fleetGone(args.bot);
    // 编制是枢纽不是 mesh：主簿可寄任何名册位；房长寄自己圈内的或向上寄主簿；worker/helper 向上寄主簿或房长——
    // 平级相交、越圈向下都会踢成来回的皮球；回信照来信信封上的寄件与差事编号写便是
    const caller = botOf(ctx.conversation);
    if (!caller) return { ok: false, content: t`这段对话不在名册上，寄不了信`, display: "非名册位" };
    if (caller.role !== "chief") {
      const upward = bot.role === "chief" || ((caller.role === "worker" || caller.role === "helper") && bot.role === "lead"),
        dispatch = caller.role === "lead" && fleetInScope(caller, bot);
      if (!upward && !dispatch)
        return {
          ok: false,
          content:
            caller.role === "lead"
              ? t`名册里的 ${caller.id}（lead）只能向主簿（chief）或自己圈内的名册位寄信——「${bot.id}」不在圈内`
              : t`名册里的 ${caller.id}（${caller.role}）只能向主簿（chief）或房长（lead）寄信——「${bot.id}」是 ${bot.role}。回差照来信信封上的寄件写`,
          display: "越级寄信"
        };
    }
    const { id } = fleetConversation(bot);
    if (!id) return { ok: false, content: t`名册里的 ${bot.id} 还没挂会话`, display: "无会话" };
    const message = String(args.message || "").trim();
    if (!message) return { ok: false, content: "要传的话是空的", display: "空令" };
    const taskId = String(args.taskId || "").trim();
    // 任务身份必须有（规范 §4.3）：没有 taskId 的差防环账记不上，信箱那头也会拒收——
    // 一两句的问询也算一件差，给个编号便是
    if (!taskId)
      return {
        ok: false,
        content: t`缺 taskId：每条跨 Bot 指令都要挂差事编号。同一件差的来回用同一个号，重派到第 ${MAX_REASSIGNS} 回即转人工；无关的新差另起新号`,
        display: "缺差事编号"
      };
    let reassignCount = 0;
    // 进展回报不是再派：不占防环额度——同一差事下的进展流水不该把正经差遣的账掏空（但 taskId 照挂，信箱那头认号）
    if (String(args.kind || "") !== "progress") {
      // 防环账记在主簿自己的会话上：同一件差再派一回计一次，到限转人工——不递、也不许换名再发
      const book = (ctx.conversation.taskReassigns ||= {});
      reassignCount = Number(book[taskId]) || 0;
      if (reassignCount >= MAX_REASSIGNS) {
        notifyDesktop(ctx.conversation, t`差事「${taskId}」重派 ${reassignCount} 回未成，已转人工`);
        step.result = t("转人工");
        return {
          ok: false,
          content: t`差事「${taskId}」已重派 ${reassignCount} 回仍未成（上限 ${MAX_REASSIGNS}），这封信没有递出。请向用户回报由人定夺——换个 taskId 再派也算踢皮球。`,
          display: "转人工"
        };
      }
      book[taskId] = reassignCount + 1;
      markDirty(ctx.conversation.id);
    }
    const res = await sessionDriver(bot).send(id, message, {
      from: botOf(ctx.conversation)?.id || "",
      taskId,
      correlationId: String(args.correlationId || ""),
      kind: String(args.kind || ""),
      reassignCount,
      bot: bot.id
    });
    step.title = `${bot.name || bot.id} · ${message.split("\n").find(Boolean)?.slice(0, 60) || ""}`;
    return {
      ok: !!res?.posted,
      content: res?.posted ? t`已投递（${res.id}）` : res?.dup ? t`同一封信已在途中，不重复投递（${res.id}）` : t`投递失败：${JSON.stringify(res)}`,
      display: res?.posted ? "已递" : res?.dup ? "重复不递" : "递不出去"
    };
  }
});
defineTool({
  name: "fleet_stop",
  group: "delegate",
  label: t("叫停"),
  managerOnly: true,
  mainOnly: true,
  sideEffect: true,
  run: async (step, args, ctx) => {
    const bot = fleetBot(args);
    if (!bot) return fleetGone(args.bot);
    const outOfRing = fleetScopeBlock(botOf(ctx.conversation), bot);
    if (outOfRing) return outOfRing;
    const { id } = fleetConversation(bot);
    if (!id) return { ok: false, content: t`名册里的 ${bot.id} 还没挂会话`, display: "无会话" };
    const byUser = args.byUser === true;
    await sessionDriver(bot).halt(id, { byUser });
    step.title = bot.name || bot.id;
    return {
      ok: true,
      content: byUser ? t`已按用户亲手叫停记下 ${bot.id} 的会话：来信只登记，直到用户再发话` : t`已刹住 ${bot.id} 的会话（主簿之令，不打用户锁）`,
      display: "已叫停"
    };
  }
});
defineTool({
  name: "fleet_adopt",
  group: "delegate",
  label: t("接管"),
  managerOnly: true,
  mainOnly: true,
  sideEffect: true,
  run: (step, args, ctx) => {
    const { bot, c, key } = adoptTarget(args);
    if (!c)
      return {
        ok: false,
        content: t`「${key}」既不是名册位，也认不出是哪段会话——fleet_list 点卯核对名字，或报会话编号`,
        display: "认不得"
      };
    // 接管普通会话是把圈外的资产收归名下，这手只有主簿有；房长只能接管圈内名册位挂着的会话
    const callerBot = botOf(ctx.conversation);
    if (callerBot?.role !== "chief") {
      if (!bot) return { ok: false, content: t`接管普通会话只认主簿——房长只能接管圈内名册位挂着的会话`, display: "越权" };
      const outOfRing = fleetScopeBlock(callerBot, bot);
      if (outOfRing) return outOfRing;
    }
    const caller = callerBot?.id || "",
      name = bot ? bot.name || bot.id : c.title || c.id;
    c.adoptedBy = caller;
    markDirty(c.id);
    saveStore();
    step.title = name;
    return {
      ok: true,
      content: t`已接管「${name}」的会话${caller ? `（记 ${caller} 名下）` : ""}：此后它的来信只登记不开工，fleet_release 放还为止`,
      display: "已接管"
    };
  }
});
defineTool({
  name: "fleet_release",
  group: "delegate",
  label: t("放还"),
  managerOnly: true,
  mainOnly: true,
  sideEffect: true,
  run: (step, args, ctx) => {
    const { bot, c, key } = adoptTarget(args);
    if (!c)
      return {
        ok: false,
        content: t`「${key}」既不是名册位，也认不出是哪段会话——fleet_list 点卯核对名字，或报会话编号`,
        display: "认不得"
      };
    const callerBot = botOf(ctx.conversation);
    if (callerBot?.role !== "chief") {
      if (!bot) return { ok: false, content: t`放还普通会话只认主簿——房长只能放还圈内名册位挂着的会话`, display: "越权" };
      const outOfRing = fleetScopeBlock(callerBot, bot);
      if (outOfRing) return outOfRing;
    }
    const had = c.adoptedBy,
      name = bot ? bot.name || bot.id : c.title || c.id;
    delete c.adoptedBy;
    markDirty(c.id);
    saveStore();
    step.title = name;
    return {
      ok: true,
      content: had ? t`已放还「${name}」的会话（原记 ${had} 名下）：恢复自治，来信照常开工` : t`「${name}」的会话本就不在接管中`,
      display: "已放还"
    };
  }
});
defineTool({
  name: "spawn_bot",
  group: "delegate",
  label: t("立册"),
  managerOnly: true,
  mainOnly: true,
  sideEffect: true,
  run: async (step, args, ctx) => {
    const id = String(args.id || "").trim() || `bot-${uid().slice(0, 8)}`;
    if (allBots().some(bot => bot.id === id)) return { ok: false, content: t`名册里已有「${id}」`, display: "重号" };
    // 扁平两级：主簿可立 worker/helper/lead；房长立册强压 worker，且新册自动记进自己圈里（不然立完就管不着）。
    // 主簿（chief）永远立不出来——头一只由用户在点卯面板亲手立，其后也没有「立主簿」这条工具路
    const caller = botOf(ctx.conversation),
      wantRole = String(args.role || "worker").trim();
    if (wantRole === "chief") return { ok: false, content: t`spawn_bot 立不了主簿——主簿由用户在点卯面板亲手立`, display: "立不了主簿" };
    if (!["worker", "helper", "lead"].includes(wantRole))
      return { ok: false, content: t`role 只认 worker / helper / lead——「${wantRole}」不识别`, display: "role 不识别" };
    if (caller?.role === "lead" && wantRole !== "worker")
      return { ok: false, content: t`房长立不了 ${wantRole}——扁平两级，房长手里只能出 worker`, display: "越级立册" };
    const role = wantRole,
      groups = parseList(args.groups),
      // 立房长才带圈：scopeBotIds/scopeGroups 由主簿在立册时划定，事后划转走 fleet_scope
      scope =
        role === "lead" && caller?.role === "chief"
          ? { groups: parseList(args.scopeGroups), botIds: parseList(args.scopeBotIds) }
          : { groups: [], botIds: [] };
    // 给它一段会话：名册位与会话同落，spawn 完即可 fleet_send 传令
    const profile = profiles().find(item => item.id === String(args.profileId || "")) || profiles()[0],
      c = {
        id: uid(),
        title: String(args.name || id),
        forks: [],
        threads: [],
        createdAt: now(),
        updatedAt: now(),
        profileId: profile?.id || "",
        messages: [],
        workdir: String(args.workRoot || ""),
        presetId: "",
        groupId: "",
        commandPolicy: normalizeCommandPolicy(store.settings.commandPolicyDefault),
        reasoning: normalizeReasoning(profile?.reasoning)
      };
    store.conversations.unshift(c);
    markDirty(c.id);
    saveStore();
    const entry = {
      id,
      name: String(args.name || id),
      driver: "native",
      instructions: String(args.instructions || ""),
      profileId: c.profileId,
      activeConversationId: c.id,
      memoryRef: `bots/${id}/memory.md`,
      identity: { gitName: "", gitEmail: "" },
      writePolicy: String(args.writePolicy || "serialized"),
      browserPolicy: "none",
      workRoot: c.workdir,
      capabilities: [],
      status: "active",
      role,
      groups,
      scope
    };
    // 房长立的册入房长的圈：连同 caller 自己那一项一起写回（saveBots 整份校验落盘）
    const roster = allBots().map(bot =>
      caller?.role === "lead" && bot.id === caller.id
        ? { ...bot, scope: { groups: bot.scope?.groups || [], botIds: [...new Set([...(bot.scope?.botIds || []), id])] } }
        : bot
    );
    await saveBots([...roster, entry], ctx.signal);
    // 立册就把工作目录备好：指定的 workRoot（或往后 Rotation 沿用的）不会在首次工具时自动出现——
    // 书吏的第一件工具常常是 fleet_send 投邮，不经文件工具的 prepare 路；目录不在，守把每件读写都拦死
    let prepareWarning = "";
    if (c.workdir) {
      const prepared = await bridge("/api/work/prepare", { workdir: c.workdir }, ctx.signal).catch(error => ({ error }));
      if (prepared?.error) prepareWarning = t`

注意：工作目录没备起来（${String(prepared.error.message || prepared.error)}），它读写文件前需要先有人把目录建出。`;
    }
    step.title = entry.name;
    return {
      ok: true,
      content: t`已立册 ${id}（会话 ${c.id}）：${role} / 写 ${entry.writePolicy} / 浏览器 none${groups.length ? ` / 组牌 ${groups.join("、")}` : ""}${role === "lead" ? ` / 圈 ${scope.botIds.length} 名 ${scope.groups.length} 组` : ""}${prepareWarning}`,
      display: "已立册"
    };
  }
});
defineTool({
  name: "fleet_scope",
  group: "delegate",
  label: t("划转"),
  chiefOnly: true,
  mainOnly: true,
  sideEffect: true,
  run: async (step, args, ctx) => {
    // 扩圈是授权本身：只认主簿。房长碰不到这把刀——能给自己扩圈，扁平两级就破了
    const bot = fleetBot(args);
    if (!bot) return fleetGone(args.bot);
    const scope = { botIds: parseList(args.botIds), groups: parseList(args.groups) };
    await saveBots(allBots().map(item => (item.id === bot.id ? { ...item, scope } : item)), ctx.signal);
    step.title = bot.name || bot.id;
    return {
      ok: true,
      content: t`已把 ${bot.id} 的圈划定为：${scope.botIds.length ? `名册 ${scope.botIds.join("、")}` : "无点名"}${scope.groups.length ? `，组牌 ${scope.groups.join("、")}` : ""}（整圈替换，原来的一并不留）`,
      display: "已划转"
    };
  }
});
defineTool({
  name: "fleet_rotate",
  group: "delegate",
  label: t("换段"),
  managerOnly: true,
  mainOnly: true,
  sideEffect: true,
  run: async (step, args, ctx) => {
    // 换段：会话长了、事办了一程，给名册位新起一段会话接棒——旧段归档留存（还在对话册里，可翻可删）。
    // 记事（memoryRef）、来信、到点定时都跟着名册编号走，换段即自动路由到新段，经验与职事不断档。
    // 趁它闲着换：正在作答、还有信在途时换，那一答与那几封仍落在旧段收尾
    const bot = fleetBot(args);
    if (!bot) return fleetGone(args.bot);
    const outOfRing = fleetScopeBlock(botOf(ctx.conversation), bot);
    if (outOfRing) return outOfRing;
    const { c: old } = fleetConversation(bot),
      profile = profiles().find(item => item.id === (old?.profileId || bot.profileId)) || profiles()[0],
      c = {
        id: uid(),
        title: bot.name || bot.id,
        forks: [],
        threads: [],
        createdAt: now(),
        updatedAt: now(),
        profileId: old?.profileId || bot.profileId || profile?.id || "",
        messages: [],
        workdir: old?.workdir ?? bot.workRoot ?? "",
        presetId: old?.presetId || "",
        groupId: old?.groupId || "",
        commandPolicy: old?.commandPolicy || normalizeCommandPolicy(store.settings.commandPolicyDefault),
        reasoning: old?.reasoning ?? normalizeReasoning(profile?.reasoning),
        // 用户亲手叫停的锁跟着名册位走：换段不是放行——用户在新段开口才算（10-send.js 开口即解）。
        // 接管记名与重派账同理：它们约束的是这只 Bot 的差事，不是哪一段会话——换段不是清零
        ...(old?.userHalted ? { userHalted: true } : {}),
        ...(old?.adoptedBy ? { adoptedBy: old.adoptedBy } : {}),
        ...(old?.taskReassigns ? { taskReassigns: { ...old.taskReassigns } } : {})
      };
    store.conversations.unshift(c);
    markDirty(c.id);
    saveStore();
    // 先落新段、再发名册：名册指针先于会话落盘到位的话，这一空窗里到点的约照名册路由过来，
    // 桥接查不到新段会把周期约当「对话已删」退掉（见 server/timers.js 的发射验存）——顺序反过来就没事
    await flushImportedConversations([c.id]);
    // 旧段编号记进名册的 priorConversationIds：它收尾那一程仍旧是这只 Bot 在做——写护栏、游目闸、
    // 向上回报的路都照着名册这份真本认（桥接的 MCP 闸也查它），不是换段就半路卸甲
    await saveBots(
      allBots().map(item =>
        item.id === bot.id
          ? {
              ...item,
              activeConversationId: c.id,
              priorConversationIds: old
                ? [...new Set([...(item.priorConversationIds || []), old.id])].slice(-16)
                : item.priorConversationIds || []
            }
          : item
      ),
      ctx.signal
    );
    step.title = bot.name || bot.id;
    return {
      ok: true,
      content: old
        ? t`已换段：${bot.id} 的新会话是 ${c.id}，旧段 ${old.id} 归档留存——记事、来信与到点定时都自动跟到新段`
        : t`已换段：${bot.id} 的新会话是 ${c.id}（此前没挂会话）`,
      display: "已换段"
    };
  }
});
