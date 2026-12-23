// 言 · 对话引擎 · 信：帮手的回报、后台指令结束和定时到点的消息，寄给该醒的那一个——正作答就进它的收件口、在回合边界递上，
// 没在作答就另起一答，帮手睡着就叫醒它，主答断着就先记在对话上、续上时递。帮手与候共用 mailReport 寄送
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// 帮手的回报（后台指令结束与定时到点也走这里）：这段对话正在作答（模型布置完还在干别的），就进那一答的收件口，
// 在回合边界递上，行迹里它到达的那一刻落一小步「回报」（与补言同样大小，递到打勾）；
// 没在作答（主答只剩等待时已收尾），同一刻到的几份攒成一问另起一答——回报作这一问，两答之间是一道细线（见 relayHtml），不是用户的话。
// relay 是那一项的画法（谁回来了），不给就按帮手画
/** @type {Map<string, Array<{ report: string, step: Step, profile: Profile|null, relay?: any }>>} */
const mailbags = new Map();
// 挂这一项的步骤还在眼前这一条路上吗（按 id 认：别处写过这段，store 里已换了对象，旧闭包仍指向同一步）。
// 撤约在途或已撤的定时不往本页送，即使人又切回旧版。
/** @param {Conversation} conversation @param {string} [stepId] */
function stepInPath(conversation, stepId, timer = false) {
  if (!stepId) return !timer;
  if (timer && timerRetiring(conversation.id, stepId)) return false;
  return conversation.messages.some(message =>
    allSteps(message).some(step => step.id === stepId && (!timer || step.timer?.state !== "stopped"))
  );
}
/** @param {Conversation} conversation */
function mailReport(conversation, item) {
  // 对象会换：别处写过这段，catchUpConversation 把 store 里的换成了新对象，而帮手、后台指令的闭包还攥着旧的那一个。
  // 按 id 取当前的那一份；真删了（找不到）就照手里这份往下走，写下的没人再读，也就到头了
  const live = store.conversations.find(c => c.id === conversation.id);
  conversation = live || conversation;
  // 帮手开的后台指令，结束时叫醒的是帮手自己（见 mailHelper），不是主对话
  if (item.step?.scope) return void mailHelper(conversation, item.step.scope, item);
  // 挂它的那一步已不在眼前这一条路上（切了版本、重答把那一答换下）：结果是另一版的，不往这一版里送。
  // 这一段已不在 store 里（删了、目录正重读）时不比——没有「眼前这一条路」可比，照旧寄给手里这份。
  // 名册位的到点约真换路（relay.rerouted）才免锚步：换段后新段本就没有那一步，步不在不挡——
  // 约跟着 Bot 走；同段未换路的约（relay.bot 在但 rerouted 不在）换版被利用的口子不开，步在照查
  if (live && (item.step?.id || !item.relay?.bot || !item.relay?.rerouted) && !stepInPath(live, item.step?.id, item.relay?.kind === "timer")) return;
  const job = requestJob(conversation.id);
  const bag = mailbags.get(conversation.id);
  const delivery = item.relay?.delivery;
  if (
    delivery &&
    (timerReportSeen(conversation, delivery, true) ||
      job?.queue?.some(queued => queued.relay?.delivery === delivery) ||
      bag?.some(queued => queued.relay?.delivery === delivery))
  )
    return;
  if (job) return void deliverInline(conversation, job, item);
  if (bag) return void bag.push(item);
  // 回报的收件袋归它入袋时的存储根。换根时同 id 也可能是另一份对话；迟到的回调不得拿走新根的袋。
  const scope = bootstrap.store,
    items = [item];
  mailbags.set(conversation.id, items);
  setTimeout(() => {
    if (bootstrap.store !== scope || mailbags.get(conversation.id) !== items) return;
    mailbags.delete(conversation.id);
    wakeWithReports(conversation, items, scope);
  }, 0);
}
/** @returns {Relay} */
function relayOf({ step, relay }) {
  return relay || { step: step.id, title: String(step.title || ""), ok: step.status === "done" };
}
// 回来的是谁：细线、行迹里的那一小步、导出都照它写。seal 是那一方印；gist 是名后淡墨的一句（候迟了多久）
/** @param {Relay} relay @returns {{ seal: string, name: string, gist: string }} */
function relayLabel(relay) {
  if (relay.kind === "timer")
    return { seal: t("候"), name: t`候「${relay.title}」到点`, gist: relay.late ? t`迟 ${spanText(relay.late)}` : "" };
  if (relay.kind === "bg")
    return { seal: t("候"), name: bgEndedText(relay) + (relay.ok || relay.lost ? "" : t` · 退出码 ${relay.exitCode ?? "?"}`), gist: "" };
  if (relay.kind === "mail") return { seal: t("信"), name: relay.title ? t`信「${relay.title}」` : t("来信"), gist: "" };
  return { seal: t("遣"), name: t`帮手「${relay.title}」${relay.ok ? t("回报") : t("未完成")}`, gist: "" };
}
// 文本转写（导出、翻旧谈、撮要）里这条回报叫什么：只说它是哪一类，不带任务名——正文在消息里，
// 页面上另有细线点名。这几条消息的角色都是 user，但说的不是用户的话，转写里不能标成「用户」。
/** @param {Relay} relay */
function relayClassText(relay) {
  if (relay.kind === "timer") return t("候到点");
  if (relay.kind === "bg") return t("后台回报");
  if (relay.kind === "mail") return t("来信");
  return t("帮手回报");
}
// 一条消息在一段转写里挂什么头：回报按它各自的身份标，其余照角色
/** @param {Message} message */
function transcriptRoleName(message) {
  if (message.role === "user" && !isHumanQuestion(message)) return [...new Set(message.relay.map(relayClassText))].join(" · ");
  return message.role === "user" ? t("用户") : t("助手");
}
// 收信的那一个（主答的消息，或帮手的 sub）在自己的时间线末落一小步「回报」，递上后打勾；回这一步
/** @param {{ content: string, reasoning?: string, steps?: Step[] }} owner @returns {Step} */
function postRelayNote(owner, item) {
  const relay = relayOf(item);
  /** @type {Step} */
  const note = {
    id: `relay_${uid().slice(0, 8)}`,
    name: "relay_note",
    arguments: "{}",
    status: "running",
    title: relay.title,
    relay,
    at: owner.content.length,
    atSeq: nextStepAtSeq(owner),
    rat: String(owner.reasoning || "").length
  };
  (owner.steps ||= []).push(note);
  return note;
}
// 作答途中到的：行迹里落一步「回报」，递上后打勾（deliverSupplements 按 note 打勾）；这一答没来得及递就收尾了，
// settleSupplements 撤下这一步再寄；按「止」时未递的帮手回报不再唤醒主答，后台与定时照常寄。
/** @param {Conversation} conversation */
function deliverInline(conversation, job, item) {
  const host = conversation.messages.find(message => message.id === job.assistantId);
  if (host) {
    item = { ...item, note: postRelayNote(host, item) };
    refreshSteps(host);
  }
  job.queue.push(item);
}
// 寄给帮手的（它自己开的后台指令结束了）：与寄给主答同一个样子——它自己的时间线里落一小步「回报」，信进它的收件口，
// 正做着就在回合边界递上，睡着就叫醒它。它已收工（做完、叫停、页面刷新过），信就不送了，那一步的签照旧改成已结束
/** @param {Conversation} conversation @param {string} scope 帮手的 sub.id */
function mailHelper(conversation, scope, item) {
  const box = (crews.get(conversation.id) || []).find(entry => entry.sub.id === scope);
  if (!box) return;
  // 同一份回报可能从开页续递与手动续上两条路都来：收件口里排着的按投递号只留一份
  const delivery = item.relay?.delivery;
  if (delivery && box.queue.some(queued => queued.relay?.delivery === delivery)) return;
  box.queue.push({ ...item, note: postRelayNote(box.sub, item) });
  box.wake?.();
  refreshSteps(box.host);
}
// 睡到有信来（或等的后台都了结了）：不发请求、没有谁醒着；叫停、停止照样打断
function sleepUntilMail(box) {
  const signal = box.controller.signal;
  return new Promise((resolve, reject) => {
    const stop = () => {
      box.wake = null;
      reject(Object.assign(Error("已停止"), { name: "AbortError" }));
    };
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    box.wake = () => {
      box.wake = null;
      signal.removeEventListener("abort", stop);
      resolve(null);
    };
  });
}
// 回报的叫醒堰，按名册分：名册 Bot 的会话里按「止」是按住这只 Bot——一切自动开工（另起一答、断答续写）都停，
// 只记账，等用户回来亲手放；普通对谈里按「止」只杀正在写的那一答，自己挂的定时与后台照醒收尾（老行为，
// 见 reply-mail-lifecycle 的按止测试）。主簿接管着的一律不醒：放还前会话归主簿——这本就不是用户自己挂的活
/** @param {Conversation} conversation */
function reportWakeParked(conversation) {
  return !!conversation.adoptedBy || (!!conversation.userHalted && !!botOf(conversation));
}
/** @param {Conversation} conversation */
async function wakeWithReports(conversation, items, scope = bootstrap.store) {
  if (bootstrap.store !== scope || !items.length || !store.conversations.some(c => c.id === conversation.id)) return;
  // 几处页面同开：照发送的规矩先认领，别处正在这段里作答就等它松手（报到每几秒一回，见 syncLeases）再来。
  // 等过之后按 id 重找：别处写过的，这边读回来已换了一个对象。这段或相交的目录正退回的也等它退完（认领之后再看，等的工夫里可能点了退回）
  if (!requestJob(conversation.id) && (remoteBusy.has(conversation.id) || !(await claimTurn(conversation, { quiet: true })))) {
    if (bootstrap.store !== scope) return;
    return void setTimeout(() => {
      if (bootstrap.store !== scope) return;
      const fresh = store.conversations.find(c => c.id === conversation.id);
      if (fresh) void wakeWithReports(fresh, items, scope);
    }, 5000);
  }
  // 同根内对象换代照旧按 id 重找；换根后即使复制来的对话与步骤 id 一样，也不是同一个投递地址。
  if (bootstrap.store !== scope) return;
  const live = store.conversations.find(c => c.id === conversation.id);
  if (!live) return;
  conversation = live;
  // 等认领时也能切版本：逐份重验来源，共用前文里挂的候仍照常递。
  const seenDeliveries = new Set();
  items = items.filter(item => {
    const delivery = item.relay?.delivery;
    // 名册位的到点约真换路（relay.rerouted，桥接发射时比对投递目标与发约段）才免锚步——
    // 同段的约换版被利用的口子不开；约跟着 Bot 走，步在才照查
    if ((item.step?.id || !item.relay?.bot || !item.relay?.rerouted) && !stepInPath(conversation, item.step?.id, item.relay?.kind === "timer")) return false;
    if (!delivery) return true;
    if (
      seenDeliveries.has(delivery) ||
      timerReportSeen(conversation, delivery, true) ||
      requestJob(conversation.id)?.queue?.some(queued => queued.relay?.delivery === delivery)
    )
      return false;
    seenDeliveries.add(delivery);
    return true;
  });
  if (!items.length) return;
  // 攒着的这一会儿里有人开了一答（用户发了话、上一答收尾时补言另起了一问）：交给它
  const job = requestJob(conversation.id);
  if (job) return void items.forEach(item => deliverInline(conversation, job, item));
  const profile = profiles().find(p => p.id === items[0].profile?.id) || activeProfile(conversation),
    ready = profile && !quotaBlocked(profile);
  // 上一答断着（断网中断、报错）：另起一答会在断处底下留一截，续上那一答时它就成了残留，主线也从此分成两头。
  // 回报先记在这段对话上（见 takeHeldReports）；中断且模型可用时直接续写，报错或不可用时留给下次开工。
  // 末尾的进展留影（kind:progress 的信只落册不叫醒）不算数：它只是影子，不该盖住前一答的断处——
  // 盖住了，续写就成了另起一答，断着的那一答从此分岔。越过它们找真正压底的一条
  let last = null;
  for (let at = conversation.messages.length - 1; at >= 0; at--) {
    const message = conversation.messages[at];
    if (message.role === "user" && message.mailKind === "progress") continue;
    last = message;
    break;
  }
  if (last?.role === "assistant" && (last.status === "interrupted" || last.status === "error")) {
    (conversation.heldReports ||= []).push(...items.map(item => ({ report: item.report, relay: relayOf(item) })));
    markDirty(conversation.id);
    saveStore();
    // 叫停/接管的能不能自动续写，照名册分堰（见 reportWakeParked）；回报照记账，等下次开工
    if (last.status === "interrupted" && ready && !reportWakeParked(conversation))
      void resumeAnswer(conversation, last, profile, { auto: true });
    return;
  }
  /** @type {Message} */
  const user = {
    id: uid(),
    role: "user",
    content: items
      .map(item => item.report)
      .filter(Boolean)
      .join("\n\n"),
    timestamp: now(),
    relay: items.map(relayOf)
  };
  // 停摆与断答续写同一把尺（见 reportWakeParked）：名册 Bot 的会话里按停一切全拦，普通对谈照老行为醒
  const parked = reportWakeParked(conversation);
  if (ready && !parked) return void startTurn(conversation, user, profile, { follow: false });
  // 叫停/接管/没有可用的模型或余墨已尽：回报先记下，等用户回来或换了模型再问
  conversation.messages.push(user);
  conversation.updatedAt = now();
  markDirty(conversation.id);
  saveStore();
  if (currentId === conversation.id && view === "chat") renderConversation();
  else renderHistory();
  if (parked) toast(t("已叫停，帮手的回报先记下了"));
  else toast(profile ? t("余墨已尽，帮手的回报先记下了") : t("没有可用的模型，帮手的回报先记下了"));
}
// 断着时记下的回报交给开工的这一答：行迹里落一步「回报」，随后当即递上。派它的那一步已不在眼前这条路上的（重答把那一答收成了版本）不递，
// 免得张冠李戴。返回交出去的几项，这一答一个字没等到就又断了，原样还回去
/** @param {Conversation} conversation @returns {Array<{ report: string, relay: any, note?: Step }>} */
function takeHeldReports(conversation, job) {
  const held = conversation.heldReports || [];
  delete conversation.heldReports;
  const onPath = new Set(conversation.messages.flatMap(message => (message.steps || []).map(step => step.id)));
  return held
    .filter(item => {
      if (item.relay.kind !== "timer") return onPath.has(item.relay.step);
      // 名册位的到点约真换路（relay.rerouted）才免锚步照递——与 mailReport、wakeWithReports 同尺
      if (!item.relay.step && item.relay.bot && item.relay.rerouted) return true;
      return stepInPath(conversation, item.relay.step, true);
    })
    .map(item => {
      deliverInline(conversation, job, item);
      return job.queue.at(-1);
    });
}
/** @param {Conversation} conversation @param {Message} host */
function returnHeldReports(conversation, host, taken, job) {
  if (!taken.length) return;
  // 若递送途中被止，这几份还在收件口；已还到暂存处的不能在收尾时再寄一遍。
  const restored = new Set(taken);
  job.queue = job.queue.filter(item => !restored.has(item));
  const notes = new Set(taken.map(item => item.note?.id));
  host.steps = (host.steps || []).filter(step => !notes.has(step.id));
  if (!host.steps.length) delete host.steps;
  conversation.heldReports = [...taken.map(({ report, relay }) => ({ report, relay })), ...(conversation.heldReports || [])];
}
// 续写一答时，它底下只有回报另起、又没写出东西就断了或停了的几答（断网时帮手回报的常见残留）：收回来，回报交给续上的这一答
// 一条尾巴能不能折：回报另起的空问、正文与思绪都没写出且无步骤的空答可折。
// 信不是「为叫醒而起的回报」：它是收下的指令，得留在册。当空回报折掉，凭据正文会一起丢（mail 细线不算空）
/** @param {Message} m */
function isRelayTailEmpty(m) {
  return m.role === "user"
    ? !!m.relay?.length && !m.relay.some(relay => relay?.kind === "mail")
    : m.role === "assistant" &&
        m.status !== "streaming" &&
        !String(m.content || "").trim() &&
        !String(m.reasoning || "").trim() &&
        !m.steps?.length;
}
// 进展留影（kind:progress 的信）不算空回报、也不算正经输入：它只是影子——折掉会丢凭据正文，
// 拿它当边界又会让影子前面的空回报永远归并不了。看透它：留在原地，不挡归并
/** @param {Message} m */
function isProgressShadow(m) {
  return m.role === "user" && m.mailKind === "progress";
}
/** @param {Conversation|null} conversation @param {Message} message */
function resumableRelayTail(conversation, message) {
  const at = conversation?.messages.indexOf(message) ?? -1;
  if (at < 0) return null;
  const tail = conversation.messages.slice(at + 1),
    ids = new Set([message.id, ...tail.map(m => m.id)]);
  if (
    tail.length &&
    (!tail.every(m => isRelayTailEmpty(m) || isProgressShadow(m)) ||
      (conversation.forks || []).some(fork => ids.has(fork.parentId)))
  )
    return null;
  return tail;
}
// Only the current answer (or the empty relay tail that can be folded back) may be
// resumed in place. Later real turns must not silently inherit a rewritten past.
/** @param {Conversation|null} conversation @param {Message} message */
function canResumeAnswer(conversation, message) {
  return (message.status === "interrupted" || message.status === "stopped") && resumableRelayTail(conversation, message) !== null;
}
/** @param {Conversation} conversation @param {Message} message */
function foldRelayTail(conversation, message) {
  const tail = resumableRelayTail(conversation, message);
  if (!tail?.length) return;
  // 只收空回报那些；影子留在原处，次序不动。一尾全是影子的没有可折之物，不动册也不动账
  const removable = tail.filter(m => isRelayTailEmpty(m) && !isProgressShadow(m));
  if (!removable.length) return;
  const removableSet = new Set(removable);
  conversation.messages = [
    ...conversation.messages.slice(0, conversation.messages.indexOf(message) + 1),
    ...tail.filter(m => !removableSet.has(m))
  ];
  const folded = removable
    .filter(m => m.role === "user")
    .flatMap(m => (m.relay || []).map((relay, i) => ({ report: i ? "" : m.content, relay })));
  conversation.heldReports = [...folded, ...(conversation.heldReports || [])];
}
// ---------- 磁盘信箱 ----------
// 桥接那头落在 存储根/mail-queue/ 的信（跨 Bot 指令，见 server/mail.js 与 94-driver.js 的 send）：
// 长等、认领、把指令写成那段对话的一条用户消息，落盘落稳才回执。同一封不重复入册——对话上的 mailSeen
// 记已收的号，认领后写消息前就记上、与消息同一份落盘。没落盘的（桥接断了、只进浏览器暂存）不回执，
// 租期一过再领重来。正在作答的照补言的路子递进这一答；没在作答的起一新答；用户叫停过的只记下不自动开工。
// 等回执的登记簿：哪段对话里哪封信还差一份含凭据的盘照（凭据：消息上的 mailId/mailIds、步骤上的 mailId）
const mailPendingAcks = new Map();
function pendingMailAck(conversationId, mailId) {
  let set = mailPendingAcks.get(conversationId);
  if (!set) mailPendingAcks.set(conversationId, (set = new Set()));
  set.add(mailId);
}
// 同一封信的凭据在不在册：消息上的编号，或行迹里带编号的那一步。落盘的快照、内存里活的都用它查
/** @param {Conversation|object} c @param {Set<string>} [exceptSteps] 这些步骤不算凭据——它们正要并进并问（见 settleSupplements） */
function hasMailRecord(c, mailId, exceptSteps) {
  return everyMessage(c).some(
    m =>
      m.mailId === mailId ||
      (m.mailIds || []).includes(mailId) ||
      (m.steps || []).some(step => step.mailId === mailId && !exceptSteps?.has(step.id))
  );
}
// writeConversation 每真落一份盘照都来这过一遍（见 30-chats.js）：照里找得到编号才回执——
// 回执绑的是实际写盘的那份快照，不是随便哪个在途写任务的着落
/** @param {string} json 落盘的那份快照原文 */
async function mailOnDiskWrite(conversationId, json) {
  const pending = mailPendingAcks.get(conversationId);
  if (!pending?.size) return;
  try {
    const snap = JSON.parse(json);
    for (const mailId of [...pending]) {
      if (!hasMailRecord(snap, mailId)) continue;
      const sent = await storeBridge("/api/mail/ack", { id: mailId, owner: PAGE_ID }).then(() => true, () => false);
      // 桥接够不着就先留着、下一份落盘的再试；服务那头照实回了的（成没成）都销号，租期的说法交给信箱
      if (sent) pending.delete(mailId);
    }
  } catch {}
}
// 开张先扫一回：上一页递到一半没了的（宿主答已止、补言一步还挂在 running）落成正式消息——
// 只记下不自动开工；回过执的副作用指令也不自动重跑，发信方查行迹看得到
function recoverMailOrphans() {
  let touched = false;
  for (const c of store.conversations || [])
    for (const host of c.messages || []) {
      const strays =
        host.status === "streaming"
          ? []
          : // 开张时 settleSteps 先把 running 收成 error（recoverInterruptedMessages 跑在 listenMail 前），
            // 只找 running 会漏掉刚被收的那批——没递到的都算，递到了的才打 done
            (host.steps || []).filter(step => step.name === "user_note" && step.mailId && step.status !== "done");
      if (!strays.length) continue;
      host.steps = host.steps.filter(step => !strays.includes(step));
      if (!host.steps.length) delete host.steps;
      for (const step of strays) {
        // 收尾已把它并成消息、或别的凭据在册的：只撤步骤，不再记一遍
        if (hasMailRecord(c, step.mailId)) continue;
        c.messages.push({
          // id 由编号定：两页各自恢复同一信步，并出来是同 id 两份合一，不是两条
          id: "mailmsg_" + step.mailId,
          role: "user",
          content: String(step.note || ""),
          timestamp: now(),
          mailId: step.mailId,
          relay: [{ kind: "mail", title: String(step.mailFrom || ""), ok: true }]
        });
      }
      c.updatedAt = now();
      markDirty(c.id);
      touched = true;
    }
  if (touched) saveStore();
}
async function listenMail() {
  let skip = [];
  for (;;) {
    const scope = bootstrap.store;
    try {
      recoverMailOrphans();
      const { letters } = await storeBridge("/api/mail/wait", { skip });
      if (bootstrap.store !== scope) continue;
      const list = Array.isArray(letters) ? letters : [],
        // 这段对话这页认不得（别处开的、还没读回）或别处正在答的：先跳过，空手一回后再看
        mine = list.filter(letter => store.conversations.some(c => c.id === letter.to) && !remoteBusy.has(letter.to));
      skip = list.length ? list.filter(item => !mine.includes(item)).map(item => item.id) : [];
      for (const letter of mine) await deliverLetter(letter);
    } catch {
      // 桥接断了一下（重启、睡眠醒来）：稍候再等
      await new Promise(resolve => setTimeout(resolve, 5000));
    } finally {
      if (bootstrap.store !== scope) skip = [];
    }
  }
}
// 信封：冠在正文头一行，寄件、差事、对应编号照信上原值写——收信方回信照抄就有号可挂（规范 §4.3 的
// taskId/correlationId 得见着才能照办）。系统落笔：寄件方正文里编不出、也漏不掉；并问合并多封时各冠各的，归并不丢。
// 进展信标明——它只是留个影，收信方不该拿它当新差。给模型读的 protocol 字，照 tool 结果的惯例不收译文
/** @param {{ from?: string, taskId?: string, correlationId?: string, kind?: string }} letter */
function mailEnvelope(letter) {
  const flat = value => String(value || "").replace(/\s+/g, " ").trim(),
    from = flat(letter.from),
    task = flat(letter.taskId),
    correlation = flat(letter.correlationId);
  const fields = [
    from ? `寄件 ${from}` : "",
    task ? `差事 ${task}` : "",
    correlation ? `对应 ${correlation}` : "",
    letter.kind === "progress" ? "进展" : ""
  ].filter(Boolean);
  return fields.length ? `［信 · ${fields.join(" · ")}］\n` : "";
}
/** @param {{ id: string, to: string, from?: string, payload: string, postedAt?: number, kind?: string }} letter */
async function deliverLetter(letter) {
  const conversation = store.conversations.find(c => c.id === letter.to);
  if (!conversation || runningElsewhere(conversation.id)) return;
  // 打算叫醒的先认领这一问（与发送同一道闸）：认领不上就不领这封信，留给它醒着的那页。
  // 主簿接管着的与纯进展回报的只会登记、不会开工——不必先认领
  if (!requestJob(conversation.id) && !conversation.userHalted && !conversation.adoptedBy && letter.kind !== "progress") {
    const profile = activeProfile(conversation);
    if (profile && !quotaBlocked(profile) && !(await claimTurn(conversation, { quiet: true }))) return;
  }
  const claim = await storeBridge("/api/mail/claim", { id: letter.id, owner: PAGE_ID }).catch(() => null);
  if (!claim?.claimed) return;
  try {
    // 认领的工夫里对话可能整段没了或被别处写过换掉：按 id 取当前这一份
    const live = store.conversations.find(c => c.id === letter.to);
    if (!live) return;
    const seen = (live.mailSeen ||= []),
      known = seen.includes(letter.id),
      // 凭据先于 mailSeen：回过执的残信从簿里淘汰后冒头、老号被挤出 mailSeen 的，册里早有这封信，
      // 只登记不递送——不然同一指令会再开一答、消息入册两回
      recorded = hasMailRecord(live, letter.id);
    if (!known && !recorded) {
      /** @type {Message} */
      const user = {
        // 信的入册 id 由编号定：两页从同一快照各自收信/恢复，并出来是同一个 id 的两份，按 id 合一而非两条
        id: "mailmsg_" + letter.id,
        role: "user",
        content: mailEnvelope(letter) + String(letter.payload || ""),
        timestamp: now(),
        mailId: letter.id,
        mailKind: String(letter.kind || ""),
        relay: [{ kind: "mail", title: String(letter.from || ""), ok: true }]
      };
      // 照补言的路子递进正在作答的这一答——行迹里落一步「补言」，回合边界递上。
      // 编号记在步骤上：这份照落盘就是凭据，没递到前断的（刷新、叫停）靠它找回（见 recoverMailOrphans）
      const supplement = (host, running) => {
        /** @type {Step} */
        const step = {
          id: `note_${uid().slice(0, 8)}`,
          name: "user_note",
          arguments: "{}",
          status: "running",
          title: user.content.split("\n").find(Boolean)?.slice(0, 80) || "",
          note: user.content,
          mailId: letter.id,
          mailFrom: String(letter.from || ""),
          at: host.content.length,
          atSeq: nextStepAtSeq(host),
          rat: String(host.reasoning || "").length
        };
        (running.queue ||= []).push({ user, step, steer: true });
        (host.steps ||= []).push(step);
        refreshSteps(host);
        if (running.reading) watchSteer(running, host);
      };
      const running = requestJob(live.id),
        host = running && live.messages.find(message => message.id === running.assistantId);
      // 进展回报（kind:progress）永不进补言队列：补言会落进正在作答的推理里、回合边界还会再递一回——
      // 进展只是留个影，记下便罢，等它下次醒着自己看（规范 §4.2：不叫醒、不打断）
      if (host?.status === "streaming" && letter.kind !== "progress") supplement(host, running);
      else {
        // 没在作答：模型可用就由这封信开一问（startTurn 会把它写进册）；叫停过的、主簿接管着的、纯进展回报的、
        // 没有可用的模型或余墨已尽的只记下不自动开工——接管的等主簿放还，进展回报留给它下次醒着自己看
        let halted = !!live.userHalted || !!live.adoptedBy;
        // 开工前核磁盘上的真身。两个方向都得认：别页刚接管/叫停的漏不得（绕过主簿），别页已放还的也拦不得
        // （本页旧影还揣着标记就一直吞指令）。本页标记只在一种情形下算数压过磁盘：刚按的停尚在写盘（dirtyChatIds
        // 在账），在途改动磁盘上还没影。没在途写的，本页标记必已落过盘——磁盘上若没有，就是别页更新的写把它
        // 放还了，以磁盘为准、两个方向都更正旧影。磁盘读不动时宁稳：照本页所知办，不错杀
        const inFlight = () => dirtyChatIds.has(live.id);
        if (letter.kind !== "progress" && !(halted && inFlight())) {
          const fresh = await bridge("/api/chats/load", chatLoadQuery(chatsDir(), [live.id]), AbortSignal.timeout(5000)).catch(() => null);
          const disk = fresh?.items?.find(item => item.id === live.id)?.conversation;
          if (disk) {
            if (inFlight()) {
              // 在途：本页所知与磁盘取并集——在途改动还没影，谁也压不过谁，宁稳
              halted = halted || !!disk.userHalted || !!disk.adoptedBy;
            } else {
              halted = !!disk.userHalted || !!disk.adoptedBy;
              // 顺把手里的旧影更正过来，两个方向都算：下一回来信不必再跑这一趟
              if (disk.adoptedBy) live.adoptedBy = disk.adoptedBy;
              else delete live.adoptedBy;
              if (disk.userHalted) live.userHalted = true;
              else delete live.userHalted;
            }
          }
        }
        // 查盘 await 的工夫里局面可能已变：用户亲手按停/主簿接管（内存物件同一份，重读即知）、
        // 这段会话被删了，或这头先手动开了一轮——再开一轮会顶掉那一轮的 job 登记。落子前重估一遍：
        // 已在作答的改走补言，停摆/接管/删掉的只登记
        const runningNow = requestJob(live.id),
          hostNow = runningNow && live.messages.find(message => message.id === runningNow.assistantId),
          gone = !store.conversations.includes(live);
        halted = halted || !!live.userHalted || !!live.adoptedBy;
        if (!gone && hostNow?.status === "streaming" && letter.kind !== "progress") supplement(hostNow, runningNow);
        else {
          const profile = halted || letter.kind === "progress" ? null : activeProfile(live);
          if (!gone && profile && !quotaBlocked(profile) && !runningElsewhere(live.id)) void startTurn(live, user, profile, { follow: false });
          else if (!gone) {
            live.messages.push(user);
            live.updatedAt = now();
          }
        }
        if (currentId === live.id && view === "chat") renderConversation();
        else renderHistory();
      }
    } else if (!recorded) {
      // 收过的信凭据没了（步骤随收尾被撤、号被挤出 mailSeen 之类）：补一条正式消息留下凭据，不重复递送
      live.messages.push({
        id: "mailmsg_" + letter.id,
        role: "user",
        content: mailEnvelope(letter) + String(letter.payload || ""),
        timestamp: now(),
        mailId: letter.id,
        mailKind: String(letter.kind || ""),
        relay: [{ kind: "mail", title: String(letter.from || ""), ok: true }]
      });
      live.updatedAt = now();
      if (currentId === live.id && view === "chat") renderConversation();
      else renderHistory();
    }
    // 头一回见的、凭据在册只登记的，都记进 mailSeen：下次再冒头连查册都省了
    if (!known) {
      seen.push(letter.id);
      if (seen.length > 100) live.mailSeen = seen.slice(-100);
    }
    pendingMailAck(live.id, letter.id);
    markDirty(live.id);
    saveStore();
    // 重领的信正文未变：同指纹的普通写被跳过、照里没有这封信，回执就永远等不来。强制写一回才有着落。
    // 回执只认盘照：writeConversation 真落盘时会调 mailOnDiskWrite 对快照找凭据——在浏览器暂存、
    // 被别页顶掉、照里没有这封信的都不算收到，租期过了别页（或刷新后的自己）再领
    flushConversations([live.id], { force: true });
  } catch {}
}
