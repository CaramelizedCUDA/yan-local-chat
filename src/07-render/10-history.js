// 言 · 渲染 · 历史：侧栏的对话列表
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
function renderHistory() {
  const query = historyQuery.trim().toLowerCase();
  const matches = c =>
    !query ||
    String(c.title).toLowerCase().includes(query) ||
    (c.messages || []).some(m => typeof m.content === "string" && m.content.toLowerCase().includes(query));
  // 点卯模式下侧栏就是名册本身：只列名册位拥有的会话（组印随职司），普通对谈不在这里掺着
  const fleetOnly = typeof fleetMode === "function" && fleetMode();
  const sorted = [...store.conversations].filter(c => matches(c) && (!fleetOnly || botOf(c))).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  // 一条时间线：绑了目录的对话归在各自的「工」组里，组按组内最近动过的那条排（一条有动静，整组靠前），组内置顶优先，其余按时间；
  // 自立的分组（「集」）同样按组内最近动过的那条排，空组按立组的时间，与「工」组同一排法；没绑目录的对话按自己的时间散在其间；散列对话置顶另列。
  // 落选的：分组在置顶之下自成一段（组一多，刚写的对话被压到下面，且与置顶之间没有界线，看着像置顶的一部分）。
  // 组可收起，收起即整组收起（连同正开着的那条）；正开着的那条在组里时，组首标出「在此」，收起了也知道自己在哪。
  // 落选：收起时单留当前那条——看着像只收了别的几条，怪。查找时不收，也不列没有命中的组
  const collapsed = new Set(store.settings.collapsedRepos || []),
    pinned = [],
    repos = new Map(),
    sets = new Map(groupsList().map(group => [group.id, { kind: "set", group, at: group.createdAt, items: [] }])),
    nodes = [];
  for (const c of sorted) {
    const set = c.groupId && sets.get(c.groupId),
      kind = historyPlacement(c, !!set);
    if (kind === "set") {
      if (!set.items.length || c.updatedAt > set.at) set.at = c.updatedAt;
      set.items.push(c);
      continue;
    }
    if (kind === "pinned") {
      pinned.push(c);
      continue;
    }
    if (kind === "chat") {
      nodes.push({ kind: "chat", at: c.updatedAt, c });
      continue;
    }
    if (kind === "bot") {
      const owner = botOf(c),
        key = `bot:${owner.id}`;
      let node = repos.get(key);
      if (!node) {
        node = { kind: "bot", bot: owner, key, at: c.updatedAt, items: [] };
        repos.set(key, node);
        nodes.push(node);
      }
      if (c.updatedAt > node.at) node.at = c.updatedAt;
      node.items.push(c);
      continue;
    }
    let node = repos.get(c.workdir);
    if (!node) {
      node = { kind: "repo", dir: c.workdir, at: c.updatedAt, items: [] };
      repos.set(c.workdir, node);
      nodes.push(node);
    }
    node.items.push(c);
  }
  for (const set of sets.values()) if (!query || set.items.length) nodes.push(set);
  // 删过组里最新的一段，组仍按删前的时刻排，不往下掉（见 deleteConversation）
  const held = store.settings.groupAt || {};
  for (const node of nodes) {
    const at = held[node.kind === "repo" ? node.dir : node.kind === "set" ? `group:${node.group.id}` : node.kind === "bot" ? node.key : ""];
    if (at > node.at) node.at = at;
  }
  nodes.sort((a, b) => b.at.localeCompare(a.at));
  /** @type {Map<string, any[]>} */
  const buckets = new Map();
  buckets.set(
    t("置顶"),
    pinned.map(c => ({ kind: "chat", c }))
  );
  for (const label of [t("今天"), t("过去七天"), t("更早")]) buckets.set(label, []);
  for (const node of nodes) buckets.get(dayBucket(node.at)).push(node);
  // 正改着名时侧栏也可能重画（别的对话拟好了题、后台一答收尾）：改到一半的字与光标得留住，不能被原标题冲掉
  // 改组名同理：「集」与「工」两处都认侧栏里那一段的键，同 collapsedRepos
  const editing = $("#history .history-rename"),
    editingFocused = !!editing && document.activeElement === editing,
    keyOf = el => {
      if (!el) return "";
      // 组首的输入框：先认外层那一段的键（对话条目也在 data-group 里，故先看 group-rename）
      if (el.classList.contains("group-rename")) {
        const set = el.closest("[data-group]"),
          repo = set ? null : el.closest("[data-repo]");
        return set ? `group:${set.dataset.group}` : repo ? repo.dataset.repo || "" : "";
      }
      const id = el.closest("[data-conversation]")?.dataset.conversation;
      return id ? `chat:${id}` : "";
    },
    typed =
      editing && renamingTyped && keyOf(editing) === renamingKey
        ? { initial: editing.defaultValue, value: editing.value, start: editing.selectionStart, end: editing.selectionEnd }
        : null;
  const item = c => {
    if (renamingKey === `chat:${c.id}`)
      return `<div class="history-item active" data-conversation="${escapeHtml(c.id)}"><input class="history-rename" value="${escapeHtml(c.title)}" maxlength="60" aria-label="${t(`重命名对话`)}"></div>`;
    // 这一答写完了、帮手还在后台做，也算在忙；帮手的请示没有哪一答替它挂「等待确认」，按请示本身认
    const job = requestJob(c.id),
      running = !!job || crewRunning(c.id),
      waiting = job?.label === AWAITING || [...pendingApprovals.values()].some(entry => entry.conversationId === c.id),
      runningTip = job ? t("后台作答中") : t("帮手在后台做");
    const state = waiting
      ? `<span class="history-state waiting" title="${t(`有指令待你定夺`)}" aria-label="${t(`有指令待你定夺`)}">${t(`问`)}</span>`
      : running
        ? `<span class="history-state running" title="${runningTip}" aria-label="${runningTip}"></span>`
        : c.unread
          ? `<span class="history-state unread" title="${t(`有新答复`)}" aria-label="${t(`有新答复`)}"></span>`
          : c.pinned
            ? `<span class="history-state pinned" title="${t(`置顶`)}" aria-label="${t(`置顶`)}"></span>`
            : "";
    return `<div class="history-item ${c.id === currentId ? "active" : ""} ${running ? "is-running" : ""} ${c.unread ? "has-unread" : ""}" data-conversation="${escapeHtml(c.id)}" draggable="true"><button class="history-open" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</button>${state}<span class="history-tools"><button class="history-tool history-more" data-history-action="menu" title="${t(`更多`)}" aria-label="${t(`更多`)}" aria-haspopup="menu">⋯</button></span></div>`;
  };
  const itemPart = c => {
    const html = item(c),
      renaming = renamingKey === `chat:${c.id}`;
    return {
      key: `chat:${c.id}`,
      sig: renaming ? `rename:${c.id}:${c.title}` : html,
      html: () => html,
      paint: (el, created) => {
        if (created || (renaming && el.firstElementChild?.classList.contains("history-rename"))) return;
        const fresh = elementFrom(html);
        el.className = fresh.className;
        if (renaming) el.removeAttribute("draggable");
        else el.setAttribute("draggable", "true");
        if (el.innerHTML !== fresh.innerHTML) el.innerHTML = fresh.innerHTML;
      }
    };
  };
  const groupNodePart = (node, groupKey, headerHtml, fold, here, shown) => {
    const renaming = renamingKey === groupKey,
      headSig = renaming ? `rename:${groupKey}` : headerHtml;
    return {
      key: groupKey,
      sig: `${fold ? 1 : 0}|${here ? 1 : 0}|${headSig}`,
      always: true,
      html: () =>
        `<div class="history-repo-group${node.kind === "set" ? " is-set" : ""}${node.kind === "bot" ? " is-bot" : ""}${fold ? " collapsed" : ""}${here ? " holds-current" : ""}" ${node.kind === "set" ? `data-group="${escapeHtml(node.group.id)}"` : `data-repo="${escapeHtml(node.kind === "bot" ? node.key : node.dir)}"`}>${headerHtml}${shown.length ? `<div class="history-repo-items">${shown.map(c => item(c)).join("")}</div>` : ""}</div>`,
      paint: (el, created) => {
        if (created) return;
        el.classList.toggle("collapsed", fold);
        el.classList.toggle("holds-current", here);
        const head = /** @type {any} */ (el.firstElementChild);
        if (head && head._headSig !== headSig) {
          const freshHead = elementFrom(headerHtml);
          if (freshHead && head.innerHTML !== freshHead.innerHTML) head.innerHTML = freshHead.innerHTML;
          head._headSig = headSig;
        }
        let itemsBox = el.querySelector(":scope > .history-repo-items");
        if (!shown.length) {
          if (itemsBox) itemsBox.remove();
          return;
        }
        if (!itemsBox) {
          itemsBox = document.createElement("div");
          itemsBox.className = "history-repo-items";
          el.append(itemsBox);
        }
        syncList(itemsBox, shown.map(itemPart));
      }
    };
  };
  // 「工」组：印文是「工」，名字默认取目录末段（「⋯」→ 改名只改这里显示的字，真实目录见悬停）；
  // 组首右侧「＋」在此目录另起一纸、「⋯」改名与删除；两处组首同一套画法，只是数据源不同（目录由对话的 workdir 派生）
  const repoPart = node => {
    const title = workdirTitle(node.dir),
      fold = collapsed.has(node.dir) && !query,
      shown = fold ? [] : [...node.items].sort(compareHistoryMembers),
      here = fold && node.items.some(c => c.id === currentId),
      running = node.items.filter(c => requestJob(c.id)).length,
      renaming = renamingKey === node.dir,
      name = renaming
        ? `<input class="history-rename group-rename" value="${escapeHtml(title)}" maxlength="40" aria-label="${t(`组名`)}">`
        : `<span class="history-repo-name">${escapeHtml(title)}</span>`;
    const headerHtml = `<div class="history-repo-head"><div role="button" tabindex="0" class="history-repo" data-repo-toggle="${escapeHtml(node.dir)}" title="${escapeHtml(node.dir)}\n${fold ? t("展开") : t("收起")}" aria-expanded="${fold ? "false" : "true"}"><span class="repo-seal" aria-hidden="true">${t(`工`)}</span>${name}<small>${node.items.length}${fold && running ? t` · ${running} 生成中` : ""}</small><span class="repo-caret" aria-hidden="true">›</span></div><button type="button" class="history-tool repo-new" data-history-workdir="${escapeHtml(node.dir)}" title="${t(`在此目录新建`)}">＋</button><button type="button" class="history-tool repo-new repo-more" data-repo-menu="${escapeHtml(node.dir)}" title="${t(`更多`)}" aria-label="${t(`更多`)}" aria-haspopup="menu">⋯</button></div>`;
    return groupNodePart(node, node.dir, headerHtml, fold, here, shown);
  };
  // 分组：画法同「工」组，印文是「集」；组首右侧「＋」在此组另起一段、「⋯」改名、打开组的设置或解散；改名时组名换成输入框。
  // 对话可拖到组上移入、拖到组外移出（见 24-groups.js）
  const setPart = node => {
    const { group } = node,
      key = `group:${group.id}`,
      fold = collapsed.has(key) && !query,
      items = [...node.items].sort(compareHistoryMembers),
      shown = fold ? [] : items,
      here = fold && items.some(c => c.id === currentId),
      renaming = renamingKey === key;
    const name = renaming
      ? `<input class="history-rename group-rename" value="${escapeHtml(group.name)}" maxlength="40" aria-label="${t(`分组改名`)}">`
      : `<span class="history-repo-name">${escapeHtml(group.name)}</span>`;
    const headerHtml = `<div class="history-repo-head"><div role="button" tabindex="0" class="history-repo" data-group-toggle="${escapeHtml(group.id)}" aria-expanded="${fold ? "false" : "true"}"><span class="repo-seal" aria-hidden="true">${t(`集`)}</span>${name}<small>${node.items.length}</small><span class="repo-caret" aria-hidden="true">›</span></div><button type="button" class="history-tool repo-new" data-group-new="${escapeHtml(group.id)}" title="${t(`在此组新建`)}">＋</button><button type="button" class="history-tool repo-new repo-more" data-group-menu="${escapeHtml(group.id)}" title="${t(`更多`)}" aria-label="${t(`更多`)}" aria-haspopup="menu">⋯</button></div>`;
    return groupNodePart(node, key, headerHtml, fold, here, shown);
  };
  // 「卯」组：名册位的会话归主人——印文随职司（主/房/工），组名即它的名字，悬停见名册编号与职司；
  // 没有 ＋ 与 ⋯：它的会话由立册、派差、换段生出来，不在这里手起；收起折叠与「工」「集」同一套键
  const botPart = node => {
    const { bot } = node,
      fold = collapsed.has(node.key) && !query,
      shown = fold ? [] : [...node.items].sort(compareHistoryMembers),
      here = fold && node.items.some(c => c.id === currentId),
      running = node.items.filter(c => requestJob(c.id)).length;
    const headerHtml = `<div class="history-repo-head"><div role="button" tabindex="0" class="history-repo" data-repo-toggle="${escapeHtml(node.key)}" title="${escapeHtml(bot.id)} · ${escapeHtml(bot.role || "bot")}
${fold ? t("展开") : t("收起")}" aria-expanded="${fold ? "false" : "true"}"><span class="repo-seal" aria-hidden="true">${t(FLEET_ROLE_SEAL[bot.role] || "卯")}</span><span class="history-repo-name">${escapeHtml(bot.name || bot.id)}</span><small>${node.items.length}${fold && running ? t` · ${running} 生成中` : ""}</small><span class="repo-caret" aria-hidden="true">›</span></div></div>`;
    return groupNodePart(node, node.key, headerHtml, fold, here, shown);
  };
  const nodePart = node => (node.kind === "repo" ? repoPart(node) : node.kind === "set" ? setPart(node) : node.kind === "bot" ? botPart(node) : itemPart(node.c));
  // bot 模式（没在查找时）：侧栏不是会话分组而是名册本身——角色行（是谁/干什么/现在怎样），
  // 当前段由成员直接打开，旧段和派出的帮手另列。查找时回落平铺。
  if (fleetOnly && !query) {
    renderingHistory = true;
    try {
      syncList($("#history"), fleetSidebarParts(itemPart, sorted));
    } finally {
      renderingHistory = false;
    }
    return;
  }
  const nonEmpty = [...buckets].filter(([, items]) => items.length);
  renderingHistory = true;
  try {
    const history = $("#history");
    syncList(
      history,
      nonEmpty.length
        ? nonEmpty.map(([label, items]) => ({
            key: `bucket:${label}`,
            sig: label,
            always: true,
            html: () =>
              `<div class="history-group"><div class="history-label">${label}</div>${items.map(node => nodePart(node).html()).join("")}</div>`,
            paint: (el, created) => {
              if (created) return;
              syncList(el, [{ key: "label", sig: label, html: () => `<div class="history-label">${label}</div>` }, ...items.map(nodePart)]);
            }
          }))
        : [
            {
              key: "empty",
              sig: query ? "1" : "0",
              html: () => `<div class="history-empty">${query ? t("没有匹配的对话") : fleetOnly ? t("名册上还没有会话") : t("尚无旧墨")}</div>`
            }
          ]
    );
    // 正改名的那一段这一回没画出来（被删、被搜掉、换进新版）：这次改名作罢。不然状态一直留着，
    // 该段再出现时组名处凭空是个输入框，双击改名也被挡（见 24-groups.js 的 startSideRename）
    if (renamingKey && !$("#history .history-rename")) {
      renamingKey = null;
      renamingTyped = false;
    }
    const input = $("#history .history-rename");
    if (input && input !== editing) {
      // 用单行输入框实际显示的初值作基准；重画时先续上初值，再放回改到一半的字。
      input.defaultValue = typed ? typed.initial : input.value;
      if (typed) input.value = typed.value;
      input.focus();
      if (typed) input.setSelectionRange(typed.start, typed.end);
      else input.select();
    } else if (input && editingFocused && document.activeElement !== input) {
      // 移动组或条目会令原输入框失焦，即使它没被替换。只恢复这一次重排夺走的焦点。
      const { selectionStart, selectionEnd, selectionDirection } = input;
      input.focus({ preventScroll: true });
      input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    }
  } finally {
    renderingHistory = false;
  }
}

