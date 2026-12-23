// 言 · 行迹 · 点卯：名册自己的一页（与卷宗、分组同位的主视图，不借差遣窗的壳）——
// 每只 Bot 一张卡：职司、状态、待你定夺的徽标与挂起时长、写锁与一键中止释放、各自耗的工食银，
// 卡下领着它名下的会话（现行段与历任旧段），点开即达那一段。
// 名册真本在桥接（server/bots.js），翻到这页即重读镜像（04-bots.js）；
// 侧栏「卯」钮上的徽标只数待你定夺的几只——那是要人看的，其余安安静静。
function fleetPageOpen() {
  return view === "fleet";
}
// 卯是一层滤镜而不只是一页：滤镜内侧栏始终是名册，主区可以是总览页、也可以是某只 bot 的会话——
// 本体即对话：点中哪只，主区就是它那一段，说话不跳出 bot 世界。滤镜存盘，刷新回来还在
function fleetMode() {
  return !!store.settings.fleetMode;
}
function enterFleetMode() {
  store.settings.fleetMode = true;
  saveStoreSoon();
}
function exitFleetMode() {
  if (!store.settings.fleetMode) return;
  delete store.settings.fleetMode;
  saveStoreSoon();
}
const FLEET_ROLE_SEAL = { chief: "主", lead: "房", worker: "工", helper: "帮" },
  FLEET_STATE_TEXT = { running: "在跑", waiting: "候批", stopped: "已叫停", idle: "闲着", unknown: "认不得" };
let agentReturnId = "";
let fleetPick = "",
  fleetTimerCache = [];
/** 当前选中的那只：主区正开着哪只的会话（含换段退下的旧段）就是哪只——名册与主区是同一个世界，
 *  总览页里点行、刷新恢复这类不经过侧栏点选的进路也不容各说各话；
 *  没开着名册位的会话才照 fleetPick，再回落默认（主簿优先，其次名册头一只） */
function fleetSelected() {
  const bots = allBots(),
    c = typeof currentConversation === "function" ? currentConversation() : null,
    owner = c && typeof botOf === "function" ? botOf(c) : null;
  return owner || bots.find(bot => bot.id === fleetPick) || bots.find(bot => bot.role === "chief") || bots[0] || null;
}
/** 候约计数用的名册位归属：约载了 botId 照它认，没载的看收件段在不在这只名下（含旧段） */
function fleetTimersOf(bot) {
  const convIds = new Set([bot.activeConversationId, ...(bot.priorConversationIds || [])].filter(Boolean));
  return fleetTimerCache.filter(tm => tm && (tm.botId === bot.id || convIds.has(String(tm.to || "")))).length;
}
async function refreshFleetTimers() {
  const data = await storeBridge("/api/timer/list", {}).catch(() => null);
  fleetTimerCache = Array.isArray(data?.timers) ? data.timers : [];
}
/** 一只 Bot 此刻的一行：名册字段 + 驱动报上来的状态 + 工食银合计 */
function fleetRow(bot) {
  const st = sessionDriver(bot).status(bot.activeConversationId),
    c = store.conversations.find(item => item.id === bot.activeConversationId) || null,
    ink = (c?.messages || []).reduce((sum, message) => sum + (Number(message.tokenCount) || 0), 0),
    waiting = st.waitingApproval ? Date.now() - (Number(st.waitingSince) || Date.now()) : 0,
    profile = profiles().find(item => item.id === bot.profileId);
  return `<button type="button" class="fleet-row" data-fleet-bot="${escapeHtml(bot.id)}" data-status="${escapeHtml(st.state)}">
    <span class="seal fleet-seal" aria-hidden="true">${t(FLEET_ROLE_SEAL[bot.role] || "工")}</span>
    <span class="fleet-main"><span class="fleet-name">${escapeHtml(bot.name || bot.id)}</span><span class="fleet-meta">${escapeHtml(bot.id)} · ${escapeHtml(bot.role)} · ${t`写 ${escapeHtml(bot.writePolicy)}`}${profile ? ` · ${escapeHtml(profile.name)}` : ""}${c?.adoptedBy ? t` · 记 ${escapeHtml(c.adoptedBy)} 名下` : ""}</span></span>
    <span class="fleet-state">${st.waitingApproval ? `<span class="fleet-await">${t(`待你定夺${waiting > 1000 ? ` · ${spanText(waiting)}` : ""}`)}</span>` : ""}${st.holdingWriteLock ? `<span class="fleet-lock">${t("持写锁")}</span>` : ""}<span class="fleet-state-text">${escapeHtml(t(FLEET_STATE_TEXT[st.state] || st.state))}</span></span>
    <span class="fleet-ink" title="${t(`工食银（各答耗墨合计）`)}">${quotaAmount(ink)}</span>
    ${st.holdingWriteLock || st.state === "running" ? `<span class="fleet-stop" data-fleet-stop="${escapeHtml(bot.id)}" role="button" tabindex="-1" title="${t(`中止：刹住它的会话，写锁随停释放`)}">${t("止")}</span>` : ""}
  </button>`;
}
/** 这只 Bot 名下的会话子行：现行段打头（标「现行」），历任旧段按新到旧跟在后面——
 *  换段退下的、归档留存的都在册上明明白白，点开即达那一段 */
