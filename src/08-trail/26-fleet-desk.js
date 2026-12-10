// 言 · 行迹 · 名册位信息台：bot 会话头部一张小卡，点开查它的名分、配置、记事、用量与候约。
// 名册写回与记事写回都拿打开时读到的 base 时间戳：别处先落了笔，这里明说冲突，不悄悄盖掉。
let botDeskState = { id: "", rosterBase: 0, memoryBase: 0, epoch: 0, initial: null };
function fleetTimerList(bot) {
  const convIds = new Set([bot.activeConversationId, ...(bot.priorConversationIds || [])].filter(Boolean));
  return fleetTimerCache.filter(tm => tm && (tm.botId === bot.id || tm.bot === bot.id || convIds.has(String(tm.to || ""))));
}
function renderBotHead(c) {
  const host = $("#botHead");
  if (!host) return;
  const bot = c ? botOf(c) : null;
  if (!bot) {
    host.classList.add("hidden");
    host.innerHTML = "";
    return;
  }
  const st = sessionDriver(bot).status(bot.activeConversationId),
    state = t(FLEET_STATE_TEXT[st.state] || st.state),
    seal = escapeHtml((bot.name || "").trim().slice(-1) || FLEET_ROLE_SEAL[bot.role] || "卯"),
    brief = fleetBriefOf(bot),
    html = `<button type="button" class="bot-head-card" data-bot-head="${escapeHtml(bot.id)}" title="${t("打开名册位信息台")}"><span class="fleet-bot-seal" aria-hidden="true">${seal}</span><span class="bot-head-main"><span class="bot-head-namerow"><strong>${escapeHtml(bot.name || bot.id)}</strong><span class="fleet-bot-role">${t(FLEET_ROLE_TAG[bot.role] || bot.role)}</span></span><span class="bot-head-brief">${escapeHtml(brief)}</span></span><span class="bot-head-side"><span>${escapeHtml(state)}</span><span aria-hidden="true">›</span></span></button>`;
  host.classList.remove("hidden");
  setHtmlIfChanged(host, html);
}
function botDeskProfileOptions(selected) {
  return profiles()
    .map(profile => `<option value="${escapeHtml(profile.id)}"${profile.id === selected ? " selected" : ""}>${escapeHtml(profile.name)}</option>`)
    .join("");
}
function botDeskReasoningOptions(profile, selected) {
  return reasoningChoices(profile)
    .map(value => `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(reasoningLabel(value))}</option>`)
    .join("");
}
function botUsageOf(bot) {
  const ids = new Set([bot.activeConversationId, ...(bot.priorConversationIds || [])].filter(Boolean));
  let ink = 0,
    conversations = 0;
  for (const c of store.conversations) {
    if (!ids.has(c.id)) continue;
    conversations++;
    ink += (c.messages || []).reduce((sum, message) => sum + (Number(message.tokenCount) || 0), 0);
  }
  return { ink, conversations };
}
function botContextOf(bot) {
  const active = store.conversations.find(item => item.id === bot.activeConversationId);
  if (!active || !(active.messages || []).length || typeof contextEstimate !== "function") return "";
  const profile = activeProfile(active),
    n = contextEstimate(active, "", null, profile),
    win = Number(profile?.contextWindow) || 0;
  return n ? (win ? `${Math.round((n / win) * 100)}%` : formatTokens(n)) : "";
}
function botDeskTimerRows(bot) {
  const timers = fleetTimerList(bot);
  if (!timers.length) return `<div class="bot-desk-empty">${t("没有长期任务")}</div>`;
  return timers
    .map(tm => {
      const every = tm.every ? ` · ${t`每 ${spanText(tm.every)}`}` : "";
      return `<div class="bot-timer-row"><span class="bot-timer-note" title="${escapeHtml(tm.note || tm.id)}">${escapeHtml(tm.note || tm.id)}</span><small>${escapeHtml(formatDay(tm.due))} ${escapeHtml(formatTime(tm.due))}${escapeHtml(every)}</small></div>`;
    })
    .join("");
}
function botDeskHtml(bot) {
  const conv = store.conversations.find(item => item.id === bot.activeConversationId) || null,
    rosterProfile = profiles().find(item => item.id === bot.profileId) || null,
    activeProfileId = conv?.profileId || bot.profileId || "",
    profile = profiles().find(item => item.id === activeProfileId) || rosterProfile,
    reasoning = normalizeReasoning(conv ? (conv.reasoning ?? profile?.reasoning) : profile?.reasoning),
    usage = botUsageOf(bot),
    context = botContextOf(bot),
    memory = botMemoryOf(bot.id),
    writePolicy = bot.writePolicy || "serialized",
    browserPolicy = bot.browserPolicy || "none",
    workRootValue = conv ? String(conv.workdir ?? "") : String(bot.workRoot || ""),
    seal = escapeHtml((bot.name || "").trim().slice(-1) || FLEET_ROLE_SEAL[bot.role] || "卯"),
    cap = profile ? parseTokenLimit(profile.quota) : null,
    profileUse = profile ? quotaAmount(Number(profile.usedTokens) || 0) : "",
    profileCap = cap ? ` / ${quotaAmount(cap)}` : "",
    unknownProfile = activeProfileId && !profiles().some(item => item.id === activeProfileId);
  return `<div class="bot-desk-scroll"><header class="bot-desk-head"><span class="fleet-bot-seal" aria-hidden="true">${seal}</span><div class="bot-desk-title"><h2>${escapeHtml(bot.name || bot.id)}</h2><div>${escapeHtml(bot.id)} · ${escapeHtml(bot.role)} · ${escapeHtml(bot.status || "active")}</div></div><span class="bot-desk-vitals">${escapeHtml(fleetVitalLine(bot))}</span></header>
  <div class="bot-desk-columns"><main class="bot-desk-maincol">
    <section class="bot-desk-section"><h3>${t("差使配置")}</h3><div class="bot-form-grid">
      <label>${t("模型")}<select class="field select" data-bot-field="profileId"${profiles().length ? "" : " disabled"}>${unknownProfile ? `<option value="${escapeHtml(activeProfileId)}" selected>${escapeHtml(activeProfileId)}</option>` : ""}${botDeskProfileOptions(activeProfileId)}</select></label>
      <label>${t("思考档位")}<select class="field select" data-bot-field="reasoning">${botDeskReasoningOptions(profile, reasoning)}</select></label>
      <label>${t("写盘")}<select class="field select" data-bot-field="writePolicy">${[["readonly", t("不能改文件")], ["serialized", t("可以改文件")], ["worktree", t("隔离着改")]].map(([value, label]) => `<option value="${value}"${writePolicy === value ? " selected" : ""}>${label}</option>`).join("")}</select></label>
      <label class="check bot-check"><input type="checkbox" data-bot-field="browserPolicy"${browserPolicy === "foreground_exclusive" ? " checked" : ""}>${t("许它游目")}</label>
      <label class="bot-form-full">${t("工作文件夹")}<span class="bot-workdir-row"><input class="field" data-bot-field="workRoot" value="${escapeHtml(workRootValue)}" readonly spellcheck="false" title="${t("目录由系统的选夹子窗择取，不手填")}"><button type="button" class="outline-btn" data-bot-pick>${t("择目录…")}</button><button type="button" class="outline-btn" data-bot-clear>${t("清空")}</button></span></label>
    </div></section>
    <section class="bot-desk-section"><h3>${t("当差须知")}</h3><textarea class="field field-area bot-instructions" data-bot-field="instructions" spellcheck="false">${escapeHtml(bot.instructions || "")}</textarea></section>
    <section class="bot-desk-section"><h3>${t("记事")}</h3><div class="bot-memory-meta">${escapeHtml(bot.memoryRef || "")}${bot.memoryCount ? ` · ${t`${bot.memoryCount} 条`}` : ""}</div><textarea class="field field-area bot-memory" data-bot-memory spellcheck="false">${escapeHtml(memory)}</textarea></section>
  </main><aside class="bot-desk-sidecol">
    <section class="bot-desk-section"><h3>${t("用量")}</h3><dl class="bot-facts"><div><dt>${t("名册位耗墨")}</dt><dd>${escapeHtml(formatTokens(usage.ink))}</dd></div><div><dt>${t("会话数")}</dt><dd>${usage.conversations}</dd></div>${context ? `<div><dt>${t("当前上下文")}</dt><dd>${escapeHtml(context)}</dd></div>` : ""}${profile ? `<div><dt>${t("这份模型已耗")}</dt><dd>${escapeHtml(profileUse + profileCap)}</dd></div>` : ""}</dl></section>
    <section class="bot-desk-section"><h3>${t("长期任务")}</h3><div class="bot-timer-list">${botDeskTimerRows(bot)}</div></section>
  </aside></div></div>
  <footer class="bot-desk-foot"><span id="botDeskStatus" class="bot-desk-status" role="status"></span><button type="button" class="outline-btn" data-bot-memory-save>${t("写回记事")}</button><button type="button" class="outline-btn" data-bot-save>${t("写回名册")}</button></footer>`;
}
function closeBotDesk() {
  hideWithFade($("#botDesk"));
  botDeskState.id = "";
}
async function openBotDesk(botId) {
  const modal = $("#botDesk"),
    body = $("#botDeskBody");
  if (!modal || !body) return;
  botDeskState = { id: botId, rosterBase: botsCache.updatedAt, memoryBase: botMemoryCache.get(botId)?.updatedAt || 0, epoch: (botDeskState.epoch || 0) + 1, initial: null };
  body.innerHTML = `<div class="bot-desk-loading">${t("正在读名册与记事…")}</div>`;
  showNow(modal);
  await Promise.all([syncRoster(), syncBotMemory(botId), refreshFleetTimers()]);
  if (botDeskState.id !== botId) return;
  botDeskState.rosterBase = botsCache.updatedAt;
  botDeskState.memoryBase = botMemoryCache.get(botId)?.updatedAt || 0;
  const bot = allBots().find(item => item.id === botId);
  if (!bot) {
    closeBotDesk();
    toast(t("名册里已经没有这只"));
    return;
  }
  body.innerHTML = botDeskHtml(bot);
  const field = name => $(`#botDesk [data-bot-field="${name}"]`);
  botDeskState.initial = {
    profileId: botDeskFieldValue(field("profileId")),
    reasoning: botDeskFieldValue(field("reasoning")),
    writePolicy: botDeskFieldValue(field("writePolicy")),
    browserPolicy: botDeskFieldValue(field("browserPolicy")),
    workRoot: botDeskFieldValue(field("workRoot")),
    instructions: botDeskFieldValue(field("instructions"))
  };
  $("#closeBotDesk")?.focus();
}
// 游目收成一枚开关：勾选即前台独占、不勾即不许。读控件值时照两档的原名吐，初值快照与写回脏查同一把尺
function botDeskFieldValue(el) {
  if (!el) return "";
  return el.type === "checkbox" ? (el.checked ? "foreground_exclusive" : "none") : el.value || "";
}
// 工作文件夹不许手填：由桥接弹出本机的选夹子窗（与目录签同一个口），选好回填；取消就原样
async function botDeskPickWorkdir() {
  const input = $('#botDesk [data-bot-field="workRoot"]'),
    button = $("#botDesk [data-bot-pick]");
  if (!input || !button) return;
  button.disabled = true;
  button.textContent = t("择取中…");
  try {
    const data = await bridge("/api/work/pick", { current: input.value.trim() });
    if (data?.paths?.[0]) input.value = data.paths[0];
  } catch (error) {
    botDeskStatus(escapeHtml(String(error?.message || error).slice(0, 80)));
  } finally {
    button.disabled = false;
    button.textContent = t("择目录…");
  }
}
function botDeskBot() {
  return allBots().find(item => item.id === botDeskState.id) || null;
}
function botDeskStatus(html) {
  const el = $("#botDeskStatus");
  if (el) el.innerHTML = html;
}
function botDeskConflict(kind) {
  botDeskStatus(`${escapeHtml(kind)}${t("已在别处更新，未写回。")}<button type="button" data-bot-reload>${t("读回最新")}</button>`);
}
async function saveBotDesk() {
  const bot = botDeskBot();
  if (!bot) return;
  const deskId = bot.id,
    epoch = botDeskState.epoch,
    initial = botDeskState.initial || {},
    sameDesk = () => botDeskState.id === deskId && botDeskState.epoch === epoch,
    value = name => botDeskFieldValue($(`#botDesk [data-bot-field="${name}"]`)),
    form = {
      profileId: value("profileId"),
      reasoning: normalizeReasoning(value("reasoning")),
      writePolicy: value("writePolicy"),
      browserPolicy: value("browserPolicy"),
      workRoot: value("workRoot").trim(),
      instructions: value("instructions")
    },
    edited = name => form[name] !== String(initial[name] ?? ""),
    base = botDeskState.rosterBase,
    workRootEdited = edited("workRoot"),
    conv = store.conversations.find(item => item.id === bot.activeConversationId);
  botDeskStatus(t("正在写回名册…"));
  try {
    const locked = () => conv && typeof workdirLocked === "function" && workdirLocked(conv);
    if (workRootEdited && locked()) {
      if (sameDesk()) botDeskStatus(t("作答中，稍后再改"));
      return;
    }
    let preparedWorkdir = form.workRoot;
    if (workRootEdited && form.workRoot) {
      const prepared = await bridge("/api/work/prepare", { workdir: form.workRoot }, AbortSignal.timeout(8000));
      preparedWorkdir = String(prepared?.workdir || form.workRoot);
      if (locked()) {
        if (sameDesk()) botDeskStatus(t("作答中，稍后再改"));
        return;
      }
    }
    const roster = allBots().map(item =>
      item.id === bot.id
        ? {
            ...item,
            instructions: edited("instructions") ? form.instructions : item.instructions,
            profileId: edited("profileId") ? form.profileId : item.profileId,
            writePolicy: edited("writePolicy") ? form.writePolicy : item.writePolicy,
            browserPolicy: edited("browserPolicy") ? form.browserPolicy : item.browserPolicy,
            workRoot: workRootEdited ? preparedWorkdir : item.workRoot
          }
        : item
    );
    const data = await storeBridge("/api/bots/save", { bots: roster, base }),
      writtenBase = Number(data?.updatedAt) || base;
    if (conv) {
      let touched = false;
      if (edited("profileId") && conv.profileId !== form.profileId) {
        conv.profileId = form.profileId;
        touched = true;
      }
      if (edited("reasoning") && conv.reasoning !== form.reasoning) {
        conv.reasoning = form.reasoning;
        touched = true;
      }
      if (workRootEdited && conv.workdir !== preparedWorkdir) {
        conv.workdir = preparedWorkdir;
        if (typeof commandPolicyOf === "function") conv.commandPolicy = commandPolicyOf(conv);
        touched = true;
      }
      if (touched) {
        markDirty(conv.id);
        saveStore();
      }
    }
    await syncBots();
    render();
    if (sameDesk()) {
      botDeskState.rosterBase = writtenBase;
      botDeskState.initial = { ...form, workRoot: preparedWorkdir };
      const input = $('#botDesk [data-bot-field="workRoot"]');
      if (input && workRootEdited) input.value = preparedWorkdir;
      botDeskStatus(t("名册已写回"));
    }
  } catch (error) {
    if (!sameDesk()) return;
    if (error?.status === 409) botDeskConflict(t("名册"));
    else botDeskStatus(escapeHtml(error?.message || error));
  }
}
async function saveBotDeskMemory() {
  const bot = botDeskBot(),
    area = $("#botDesk [data-bot-memory]");
  if (!bot || !area) return;
  const deskId = bot.id,
    epoch = botDeskState.epoch,
    sameDesk = () => botDeskState.id === deskId && botDeskState.epoch === epoch,
    content = area.value,
    base = botDeskState.memoryBase;
  botDeskStatus(t("正在写回记事…"));
  try {
    const data = await storeBridge("/api/bots/memory/write", { id: bot.id, content, base }),
      updatedAt = Number(data?.updatedAt) || 0;
    botMemoryCache.set(bot.id, { content, updatedAt });
    bot.memoryCount = (content.match(/^【/gm) || []).length;
    renderHistory();
    if (sameDesk()) {
      botDeskState.memoryBase = updatedAt;
      botDeskStatus(t("记事已写回"));
    }
  } catch (error) {
    if (!sameDesk()) return;
    if (error?.status === 409) botDeskConflict(t("记事"));
    else botDeskStatus(escapeHtml(error?.message || error));
  }
}
function bindBotDeskEvents() {
  $("#botHead").addEventListener("click", event => {
    const card = event.target.closest("[data-bot-head]");
    if (card) void openBotDesk(card.dataset.botHead);
  });
  $("#closeBotDesk").onclick = closeBotDesk;
  $("#botDesk").addEventListener("click", event => {
    if (event.target === $("#botDesk")) return closeBotDesk();
    if (event.target.closest("[data-bot-save]")) return void saveBotDesk();
    if (event.target.closest("[data-bot-memory-save]")) return void saveBotDeskMemory();
    if (event.target.closest("[data-bot-reload]")) return void openBotDesk(botDeskState.id);
    if (event.target.closest("[data-bot-pick]")) return void botDeskPickWorkdir();
    if (event.target.closest("[data-bot-clear]")) {
      const input = $('#botDesk [data-bot-field="workRoot"]');
      if (input) input.value = "";
      return;
    }
  });
  $("#botDesk").addEventListener("change", event => {
    const select = event.target.closest('[data-bot-field="profileId"]');
    if (!select) return;
    const profile = profiles().find(item => item.id === select.value),
      reasoning = $('#botDesk [data-bot-field="reasoning"]');
    if (reasoning) {
      const level = normalizeReasoning(profile?.reasoning);
      reasoning.innerHTML = botDeskReasoningOptions(profile, level);
      reasoning.value = level;
    }
  });
  $("#botDesk").addEventListener("keydown", event => {
    if (event.key === "Tab") trapModalFocus(event, $("#botDesk"));
  });
}
defineLayer({ name: "bot-desk", rank: 61, open: () => isShown("#botDesk"), close: closeBotDesk });
