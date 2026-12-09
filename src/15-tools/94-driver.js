// 言 · 工具 · SessionDriver：把「会话」收成统一的四动词 send/halt/status/readTrace，名册上的 Bot 按 driver 字段选实现。
// 现在只有 native（言自己的对话）；ACP 会话的驱动后续挂进同一张表。
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// 名册面板的写锁灯：认桥接手里真实捂着的目录写锁（/api/work/locks），不拿页面答题租约（leaseHold）冒充——
// 租约是「哪页在答」的十五日心跳，与后台持锁任务全不相干。缓存随面板开阖与常刷更新，差一两拍无妨：灯是给人看的
/** @type {string[]} 桥接此刻捂着的目录写锁（规范路径小写键） */
let fleetWriteLocks = [];
async function refreshFleetWriteLocks() {
  try {
    const { dirs } = await storeBridge("/api/work/locks", {});
    if (Array.isArray(dirs)) fleetWriteLocks = dirs;
  } catch {
    // 桥接不在：留旧影，下一刷再正
  }
}
// 这段对话的目录此刻有没有被桥接的写锁捂着： bot 的写型指令/写文件在跑或排队兑现时灯亮
function fleetWriteLocked(conversation) {
  const root = workRoot(conversation);
  return !!root && fleetWriteLocks.some(dir => dirsOverlap(dir, root));
}
const SessionDrivers = {
  native: {
    driver: "native",
    // 寄一封指令：走桥接的磁盘信箱（server/mail.js），投递即返回；目标所在页认领、写成用户消息、落盘回执、顺带叫醒。
    // kind 为 "progress" 的是普通进展回报：只登记、不叫醒收信那页（规范 §5，免得下级汇报一句就惊动一次主簿）
    async send(conversationId, payload, { from = "", taskId = "", correlationId = "", msgId = "", kind = "", reassignCount = 0, bot = "" } = {}) {
      return storeBridge("/api/mail/post", {
        to: String(conversationId),
        payload: String(payload ?? ""),
        from,
        taskId,
        correlationId,
        msgId,
        kind,
        reassignCount: Number(reassignCount) || 0,
        // 桥接投递这一刻照它现查名册定收件会话——本页镜像陈旧也不怕，信落不到归档的旧段
        ...(bot ? { bot: String(bot) } : {})
      });
    },
    // 停一段会话：byUser 为真（用户亲手按停）才记 userHalted——记下叫停，信箱来信只登记、不再自动开工，直到用户再发话；
    // 主簿叫停（byUser 为假）只是刹住当前这一程，不拿用户的锁去拴它
    async halt(conversationId, { byUser = false } = {}) {
      const c = store.conversations.find(item => item.id === conversationId);
      if (c && byUser && !c.userHalted) {
        c.userHalted = true;
        markDirty(c.id);
      }
      haltConversation(conversationId);
      saveStore();
      renderHistory();
      renderSendButtons();
    },
    // 一眼看清：跑着、等人、闲着、被叫停，还是认不得这段
    status(conversationId) {
      const c = store.conversations.find(item => item.id === conversationId);
      if (!c) return { state: "unknown", driver: "native" };
      const job = requestJob(conversationId),
        approvals = [...pendingApprovals.values()].filter(item => item.conversationId === conversationId),
        last = (c.messages || []).at(-1);
      return {
        state: job || crewRunning(conversationId)
          ? "running"
          : approvals.length
            ? "waiting"
            : c.userHalted || last?.status === "stopped"
              ? "stopped"
              : "idle",
        waitingApproval: approvals.length > 0,
        waitingSince: approvals.length ? Math.min(...approvals.map(item => item.since || 0)) || null : null,
        holdingWriteLock: fleetWriteLocked(c),
        driver: "native"
      };
    },
    // 行迹的尾巴：元数据加最近几条的摘录，给谁寄来的、跑到哪一步都看得见
    async readTrace(conversationId, { tail = 20, chars = 4000 } = {}) {
      const c = store.conversations.find(item => item.id === conversationId);
      if (!c) return { found: false, driver: "native" };
      const messages = (c.messages || []).slice(-Math.max(1, tail));
      return {
        found: true,
        id: c.id,
        title: c.title,
        driver: "native",
        updatedAt: c.updatedAt,
        messageCount: (c.messages || []).length,
        tail: messages.map(message => ({
          role: message.role,
          status: message.status || "",
          at: message.timestamp,
          mailId: message.mailId || undefined,
          // 并问挂的是一串编号，流式补言步骤上另有一处（行迹级凭据，见 70-mail.js）——都带上才算编号的覆盖全
          mailIds: Array.isArray(message.mailIds) && message.mailIds.length ? message.mailIds : undefined,
          stepMailIds: (message.steps || []).map(step => step.mailId).filter(Boolean),
          text: String(message.content || "").slice(-chars)
        }))
      };
    }
  }
};
// 名册上一只 Bot 该用哪套驱动；没认得的先按原生来
function sessionDriver(bot) {
  return SessionDrivers[String(bot?.driver || "native")] || SessionDrivers.native;
}