function fleetSessionsHtml(bot) {
  const ids = [bot.activeConversationId, ...(bot.priorConversationIds || [])].filter(Boolean),
    rows = [];
  for (const id of ids) {
    const c = store.conversations.find(item => item.id === id);
    if (!c) continue;
    const active = id === bot.activeConversationId,
      running = !!requestJob(id) || crewRunning(id),
      waiting = [...pendingApprovals.values()].some(entry => entry.conversationId === id);
    rows.push(`<button type="button" class="fleet-session${active ? " is-active" : ""}${running ? " is-running" : ""}" data-fleet-session="${escapeHtml(id)}" title="${escapeHtml(c.title)}">
      <span class="fleet-session-dot${waiting ? " waiting" : running ? " running" : ""}" aria-hidden="true"></span><span class="fleet-session-title">${escapeHtml(c.title)}</span>${active ? `<span class="fleet-session-now">${t("现行")}</span>` : ""}
    </button>`);
  }
  return rows.length ? `<div class="fleet-sessions">${rows.join("")}</div>` : "";
}
function renderFleetPanel() {
  const body = $("#fleetPageBody");
  if (!body || !fleetPageOpen()) return;
  const bots = allBots();
  body.innerHTML = bots.length
    ? bots.map(bot => `<div class="fleet-card">${fleetRow(bot)}${fleetSessionsHtml(bot)}</div>`).join("")
    : `<div class="fleet-empty">${t("名册是空的——先立一只主簿，再让它 spawn_bot 立册遣使")}<button type="button" class="outline-btn fleet-enroll" data-fleet-enroll>${t("立主簿")}</button></div>`;
  const waiting = bots.filter(bot => sessionDriver(bot).status(bot.activeConversationId).waitingApproval).length,
    facts = $("#fleetFacts");
  if (facts) facts.textContent = waiting ? t`${bots.length} 只 · ${waiting} 只待你定夺` : t`${bots.length} 只`;
  renderFleetBadge();
}
// 空名册时的出口：立头一只主簿——新起一段会话记它名下（与 spawn_bot 同款会话，唯 workdir 空着：
// 主簿调度不亲自动手，需要办事的地界由立书吏时定）。名册位才接得住信，自此向它发话即可差遣
async function enrollChief() {
  const profile = profiles().find(item => item.id === store.settings.activeProfileId) || profiles()[0],
    c = {
      id: uid(),
      title: "主簿",
      forks: [],
      threads: [],
      createdAt: now(),
      updatedAt: now(),
      profileId: profile?.id || "",
      messages: [],
      workdir: "",
      presetId: "",
      groupId: "",
      commandPolicy: normalizeCommandPolicy(store.settings.commandPolicyDefault),
      reasoning: normalizeReasoning(profile?.reasoning)
    };
  store.conversations.unshift(c);
  markDirty(c.id);
  saveStore();
  const entry = {
    id: "chief-1",
    name: "主簿",
    role: "chief",
    driver: "native",
    instructions: "你是主簿：用户把成件的事托付给你。你点卯名册、spawn_bot 立书吏、fleet_send 分派差事（挂好差事编号，回音也挂同号）、fleet_read 查阅行迹；办成的汇拢起来回报用户，办不成的、重派到限的，向用户如实说。",
    profileId: c.profileId,
    activeConversationId: c.id,
    memoryRef: "bots/chief-1/memory.md",
    scope: { groups: [], botIds: [] },
    identity: { gitName: "", gitEmail: "" },
    writePolicy: "serialized",
    browserPolicy: "none",
    workRoot: "",
    capabilities: [],
    status: "active"
  };
  // 名册没落成就如实说（磁盘上别处已写过、桥接不在线）：会话留着无害，但别让用户以为主簿立成了
  try {
    await saveBots([...allBots(), entry]);
  } catch (error) {
    toast(t`主簿没立成：${error?.message || error}`);
    return;
  }
  openConversation(c.id);
}
// 只提示待批准的成员，名册总数留在总览。
function renderFleetBadge() {
  const el = $("#fleetCount");
  if (!el) return;
  const bots = allBots(),
    waiting = bots.filter(bot => sessionDriver(bot).status(bot.activeConversationId).waitingApproval).length;
  el.textContent = waiting ? String(waiting) : "";
  el.classList.toggle("awaiting", waiting > 0);
}
function openFleetPage() {
  enterFleetMode();
  view = "fleet";
  render();
  // 写锁灯认桥接真锁：翻到这页先补一拍再画
  void Promise.all([syncBots(), refreshFleetWriteLocks(), refreshFleetTimers()]).then(renderFleetPanel);
}
function closeFleetPage() {
  view = "chat";
  render();
}
let letterOrigin;
function closeBotThread() {
  $("#botThread")?.remove();
  letterOrigin?.focus({ preventScroll: true });
  letterOrigin = null;
}
function openBotThread(button) {
  const c = currentConversation(), owner = botOf(c), peer = button.querySelector("[data-letter-peer]").dataset.letterPeer;
  const letters = botLetters(c.messages, peer), index = letters.findIndex(letter => letter.key === button.dataset.letterKey);
  if (index < 0) return;
  const self = owner?.id || t("本方"), thread = document.createElement("section");
  thread.id = "botThread";
  thread.dataset.conversation = c.id;
  thread.setAttribute("aria-label", t("往来消息"));
  const identity = id => `<b data-letter-peer="${escapeHtml(id)}">${letterIdentity(id)}</b>`;
  thread.innerHTML = `<header>${identity(self)}<span>⇄</span>${identity(peer)}</header>
    <div class="letter-scroll" tabindex="0">${letters.map(letter =>
      `<article class="${letter.outgoing ? "sent" : "received"}">
        <div class="letter-meta">${identity(letter.outgoing ? self : peer)} ${letter.task ? escapeHtml(letter.task) : ""} · ${escapeHtml(formatDay(letter.timestamp))} ${formatTime(letter.timestamp)}</div>
        <div class="markdown">${renderMarkdown(letter.text)}</div>
      </article>`).join("")}</div>
    <button type="button">${t("关闭")}</button>`;
  letterOrigin = button;
  $(".main").append(thread);
  thread.lastElementChild.addEventListener("click", closeBotThread);
  const list = thread.querySelector(".letter-scroll");
  list.focus({ preventScroll: true });
  const target = list.children[index];
  list.scrollTop = target.getBoundingClientRect().top - list.getBoundingClientRect().top - Math.max(0, (list.clientHeight - target.clientHeight) / 2);
}
defineLayer({ name: "bot-thread", rank: 60, open: () => !!$("#botThread"), close: closeBotThread });
function bindFleetEvents() {
  $("#messages").addEventListener("click", event => {
    const button = event.target.closest(".bot-letter");
    if (button) openBotThread(button);
  });
  const fleetButton = $("#openFleet");
  fleetButton.insertAdjacentHTML("afterbegin", brushMark("卯"));
  $("#fleetOverview").onclick = openFleetPage;
  fleetButton.onclick = () => {
    if (fleetMode() && view === "chat" && botOf(currentConversation())) return;
    if (fleetPageOpen()) fleetPick = fleetSelected()?.id || "";
    if (!fleetMode()) {
      agentReturnId = currentId || "";
      toggleHistorySearch(false);
      enterFleetMode();
    }
    const bots = allBots(),
      bot = bots.find(item => item.id === fleetPick) || bots.find(item => item.role === "chief") || bots[0];
    if (!bot || !store.conversations.some(c => c.id === bot.activeConversationId)) return openFleetPage();
    openConversation(bot.activeConversationId);
    void syncBots().then(renderFleetBadge);
  };
  $("#brandMark").onclick = () => {
    if (!fleetMode()) return;
    fleetPick = fleetSelected()?.id || "";
    toggleHistorySearch(false);
    exitFleetMode();
    const previous = store.conversations.find(c => c.id === agentReturnId);
    openConversation(previous?.id || null);
  };
  $("#fleetPageBody").addEventListener("click", event => {
    if (event.target.closest("[data-fleet-enroll]")) {
      void enrollChief();
      event.stopPropagation();
      return;
    }
    // 「止」是用户亲手按的：走用户停机入口（byUser 真）——记下 userHalted，信箱来信只登记不再自动开工，
    // 直到用户再发话。借主簿的手（byUser 假）刹一程不算数：信一到它又爬起来，用户明明按过停
    const stop = event.target.closest("[data-fleet-stop]");
    if (stop) {
      const bot = allBots().find(item => item.id === stop.dataset.fleetStop);
      if (bot) void sessionDriver(bot).halt(bot.activeConversationId, { byUser: true }).then(renderFleetPanel);
      event.stopPropagation();
      return;
    }
    const sess = event.target.closest("[data-fleet-session]");
    if (sess) {
      if (store.conversations.some(c => c.id === sess.dataset.fleetSession)) openConversation(sess.dataset.fleetSession);
      event.stopPropagation();
      return;
    }
    const row = event.target.closest("[data-fleet-bot]");
    if (!row) return;
    const bot = allBots().find(item => item.id === row.dataset.fleetBot);
    if (bot?.activeConversationId && store.conversations.some(c => c.id === bot.activeConversationId)) openConversation(bot.activeConversationId);
  });
  // 徽标常刷（待定夺的要人看）；翻在这页时一并重画名册——状态与挂起时长在变。写锁灯跟着真锁走，先补一拍再画
  setInterval(() => {
    renderFleetBadge();
    if (fleetPageOpen()) void refreshFleetWriteLocks().then(renderFleetPanel);
  }, 2000);
}