// ---------- bot 模式的侧栏：名册是角色，不是任务 ----------
const FLEET_ROLE_TAG = { chief: "全权", lead: "房长", worker: "书吏", helper: "帮手" };
function fleetBriefOf(bot) {
  const line = String(bot.instructions || "").split("\n").map(x => x.trim()).find(Boolean);
  if (line) return line.length > 30 ? `${line.slice(0, 30)}…` : line;
  return { chief: "全权总管", lead: "房长", worker: "听差办事", helper: "帮手" }[bot.role] || "";
}
function fleetVitalLine(bot) {
  const bits = [t`记 ${bot.memoryCount || 0}`, t`长期任务 ${fleetTimersOf(bot)}`];
  const convIds = [bot.activeConversationId, ...(bot.priorConversationIds || [])];
  let running = 0;
  for (const id of convIds) {
    const c = store.conversations.find(item => item.id === id);
    if (!c) continue;
    if (requestJob(c.id) || crewRunning(c.id)) running++;
    for (const m of c.messages || []) for (const step of m.steps || []) if (step.sub && step.status === "running") running++;
  }
  bits.push(t`在跑 ${running}`);
  const active = store.conversations.find(item => item.id === bot.activeConversationId);
  if (active && (active.messages || []).length && typeof contextEstimate === "function") {
    const profile = activeProfile(active),
      n = contextEstimate(active, "", null, profile),
      win = Number(profile && profile.contextWindow) || 0;
    if (n) bits.push(win ? t`上下文 ${Math.round((n / win) * 100)}%` : t`上下文 ${formatTokens(n)}`);
  }
  return bits.join(" · ");
}
function fleetCrewOf(bot) {
  const rows = [];
  for (const id of [bot.activeConversationId, ...(bot.priorConversationIds || [])]) {
    const c = store.conversations.find(item => item.id === id);
    if (!c) continue;
    for (const m of c.messages || [])
      for (const step of m.steps || [])
        if (step.sub) rows.push({ convId: c.id, task: String(step.sub.task || "").split("\n")[0], status: String(step.sub.status || step.status || "") });
  }
  return rows;
}
function fleetSidebarParts(itemPart, sorted) {
  const bots = allBots(),
    selected = fleetSelected(),
    parts = [];
  if (!bots.length) {
    parts.push({ key: "fleet-empty", sig: "0", html: () => `<div class="history-empty">${t("名册是空的")}</div>` });
    return parts;
  }
  // —— 名册行：chief 占 featured 位置顶，其余角色行其下 ——
  const chief = bots.find(bot => bot.role === "chief"),
    ordered = chief ? [chief, ...bots.filter(bot => bot !== chief)] : bots;
  for (const bot of ordered) {
    const sealChar = escapeHtml((bot.name || "").trim().slice(-1) || FLEET_ROLE_SEAL[bot.role] || "卯"),
      featured = bot === chief,
      on = !fleetPageOpen() && bot.id === selected?.id,
      active = sorted.find(c => c.id === bot.activeConversationId),
      state = sessionDriver(bot).status(bot.activeConversationId),
      last = active?.messages?.findLast(m => m.role === "assistant" && typeof m.content === "string" && m.content.trim()),
      brief = state.waitingApproval ? t("等待你批准") : state.state === "running" ? t("正在执行") :
        featured ? t("统筹差事") : last?.content.trim().slice(0, 80) || active?.title || t(FLEET_ROLE_TAG[bot.role] || "成员"),
      name = escapeHtml(bot.name || bot.id);
    const html = `<button class="fleet-bot-row${featured ? " featured" : ""}${on ? " selected" : ""}" data-bot="${escapeHtml(bot.id)}" title="${name}"><span class="fleet-bot-seal" aria-hidden="true">${sealChar}</span><span class="fleet-bot-main"><span class="fleet-bot-name">${name}</span><span class="fleet-bot-brief${state.waitingApproval ? " awaiting" : ""}">${escapeHtml(brief)}</span></span></button>`;
    parts.push({ key: `fleet-bot:${bot.id}`, sig: html, html: () => html, paint: el => { const fresh = elementFrom(html); el.className = fresh.className; el.title = fresh.title; if (el.innerHTML !== fresh.innerHTML) el.innerHTML = fresh.innerHTML; } });
  }
  if (!selected) return parts;
  const older = sorted.filter(c => c.id !== selected.activeConversationId && botOf(c)?.id === selected.id);
  if (older.length) {
    const label = t`「${selected.name}」的历史对话`;
    parts.push({ key: "fleet-sect-convs", sig: label, html: () => `<div class="fleet-side-label">${escapeHtml(label)}</div>` });
    for (const c of older) parts.push(itemPart(c));
  }
  // —— 它派出的 session：行迹里的差遣步骤（断着等人续的、正跑着的在前） ——
  const crew = fleetCrewOf(selected);
  if (crew.length) {
    const head = t("它派出的 session");
    parts.push({ key: "fleet-sect-crew", sig: head, html: () => `<div class="fleet-side-label">${escapeHtml(head)}</div>` });
    const rank = { running: 0, interrupted: 1 };
    for (const row of [...crew].sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2))) {
      const state = row.status === "running" ? t("运行中") : row.status === "interrupted" ? t("待续") : row.status === "error" ? t("出错了") : t("已完成"),
        live = row.status === "running" || row.status === "interrupted",
        html = `<div class="fleet-crew-row${live ? " live" : ""}" data-conversation="${escapeHtml(row.convId)}" role="button" tabindex="0"><span class="fleet-crew-task">${escapeHtml(row.task.length > 24 ? `${row.task.slice(0, 24)}…` : row.task)}</span><span class="fleet-crew-status">${state}</span></div>`;
      parts.push({ key: `fleet-crew:${row.convId}:${row.task}`, sig: html, html: () => html, paint: el => { const fresh = elementFrom(html); el.className = fresh.className; if (el.innerHTML !== fresh.innerHTML) el.innerHTML = fresh.innerHTML; } });
    }
  }
  return parts;
}
