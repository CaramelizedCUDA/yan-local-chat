// P1 回归：名册写护栏（服务端执行入口）、主簿接管与进展回报不叫醒、重派防环、按档位过滤工具
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { createRequire } from "node:module";
import { load } from "./harness.mjs";

const require = createRequire(import.meta.url);
const createWork = require("../../server/work/index.js");
const createLocks = require("../../server/work/locks.js");

// 目录带 pid：上一轮残留的孤儿进程（被杀时还没挂进树的孙进程）锁着旧目录也碍不着这一轮
const root = path.resolve(`test/.tmp/fleet-${process.pid}`),
  other = path.resolve(`test/.tmp/fleet-other-${process.pid}`);
// Windows 上被杀的进程咽气有延迟（taskkill 放手即回）：cwd 还锁着临时目录，rmdir 撞上 EBUSY——加几拍重试
const rmrf = dir => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
rmrf(root);
rmrf(other);
mkdirSync(root, { recursive: true });
mkdirSync(other, { recursive: true });
after(() => {
  rmrf(root);
  rmrf(other);
});
// 名册：readonly 稽核、serialized 写型（各一只不限域的与一只拴在 root 的）
const ROSTER = {
  bots: [
    { id: "auditor", writePolicy: "readonly" },
    { id: "writer", writePolicy: "serialized" },
    { id: "confined", writePolicy: "serialized", workRoot: root }
  ]
};
const work = createWork({ archiveHome: () => root, workHome: () => root, toolEnv: env => env, roster: () => ROSTER });
async function call(route, body, workdir = root) {
  const req = Readable.from([Buffer.from(JSON.stringify({ workdir, ...body }))]);
  let status = 0,
    text = "";
  const res = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    // 名册写护栏的目录锁挂在响应落定上还（onResponseSettled）：mock 得真发 finish，不然下一条写型指令排队死等
    _l: {},
    on(name, fn) {
      (this._l[name] ||= []).push(fn);
      return this;
    },
    once(name, fn) {
      return this.on(name, fn);
    },
    removeListener(name, fn) {
      const a = this._l[name] || [],
        i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
      return this;
    },
    writeHead(code) {
      status = code;
      this.headersSent = true;
    },
    end(chunk) {
      text = String(chunk || "");
      this.writableEnded = true;
      for (const fn of this._l.finish || []) fn();
    }
  };
  await work.routes[`POST /api/work/${route}`](req, res);
  return { status, data: JSON.parse(text || "{}") };
}

test("写护栏：只读档的文件写一律拒，原件不动；写型档照常", async () => {
  const denied = await call("write", { bot: "auditor", path: "a.txt", content: "x" });
  assert.equal(denied.status, 400);
  assert.match(denied.data.error, /只读/);
  assert.equal(existsSync(path.join(root, "a.txt")), false);
  const ok = await call("write", { bot: "writer", path: "a.txt", content: "x" });
  assert.equal(ok.status, 200);
  assert.equal(readFileSync(path.join(root, "a.txt"), "utf8"), "x");
});
test("写护栏：只读档的指令只放标了 readOnly 的；写型档的指令照常", async () => {
  const denied = await call("run", { bot: "auditor", command: "echo hi > blocked.txt", readOnly: false });
  assert.equal(denied.status, 400);
  assert.match(denied.data.error, /只读/);
  assert.equal(existsSync(path.join(root, "blocked.txt")), false);
  const list = await call("run", { bot: "auditor", command: process.platform === "win32" ? "dir" : "ls", readOnly: true, timeout: 30 });
  assert.equal(list.status, 200, JSON.stringify(list.data).slice(0, 300));
  const ok = await call("run", { bot: "writer", command: "echo hi > made.txt", timeout: 30 });
  assert.equal(ok.status, 200, JSON.stringify(ok.data).slice(0, 300));
});
test("写护栏：记了 workRoot 的写型档写域外即拒；不带名册位的照旧", async () => {
  const denied = await call("write", { bot: "confined", path: "out.txt", content: "x" }, other);
  assert.equal(denied.status, 400);
  assert.match(denied.data.error, /自己的目录/);
  const ok = await call("write", { bot: "confined", path: "in.txt", content: "x" }, root);
  assert.equal(ok.status, 200);
  const plain = await call("write", { path: "b.txt", content: "x" }, other);
  assert.equal(plain.status, 200);
});
test("写护栏：目录锁按真实路径归一认同一把——小写盘符与 `.` 别名都排进同一队", async () => {
  const locks = createLocks(),
    order = [],
    releaseA = await locks.lockDir(root),
    // root 里有 D 大写：换小写盘符进来；尾部 `.` 由 realpath 抹掉——两条都应排在同一队里。
    // catch 挂断言：排队方一旦走错（别名没认成同一把锁之类）即响亮失败，不留悬空 promise 无声吊死
    queued = locks
      .lockDir(root.toLowerCase() === root ? root : root.toLowerCase())
      .then(release => (order.push("lower"), release))
      .catch(error => assert.fail(`小写盘符的锁申请出错：${error}`));
  // 逐条启动、逐条确认入队：realpath 完成的先后不定，两条一起放，入队次序就是赌——FIFO 的验证得先把次序钉死
  for (let i = 0; i < 200 && locks.queuedDirs() < 1; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(locks.queuedDirs(), 1, "小写盘符的申请要先排进队");
  const aliased = locks
    .lockDir(root + path.sep + ".")
    .then(release => (order.push("alias"), release))
    .catch(error => assert.fail(`别名的锁申请出错：${error}`));
  for (let i = 0; i < 200 && locks.queuedDirs() < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(locks.queuedDirs(), 2, "别名的申请也要排进队");
  assert.deepEqual(order, []);
  // FIFO：先排的小写盘符先拿到；握着不还，别名那条就得一直排——串行就是这么证的
  releaseA();
  const r1 = await queued;
  assert.deepEqual(order, ["lower"]);
  r1();
  const r2 = await aliased;
  assert.deepEqual(order, ["lower", "alias"]);
  r2();
});
test("写护栏：两只 serialized 同仓并发——一只跑写型指令一只写文件，排队串行都落得去", async () => {
  const [a, b] = await Promise.all([
    call("run", { bot: "writer", command: "echo one >> share.txt", timeout: 30 }),
    call("write", { bot: "confined", path: "share2.txt", content: "y" })
  ]);
  assert.equal(a.status, 200, JSON.stringify(a.data).slice(0, 200));
  assert.equal(b.status, 200);
  assert.equal(existsSync(path.join(root, "share2.txt")), true);
});
test("写锁灯：/api/work/locks 如实写出响应——后台写型指令捂着时报，收掉后空", async () => {
  // 问路由要响应的帮手：路由分发不替处理器写响应，这里定要拿得到 200 与正文
  const ask = async () => {
    const req = Readable.from([Buffer.from("{}")]);
    let status = 0,
      text = "";
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      _l: {},
      on(n, fn) {
        (this._l[n] ||= []).push(fn);
        return this;
      },
      once(n, fn) {
        return this.on(n, fn);
      },
      removeListener() {
        return this;
      },
      writeHead(code) {
        status = code;
      },
      end(chunk) {
        text = String(chunk || "");
        this.writableEnded = true;
        for (const fn of this._l.finish || []) fn();
      }
    };
    await work.routes["POST /api/work/locks"](req, res);
    return { status, dirs: text ? JSON.parse(text).dirs : null };
  };
  const sleeper = process.platform === "win32" ? "powershell -c Start-Sleep -Seconds 20" : "sleep 20";
  const bg = await call("run", { bot: "writer", command: sleeper, background: true, timeout: 30 });
  assert.equal(bg.status, 200, JSON.stringify(bg.data).slice(0, 200));
  assert.equal(bg.data.running, true);
  try {
    const held = await ask();
    assert.equal(held.status, 200, "路由要把响应写出来，不是空返函数值干等");
    assert.equal(Array.isArray(held.dirs), true);
    assert.equal(held.dirs.length, 1, "后台写型指令捂着锁，路由要报得出");
  } finally {
    await call("check", { id: bg.data.id, key: bg.data.key, stop: true, wait: 10 });
  }
  const empty = await ask();
  assert.equal(empty.dirs.length, 0, "收掉后锁要还");
});

test("写护栏：目录锁父子重叠互斥——父握着子要排，子握着父要排；不相干的仓不互相堵", async () => {
  const locks = createLocks(),
    sub = path.join(root, "sub"),
    order = [];
  mkdirSync(sub, { recursive: true });
  const releaseParent = await locks.lockDir(root),
    childQueued = locks
      .lockDir(sub)
      .then(release => (order.push("child"), release))
      .catch(error => assert.fail(`子目录的锁申请出错：${error}`)),
    // 不相干的另一个仓：与 root 不重叠，父握着也不该堵它
    freeOther = await locks.lockDir(other);
  freeOther();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(order, [], "父目录握着锁，子目录不该进得来");
  releaseParent();
  const releaseChild = await childQueued;
  assert.deepEqual(order, ["child"]);
  // 反过来：子握着，父照样要排
  const parentQueued = locks
    .lockDir(root)
    .then(release => (order.push("parent"), release))
    .catch(error => assert.fail(`父目录的锁申请出错：${error}`));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(order, ["child"], "子目录握着锁，父目录不该进得来");
  releaseChild();
  const releaseParent2 = await parentQueued;
  assert.deepEqual(order, ["child", "parent"]);
  releaseParent2();
});
test("写护栏：父子目录两条写型指令串行——子目录那条排在父目录的长指令之后，不并肩跑", async () => {
  const sub = path.join(root, "sub-serial");
  mkdirSync(sub, { recursive: true });
  // 父目录一条长指令（写 marker 前后睡一会儿），子目录一条立刻能完的写指令：
  // 串行对的话，子目录那条落笔的时刻不早于父目录指令跑完
  const sleeper = process.platform === "win32" ? "powershell -c Start-Sleep -Milliseconds 900" : "sleep 1";
  const [a, b] = await Promise.all([
    call("run", { bot: "writer", command: sleeper, timeout: 30 }),
    (async () => {
      await new Promise(resolve => setTimeout(resolve, 120));
      const started = Date.now();
      const out = await call("run", { bot: "writer", command: "echo x > nested.txt", timeout: 30 }, sub);
      return { out, started, done: Date.now() };
    })()
  ]);
  assert.equal(a.status, 200, JSON.stringify(a.data).slice(0, 200));
  assert.equal(b.out.status, 200, JSON.stringify(b.out.data).slice(0, 200));
  assert.equal(existsSync(path.join(sub, "nested.txt")), true);
  // 父目录的长指令至少跑约 900ms；子目录那条若并肩跑，几十毫秒内就完——串行对的话它至少等过了大半个长指令
  assert.ok(b.done - b.started >= 500, `子目录指令耗时 ${b.done - b.started}ms，疑似没排队`);
});

test("写护栏：只读判定桥接自己下——页面谎报 readOnly 也放不过写型指令", async () => {
  // 旧页面/乱写的页面把写型指令标成 readOnly：桥接按指令文本自判，照样拒
  const denied = await call("run", { bot: "auditor", command: "echo hi > lying.txt", readOnly: true });
  assert.equal(denied.status, 400);
  assert.match(denied.data.error, /只读/);
  assert.equal(existsSync(path.join(root, "lying.txt")), false);
  // 真只读的（没标旗标）照放
  const ok = await call("run", { bot: "auditor", command: process.platform === "win32" ? "dir" : "ls", timeout: 30 });
  assert.equal(ok.status, 200, JSON.stringify(ok.data).slice(0, 200));
});
test("写护栏：归属按会话编号反查——不带 bot 字段，只读档会话的写照样拒", async () => {
  const ROSTER2 = { bots: [{ id: "auditor", writePolicy: "readonly", activeConversationId: "c-conv-1" }] };
  const work2 = createWork({ archiveHome: () => root, workHome: () => root, toolEnv: env => env, roster: () => ROSTER2 });
  const req = Readable.from([Buffer.from(JSON.stringify({ workdir: root, conversation: "c-conv-1", path: "conv-denied.txt", content: "x" }))]);
  let status = 0,
    text = "";
  const res = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    _l: {},
    on(n, fn) {
      (this._l[n] ||= []).push(fn);
      return this;
    },
    once(n, fn) {
      return this.on(n, fn);
    },
    removeListener() {
      return this;
    },
    writeHead(code) {
      status = code;
    },
    end(chunk) {
      text = String(chunk || "");
      this.writableEnded = true;
      for (const fn of this._l.finish || []) fn();
    }
  };
  await work2.routes["POST /api/work/write"](req, res);
  assert.equal(status, 400);
  assert.match(JSON.parse(text).error, /只读/);
  assert.equal(existsSync(path.join(root, "conv-denied.txt")), false);
});
test("写护栏：桥接与页面的只读判定同尺——样例指令两边同判", async () => {
  const serverJudge = require("../../server/work/readonly.js").isReadOnlyCommand,
    f = load(["isReadOnlyCommand"]),
    samples = [
      "dir",
      "ls",
      "git status",
      "git log --oneline",
      "Get-Content a.txt",
      "echo hi > x.txt",
      "git commit -m x",
      "rm -rf x",
      "cat a.txt | grep x",
      "node --version",
      "dir; echo x",
      "Get-Content a.txt -Wait",
      "git log --output=x.txt"
    ];
  for (const command of samples)
    assert.equal(serverJudge(command), f.isReadOnlyCommand(command), `判定分歧：${command}`);
});

test("写护栏：图的写也进名册护栏——只读档拒、写型档照写认版本", async () => {
  const denied = await call("intent", { bot: "auditor", data: { nodes: [] }, base: "" });
  assert.equal(denied.status, 400);
  assert.match(denied.data.error, /只读/);
  const ok = await call("intent", { bot: "writer", data: { nodes: [] }, base: "" });
  assert.equal(ok.status, 200, JSON.stringify(ok.data).slice(0, 200));
  assert.ok(ok.data.version, "写成了要回版本");
  assert.equal(existsSync(path.join(root, ".yan", "图.json")), true);
  // 版本对不上：冲突交回，不互相覆盖
  const conflict = await call("intent", { bot: "writer", data: { nodes: [] }, base: "对不上的版本" });
  assert.equal(conflict.data.conflict, true);
});
test("票径：onJob 在溅出进程的同一刻同步回调——锁移交不等等待落定", async () => {
  const createShell = require("../../server/work/shell.js"),
    shell = createShell({ toolEnv: env => env }),
    { killTree } = require("../../server/platform.js"),
    // 短睡即可：断言只关同步性。立刻杀壳时孙进程可能还没挂进树、被 taskkill 漏收成孤儿——别让它活得比整套测试久
    sleeper = process.platform === "win32" ? "powershell -c Start-Sleep -Seconds 2" : "sleep 2";
  let captured = null;
  const pending = shell.runForeground(sleeper, root, false, 3000, undefined, "t-onjob-1", false, job => (captured = job));
  // 不等落定：溅出与回调是同步的——这正是锁能抢在响应断开之前过继给 job.ended 的根据
  assert.ok(captured, "onJob 要同步回调，等 promise 落定就晚了");
  assert.equal(typeof captured.ended?.then, "function", "job.ended 要是承诺，锁才有所依附");
  killTree(captured.child);
  await captured.ended;
  await pending.catch(() => {});
});

test("游目执行闸：桥接按名册真本拦浏览器服务——none 档会话拒，普通会话与普通服务放行到下一道", async () => {
  const createMcp = require("../../server/mcp/index.js"),
    mcp = createMcp({
      version: "test",
      toolEnv: env => env,
      roster: () => ({
        bots: [
          { id: "scribe", browserPolicy: "none", activeConversationId: "c-scribe" },
          { id: "surfer", browserPolicy: "foreground_exclusive", activeConversationId: "c-surfer" }
        ]
      })
    }),
    stage = { command: "node", args: ["x.js"], stage: {} };
  const ask = async body => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    let status = 0,
      text = "";
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      _l: {},
      on(n, fn) {
        (this._l[n] ||= []).push(fn);
        return this;
      },
      once(n, fn) {
        return this.on(n, fn);
      },
      removeListener() {
        return this;
      },
      writeHead(code) {
        status = code;
      },
      end(chunk) {
        text = String(chunk || "");
        this.writableEnded = true;
        for (const fn of this._l.finish || []) fn();
      }
    };
    await mcp.routes["POST /api/mcp/call"](req, res);
    return { status, data: JSON.parse(text || "{}") };
  };
  // none 档的会话调浏览器服务：桥接真本认得出，哪怕页面镜像还不知道自己是 Bot
  const denied = await ask({ server: "游目", config: stage, tool: "browser_tabs", conversation: "c-scribe" });
  assert.equal(denied.status, 400);
  assert.match(denied.data.error, /browserPolicy/);
  // 没报会话编号（旧页面）、或非浏览器服务、或非 none 档：这道闸都不拦（后面的登记检查照规矩办）
  for (const [label, body] of [
    ["不带会话编号", { server: "游目", config: stage, tool: "browser_tabs" }],
    ["非 none 档", { server: "游目", config: stage, tool: "browser_tabs", conversation: "c-surfer" }],
    ["none 档但普通服务", { server: "算盘", config: { command: "node" }, tool: "add", conversation: "c-scribe" }]
  ]) {
    const out = await ask(body);
    assert.equal(out.status, 400);
    assert.match(out.data.error, /未登记/, `${label} 不该被名册闸拦下`);
  }
});

// ---------- 页面侧：接管、进展回报、防环、过滤 ----------
const convOf = (extra = {}) => ({
  id: "c-1",
  title: "会话",
  messages: [],
  forks: [],
  threads: [],
  createdAt: 1,
  updatedAt: 1,
  ...extra
});
function rig(conversation, bots = [], extraConvs = []) {
  const calls = { posts: [], starts: 0 },
    f = load([
      "deliverLetter",
      "toolDefinitions",
      "botToolBlock",
      "botsCache",
      "fleetRow",
      "pendingApprovals",
      "leaseHold",
      "requestJobs",
      "fleetWriteLocks",
      "wakeWithReports",
      "mailReport",
      "takeHeldReports",
      "botOf",
      "haltConversation",
      "runTool",
      "foldRelayTail",
      "dirtyChatIds",
      "TOOLS",
      "botMemoryCache",
      "memoryOn",
      "fleet: () => TOOLS",
      `setup: (conv, calls) => {
        bootstrap = { store: { root: "/tmp/root" } };
        store = { settings: {}, conversations: [conv, ...(calls.extraConvs || [])], drafts: {}, memory: { items: [] } };
        calls.storeRef = store;
        markDirty = saveStore = saveStoreSoon = () => {};
        flushConversations = ids => {
          (calls.flushes ||= []).push(...(ids || []));
          return ids || [];
        };
        renderHistory = renderConversation = renderSendButtons = refreshSteps = renderApprovalBar = () => {};
        notifyDesktop = () => {};
        currentId = null;
        view = "chat";
        claimTurn = async () => true;
        startTurn = async (c, user, profile, options) => {
          calls.starts += 1;
          const assistant = { id: "a" + calls.starts, role: "assistant", status: "complete", content: "答" };
          if (options?.pushed) c.messages.push(assistant);
          else c.messages.push(user, assistant);
        };
        storeBridge = bridge = async (path, body) => {
          calls.posts.push({ path, body });
          if (path.endsWith("/claim")) return { claimed: true };
          if (path.endsWith("/post")) return { posted: true, id: "m-x" };
          // 名册服务端的模拟：写存进 calls.roster、读回它——saveBots 后的 syncBots 缓存刷新链路照真走
          if (path.endsWith("/api/bots/save")) {
            calls.roster = body.bots;
            return { updatedAt: 2 };
          }
          if (path.endsWith("/api/bots/load")) return { bots: calls.roster || [], updatedAt: 2 };
          if (path.endsWith("/api/work/prepare")) return { workdir: body.workdir, created: true };
          if (path.endsWith("/api/bots/memory")) return { content: "", updatedAt: 0 };
          if (path.endsWith("/api/chats/load")) {
            if (calls.loadGate) await calls.loadGate;
            // 照桥接真本 shape 包一层（server/chats.js 的 readConversationFile）：状态在 conversation 里，谁读错层级谁落空
            return {
              items: (calls.disk || [])
                .filter(item => body.ids?.includes(item.id))
                .map(item => ({ id: item.id, savedAt: 1, file: item.id + ".json", conversation: item }))
            };
          }
          return {};
        };
        pendingApprovals.clear();
        leaseHold.clear();
        activeProfile = () => ({ id: "p1" });
        quotaBlocked = () => false;
        profiles = () => [{ id: "p1", name: "模型甲" }];
        isWork = () => true;
        workRoot = () => "/w";
        availableDocuments = () => [];
        presetOf = () => null;
      }`
    ]);
  calls.extraConvs = extraConvs;
  f.setup(conversation, calls);
  f.botsCache.bots.splice(0, f.botsCache.bots.length, ...bots);
  calls.roster = bots;
  return { ...f, calls };
}
const letter = (id, extra = {}) => ({ id, to: "c-1", from: "总调度", payload: "去办一件事", postedAt: Date.now(), ...extra });

test("接管链全程：接管只登记→用户手动 halt 后放还也叫不醒（userHalted 主簿绕不过）", async () => {
  const conv = convOf({ adoptedBy: "chief-1" }),
    { deliverLetter, calls } = rig(conv);
  // 主簿接管中下的令：入册，不开工
  await deliverLetter(letter("m-1"));
  assert.equal(conv.messages.length, 1);
  assert.equal(conv.messages[0].mailId, "m-1");
  assert.equal(calls.starts, 0);
  // 用户亲手按的停 + 主簿放还：用户锁还在，来信仍只登记——主簿绕不过
  conv.userHalted = true;
  delete conv.adoptedBy;
  await deliverLetter(letter("m-2"));
  assert.equal(calls.starts, 0);
  // 用户回来发话（解锁）后，来信才再开工
  delete conv.userHalted;
  await deliverLetter(letter("m-3"));
  assert.equal(calls.starts, 1);
});
test("接管：普通会话也收得归——按标题认，放还照旧；开工前磁盘真身说不许就不开", async () => {
  const conv = convOf({ id: "c-plain", title: "账房流水" }),
    f = rig(conv, [{ id: "chief-1", role: "chief", activeConversationId: "c-chief" }]),
    adopt = f.TOOLS.get("fleet_adopt"),
    release = f.TOOLS.get("fleet_release"),
    ctx = { conversation: convOf({ id: "c-chief" }) };
  // 普通会话按标题接管
  const taken = await adopt.run({}, { bot: "账房流水" }, ctx);
  assert.equal(taken.ok, true, JSON.stringify(taken));
  assert.equal(conv.adoptedBy !== undefined, true);
  // 接管中来信只登记
  await f.deliverLetter(letter("m-a1", { to: conv.id }));
  assert.equal(f.calls.starts, 0);
  // 放还：标题与编号都认得
  const back = await release.run({}, { bot: "c-plain" }, ctx);
  assert.equal(back.ok, true);
  assert.equal(conv.adoptedBy, undefined);
  // 磁盘真身竞态：本页旧影没接管，磁盘上已被别页接管——来信不开工，旧影顺带更正
  f.calls.disk = [{ id: conv.id, adoptedBy: "chief-1" }];
  await f.deliverLetter(letter("m-a2", { to: conv.id }));
  assert.equal(f.calls.starts, 0, "磁盘真身说接管着，旧影不该开工");
  assert.equal(conv.adoptedBy, "chief-1", "旧影顺势更正");
  // 磁盘干净（无接管无叫停）才照常开工
  f.calls.disk = [{ id: conv.id }];
  delete conv.adoptedBy;
  await f.deliverLetter(letter("m-a3", { to: conv.id }));
  assert.equal(f.calls.starts, 1);
});
test("开工竞态：查盘的工夫里按停/先开一轮，落定后都不再新开工", async () => {
  const conv = convOf({ id: "c-race" }),
    f = rig(conv);
  // 场景一：查盘 await 期间用户亲手按停——内存物件同一份，落定后重读要认账
  let release;
  f.calls.loadGate = new Promise(r => (release = r));
  const d1 = f.deliverLetter(letter("m-r1", { to: conv.id }));
  await new Promise(r => setTimeout(r, 20));
  conv.userHalted = true;
  release();
  await d1;
  assert.equal(f.calls.starts, 0, "查盘期间按的停，旧快照不许开工");
  assert.equal(conv.messages.some(m => m.mailId === "m-r1"), true, "信仍要落册");
  // 场景二：查盘期间这头先手动开了一轮——再开一轮会顶掉它的 job 登记，要改走补言
  delete conv.userHalted;
  const host = { id: "a-live", role: "assistant", status: "streaming", content: "", reasoning: "", steps: [] };
  conv.messages.push({ id: "u-x", role: "user", content: "手动开的一轮" }, host);
  f.calls.loadGate = new Promise(r => (release = r));
  const d2 = f.deliverLetter(letter("m-r2", { to: conv.id }));
  await new Promise(r => setTimeout(r, 20));
  const job = { assistantId: "a-live", queue: [], reading: false };
  f.requestJobs.set(conv.id, job);
  release();
  await d2;
  assert.equal(f.calls.starts, 0, "已有一轮在跑，不许再开一轮");
  assert.equal(job.queue.length, 1, "信要改走补言递进行在跑的这一答");
  f.requestJobs.delete(conv.id);
});
test("进展回报（kind:progress）：只登记不开工；普通令照常开", async () => {
  const conv = convOf(),
    { deliverLetter, calls } = rig(conv);
  await deliverLetter(letter("m-3", { kind: "progress" }));
  assert.equal(conv.messages.length, 1);
  assert.equal(calls.starts, 0);
  await deliverLetter(letter("m-4"));
  assert.equal(calls.starts, 1);
});
test('进展回报：作答途中也只落册——不进补言队列、不碍这一答、不再醒一遭', async () => {
  const conv = convOf(),
    { deliverLetter, requestJobs } = rig(conv),
    host = { id: 'a-run', role: 'assistant', status: 'streaming', content: '', reasoning: '', steps: [] };
  conv.messages.push({ id: 'u-0', role: 'user', content: '先问' }, host);
  const job = { assistantId: 'a-run', queue: [], reading: false };
  requestJobs.set(conv.id, job);
  try {
    await deliverLetter(letter('m-p1', { kind: 'progress' }));
    // 落册（凭据在），但队列空、host 的步骤没添、这一答没被打断
    assert.equal(conv.messages.some(m => m.mailId === 'm-p1'), true, '进展要落册留影');
    assert.equal(job.queue.length, 0, '进展不进补言队列');
    assert.equal((host.steps || []).length, 0, '进展不在行迹里落补言步');
    // 普通令对照：作答途中照旧进补言队列
    await deliverLetter(letter('m-n1'));
    assert.equal(job.queue.length, 1, '普通令进补言队列');
  } finally {
    requestJobs.delete(conv.id);
  }
});

test("查盘竞态：磁盘真身在 conversation 层——裹外层的 id 壳骗不过，接管的照不开工", async () => {
  const conv = convOf({ id: "c-shape" }),
    f = rig(conv);
  // 真本形状：状态裹在 conversation 里。读错层级（直读外层）的会漏过接管照开工——这条就是防那个
  f.calls.disk = [{ id: conv.id, adoptedBy: "chief-1" }];
  await f.deliverLetter(letter("m-s1", { to: conv.id }));
  assert.equal(f.calls.starts, 0, "磁盘裹着的接管真身要认，不许开工");
  assert.equal(conv.adoptedBy, "chief-1", "旧影顺势更正");
  f.calls.disk = [{ id: conv.id, userHalted: true }];
  delete conv.adoptedBy;
  await f.deliverLetter(letter("m-s2", { to: conv.id }));
  assert.equal(f.calls.starts, 0, "磁盘裹着的停机真身也要认");
});
test("停摆封印：断答续写不替用户解封——回报照记账，userHalted 原样留着", async () => {
  const conv = convOf({ id: "c-seal" }),
    f = rig(conv),
    stepX = { id: "st-seal", name: "run_command", status: "done", title: "跑事" };
  conv.userHalted = true;
  conv.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    { id: "a-int", role: "assistant", status: "interrupted", content: "半截", steps: [stepX] }
  );
  await f.wakeWithReports(conv, [{ step: stepX, report: "后台跑完了" }]);
  assert.equal(conv.userHalted, true, "停机封印不许被自动恢复抹掉");
  assert.equal(conv.messages[1].status, "interrupted", "断答原样断着，没偷续");
  assert.equal((conv.heldReports || []).length, 1, "回报照记账，等用户回来");
});
test("重领补记：凭据丢了再补的消息沿用原信类别——进展留影还是影子，盖不住断处", async () => {
  const conv = convOf({ id: "c-rekind" }),
    f = rig(conv);
  // 头一回正经收：落册+记 mailSeen
  await f.deliverLetter(letter("m-k1", { to: conv.id, kind: "progress", payload: "进展流水" }));
  assert.equal(conv.messages.some(m => m.mailId === "m-k1" && m.mailKind === "progress"), true, "首收就带类别");
  // 凭据丢失：消息没了（收尾撤步、快照被顶），mailSeen 还在——重领走补记分支
  conv.messages = conv.messages.filter(m => m.mailId !== "m-k1");
  await f.deliverLetter(letter("m-k1", { to: conv.id, kind: "progress", payload: "进展流水" }));
  const restored = conv.messages.find(m => m.mailId === "m-k1");
  assert.ok(restored, "补记要落一条消息");
  assert.equal(restored.mailKind, "progress", "补记沿用原信类别——还是影子");
  assert.equal(f.calls.starts, 0, "补记本来就不开工");
});
test("尾部折叠：进展留影不挡空回报归并——影子留原地，空回报的账照收", async () => {
  const conv = convOf({ id: "c-fold" }),
    f = rig(conv),
    interrupted = { id: "a-int", role: "assistant", status: "interrupted", content: "半截" };
  conv.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    interrupted,
    // 空回报一答：为叫醒而起的回报，没写出东西就停了
    { id: "u-relay", role: "user", content: "回报正文", relay: [{ step: "st-1", title: "跑事", ok: true }] },
    { id: "a-empty", role: "assistant", status: "complete", content: "" },
    // 末尾压一条进展留影
    { id: "mailmsg_m-sh", role: "user", content: "进展流水", mailId: "m-sh", mailKind: "progress", relay: [{ kind: "mail", title: "w-1", ok: true }] }
  );
  f.foldRelayTail(conv, interrupted);
  assert.equal(conv.messages.some(m => m.id === "u-relay"), false, "空回报折掉");
  assert.equal(conv.messages.some(m => m.id === "a-empty"), false, "空答折掉");
  const shadow = conv.messages.find(m => m.id === "mailmsg_m-sh");
  assert.ok(shadow, "影子留在原地不折");
  assert.equal(shadow.mailId, "m-sh", "影子的凭据不丢");
  assert.equal((conv.heldReports || []).length, 1, "空回报的账照收进续写账");
  assert.equal(conv.heldReports[0].report, "回报正文");
  // 对照：末尾是正经来信（非进展）——照样整段不折
  const conv2 = convOf({ id: "c-fold2" }),
    f2 = rig(conv2),
    interrupted2 = { id: "a-int", role: "assistant", status: "interrupted", content: "半截" };
  conv2.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    interrupted2,
    { id: "u-relay", role: "user", content: "回报正文", relay: [{ step: "st-1", title: "跑事", ok: true }] },
    { id: "mailmsg_m-real", role: "user", content: "新的指令", mailId: "m-real", relay: [{ kind: "mail", title: "w-1", ok: true }] }
  );
  f2.foldRelayTail(conv2, interrupted2);
  assert.equal(conv2.messages.some(m => m.id === "u-relay"), true, "正经来信压着，什么都不折");
  assert.equal((conv2.heldReports || []).length, 0);
});
test("停摆闸按名册分堰：名册 Bot 的会话按停全拦照记下；普通对谈照老行为醒", async () => {
  const stepX = { id: "st-park", name: "run_command", status: "done", title: "跑事" };
  // 名册 Bot 的会话：按「止」是按住这只 Bot——回报不许另开一答，照记下
  const conv = convOf({ id: "c-park" }),
    f = rig(conv, [{ id: "w-1", role: "worker", activeConversationId: "c-park" }]);
  conv.userHalted = true;
  conv.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    { id: "a-stop", role: "assistant", status: "stopped", content: "半截", steps: [stepX] }
  );
  await f.wakeWithReports(conv, [{ step: stepX, report: "后台跑完了" }]);
  assert.equal(f.calls.starts, 0, "名册会话里按停，回报不许另开一答");
  const recorded = conv.messages.at(-1);
  assert.equal(recorded.role, "user", "回报照记成消息");
  assert.equal(recorded.content, "后台跑完了");
  assert.ok(recorded.relay?.length, "凭据跟着");
  // 普通对谈（无名册位）：按停只杀正在写的那一答，后台回报照醒收尾（老行为）
  const mine = convOf({ id: "c-mine" }),
    fm = rig(mine);
  mine.userHalted = true;
  mine.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    { id: "a-stop", role: "assistant", status: "stopped", content: "半截", steps: [stepX] }
  );
  await fm.wakeWithReports(mine, [{ step: stepX, report: "后台跑完了" }]);
  assert.equal(fm.calls.starts, 1, "普通对谈里自己挂的后台照醒——老行为不动");
  // 主簿接管着的：不管名册不名册都不醒
  const adopted = convOf({ id: "c-adopted" }),
    fa = rig(adopted);
  adopted.adoptedBy = "chief-1";
  adopted.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    { id: "a-x", role: "assistant", status: "complete", content: "答完了", steps: [stepX] }
  );
  await fa.wakeWithReports(adopted, [{ step: stepX, report: "后台跑完了" }]);
  assert.equal(fa.calls.starts, 0, "接管着的一律不醒");
  // 对照：名册会话没按停的，同一笔回报照开一答
  const conv2 = convOf({ id: "c-park2" }),
    f2 = rig(conv2, [{ id: "w-1", role: "worker", activeConversationId: "c-park2" }]);
  conv2.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    { id: "a-ok", role: "assistant", status: "complete", content: "答完了", steps: [stepX] }
  );
  await f2.wakeWithReports(conv2, [{ step: stepX, report: "后台跑完了" }]);
  assert.equal(f2.calls.starts, 1, "没停摆的照常开工");
});
test("磁盘真身双向：别页已放还的照开工、旧影顺势清；本页刚按的停尚在写盘的认账不开", async () => {
  const conv = convOf({ id: "c-bidir" }),
    f = rig(conv);
  // 场景一：本页旧影揣着接管标记，但磁盘上别页已放还——没在途写，以磁盘为准：开工、旧影清掉
  conv.adoptedBy = "chief-1";
  f.calls.disk = [{ id: conv.id }];
  await f.deliverLetter(letter("m-b1", { to: conv.id }));
  assert.equal(f.calls.starts, 1, "磁盘说放还了就该开工，旧影拦不住");
  assert.equal(conv.adoptedBy, undefined, "旧影的接管标记顺势清掉");
  // 场景二：本页刚按的停尚在写盘（dirtyChatIds 在账）——磁盘上还没影也认账，不开工
  const conv2 = convOf({ id: "c-inflight" }),
    f2 = rig(conv2);
  conv2.userHalted = true;
  f2.dirtyChatIds.add(conv2.id);
  f2.calls.disk = [{ id: conv2.id }];
  await f2.deliverLetter(letter("m-b2", { to: conv2.id }));
  assert.equal(f2.calls.starts, 0, "刚按的停在写盘，磁盘还没影——不许开工");
  assert.equal(conv2.userHalted, true, "在途的封印不动");
  // 场景三：接管标记得磁盘与本页都没了才算放还——磁盘仍接管着、本页没在途写的，以磁盘为准：不开、旧影更正
  const conv3 = convOf({ id: "c-still" }),
    f3 = rig(conv3);
  f3.calls.disk = [{ id: conv3.id, userHalted: true }];
  await f3.deliverLetter(letter("m-b3", { to: conv3.id }));
  assert.equal(f3.calls.starts, 0, "磁盘说停着就不开");
  assert.equal(conv3.userHalted, true, "旧影顺势补上停机");
});
test("护栏：只读档拿不到写工具与写型指令；非主簿拿不到 fleet 管理件；普通对谈不受限", () => {
  const roConv = convOf({ id: "c-ro" }),
    rigRo = rig(roConv, [{ id: "auditor", role: "worker", writePolicy: "readonly", activeConversationId: "c-ro" }]),
    names = rigRo.toolDefinitions(roConv).map(def => def.function.name);
  assert.equal(names.includes("write_file"), false);
  assert.equal(names.includes("edit_file"), false);
  assert.equal(names.includes("run_command"), true);
  // 只读档照拿寄信：回报不是写——稽核簿查出问题正要仗着它回主簿；管理六件仍不在
  assert.equal(names.includes("fleet_send"), true);
  assert.equal(names.includes("spawn_bot"), false);
  // 兜底闸：照名字硬调也拦——写工具与写型指令都过 botToolBlock；只读指令放行
  assert.match(String(rigRo.botToolBlock(rigRo.TOOLS.get("write_file"), {}, roConv) || ""), /只读/);
  assert.match(String(rigRo.botToolBlock(rigRo.TOOLS.get("run_command"), { command: "echo x > f" }, roConv) || ""), /只读/);
  assert.equal(rigRo.botToolBlock(rigRo.TOOLS.get("run_command"), { command: process.platform === "win32" ? "dir" : "ls" }, roConv), null);
  // 主簿会话：fleet 七件都在；worker 会话：寄信在（向上回差的通道），其余六件管理工具不在
  const chiefConv = convOf({ id: "c-chief" }),
    rigChief = rig(chiefConv, [{ id: "chief-1", role: "chief", activeConversationId: "c-chief" }]),
    chiefNames = rigChief.toolDefinitions(chiefConv).map(def => def.function.name);
  assert.equal(chiefNames.includes("fleet_send"), true);
  const workerConv = convOf({ id: "c-w" }),
    rigWorker = rig(workerConv, [{ id: "w-1", role: "worker", activeConversationId: "c-w" }]),
    workerNames = rigWorker.toolDefinitions(workerConv).map(def => def.function.name);
  assert.equal(workerNames.includes("fleet_send"), true, "worker 要有向上回信的通道");
  for (const managed of ["fleet_list", "fleet_read", "fleet_stop", "fleet_adopt", "fleet_release", "spawn_bot"])
    assert.equal(workerNames.includes(managed), false, `${managed} 仍是主簿专属`);
  // 普通对谈：写工具照给，fleet 一件都不给（它不在名册上）；兜底闸硬调也拦
  const plainConv = convOf({ id: "c-p" }),
    rigPlain = rig(plainConv, []),
    plainNames = rigPlain.toolDefinitions(plainConv).map(def => def.function.name);
  assert.equal(plainNames.includes("write_file"), true);
  assert.equal(plainNames.includes("fleet_send"), false);
  assert.match(String(rigPlain.botToolBlock(rigPlain.TOOLS.get("fleet_send"), {}, plainConv) || ""), /不在名册/);
});

test("回信路：worker 可寄主簿与房长，寄平级 worker 越级拒发；主簿照寄任何名册位", async () => {
  const workerConv = convOf({ id: "c-w" }),
    f = rig(workerConv, [
      { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
      { id: "lead-1", role: "lead", activeConversationId: "c-lead" },
      { id: "w-1", role: "worker", activeConversationId: "c-w" },
      { id: "w-2", role: "worker", activeConversationId: "c-w2" }
    ]),
    send = f.TOOLS.get("fleet_send"),
    ctx = { conversation: workerConv, signal: new AbortController().signal };
  // worker → 主簿 / 房长：放行，from 落 worker 自己的号
  const up = await send.run({}, { bot: "chief-1", message: "办完了", taskId: "差-1" }, ctx);
  assert.equal(up.ok, true, "寄主簿要放行");
  const post = f.calls.posts.find(item => item.path.endsWith("/post"));
  assert.equal(post.body.from, "w-1");
  const toLead = await send.run({}, { bot: "lead-1", message: "办完了", taskId: "差-1" }, ctx);
  assert.equal(toLead.ok, true, "寄房长要放行");
  // worker → 平级 worker：越级拒发，信不进箱
  const before = f.calls.posts.filter(item => item.path.endsWith("/post")).length,
    sideways = await send.run({}, { bot: "w-2", message: "你替我办", taskId: "差-2" }, ctx);
  assert.equal(sideways.ok, false);
  assert.equal(sideways.display, "越级寄信");
  assert.equal(f.calls.posts.filter(item => item.path.endsWith("/post")).length, before, "越级的信不进箱");
  // 主簿照寄任何名册位（对照）
  const chiefConv = convOf({ id: "c-chief" }),
    f2 = rig(chiefConv, [
      { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
      { id: "w-1", role: "worker", activeConversationId: "c-w" }
    ]),
    down = await f2.TOOLS.get("fleet_send").run({}, { bot: "w-1", message: "去办", taskId: "差-3" }, { conversation: chiefConv, signal: new AbortController().signal });
  assert.equal(down.ok, true, "主簿寄 worker 照旧放行");
});
test('防环：fleet_send 不挂差事编号当场拒发，信不进箱', async () => {
  const chiefConv = convOf({ id: 'c-chief' }),
    f = rig(chiefConv, [
      { id: 'chief-1', role: 'chief', activeConversationId: 'c-chief' },
      { id: 'w-1', role: 'worker', activeConversationId: 'c-w' }
    ]),
    send = f.TOOLS.get('fleet_send'),
    ctx = { conversation: chiefConv, signal: new AbortController().signal },
    out = await send.run({}, { bot: 'w-1', message: '没挂号的差' }, ctx);
  assert.equal(out.ok, false);
  assert.match(out.content, /taskId/);
  assert.equal(f.calls.posts.filter(item => item.path.endsWith('/post')).length, 0, '没挂号的信不该进箱');
});

test("重派防环：同一 taskId 派三回，第四回转人工不再递", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    f = rig(chiefConv, [
      { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
      { id: "w-1", role: "worker", activeConversationId: "c-w" }
    ]),
    send = f.TOOLS.get("fleet_send"),
    ctx = { conversation: chiefConv, signal: new AbortController().signal },
    args = { bot: "w-1", message: "接着办", taskId: "差-7" },
    step = {};
  for (let i = 0; i < 3; i++) {
    const out = await send.run(step, args, ctx);
    assert.equal(out.ok, true, `第 ${i + 1} 回`);
  }
  assert.equal(chiefConv.taskReassigns["差-7"], 3);
  const fourth = await send.run(step, args, ctx);
  assert.equal(fourth.ok, false);
  assert.equal(fourth.display, "转人工");
  assert.match(fourth.content, /人定夺/);
  // 没递第四封：post 只走了三回
  assert.equal(f.calls.posts.filter(item => item.path.endsWith("/post")).length, 3);
});
test("防环：进展回报不占重派额度——同号 progress 发多少回都不计，正经差遣照计", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    f = rig(chiefConv, [
      { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
      { id: "w-1", role: "worker", activeConversationId: "c-w" }
    ]),
    send = f.TOOLS.get("fleet_send"),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  // 同号进展发五回：账上一回都不计
  for (let i = 0; i < 5; i++) {
    const out = await send.run({}, { bot: "w-1", message: "进展流水", taskId: "差-9", kind: "progress" }, ctx);
    assert.equal(out.ok, true, `进展第 ${i + 1} 回要照常递`);
  }
  assert.equal(chiefConv.taskReassigns?.["差-9"] || 0, 0, "进展不占额度");
  // 正经差遣照计：三回之后第四回转人工
  for (let i = 0; i < 3; i++) await send.run({}, { bot: "w-1", message: "接着办", taskId: "差-9" }, ctx);
  assert.equal(chiefConv.taskReassigns["差-9"], 3);
  const fourth = await send.run({}, { bot: "w-1", message: "接着办", taskId: "差-9" }, ctx);
  assert.equal(fourth.display, "转人工");
});
test("断线恢复：末尾的进展留影不盖住断处——回报照记续写账，不另起一答", async () => {
  const conv = convOf({ id: "c-wake" }),
    f = rig(conv),
    stepX = { id: "st-1", name: "run_command", status: "done", title: "跑事" };
  // 前一答断着（error），断处底下又落了几封进展留影
  conv.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    { id: "a-int", role: "assistant", status: "error", content: "半截", steps: [stepX] },
    { id: "mailmsg_m-p9", role: "user", content: "进展流水一", mailId: "m-p9", mailKind: "progress", timestamp: 1 },
    { id: "mailmsg_m-p10", role: "user", content: "进展流水二", mailId: "m-p10", mailKind: "progress", timestamp: 2 }
  );
  await f.wakeWithReports(conv, [{ step: stepX, report: "后台跑完了" }]);
  assert.equal(f.calls.starts, 0, "断处被影子盖住也不许另起一答");
  assert.equal((conv.heldReports || []).length, 1, "回报要照续写的账记下");
  // 对照：末尾是真来信（非进展）——那是正经输入，照开新一答
  const conv2 = convOf({ id: "c-wake2" }),
    f2 = rig(conv2);
  conv2.messages.push(
    { id: "u-0", role: "user", content: "干活" },
    { id: "a-int", role: "assistant", status: "error", content: "半截", steps: [stepX] },
    { id: "mailmsg_m-n9", role: "user", content: "新的指令", mailId: "m-n9", timestamp: 1 }
  );
  await f2.wakeWithReports(conv2, [{ step: stepX, report: "后台跑完了" }]);
  assert.equal(f2.calls.starts, 1, "末尾是正经输入的照开新一答");
});
test("点卯行：待定夺的亮徽标带挂起时长；持写锁/在跑的给一键中止钮", () => {
  const conv = convOf({ id: "c-b1" }),
    f = rig(conv),
    bot = {
      id: "w-1",
      name: "誊抄",
      role: "worker",
      writePolicy: "serialized",
      driver: "native",
      activeConversationId: "c-b1",
      profileId: "p1"
    };
  // 后台请示挂了一分多钟 + 写锁在手：行上要有「待你定夺 · 时长」徽标、持写锁、中止钮、waiting 态
  f.pendingApprovals.set("ap-1", { conversationId: "c-b1", since: Date.now() - 65000 });
  f.fleetWriteLocks.push("/w");
  const row = f.fleetRow(bot);
  assert.match(row, /fleet-await/);
  assert.match(row, /待你定夺 · /);
  assert.match(row, /fleet-lock/);
  assert.match(row, /data-fleet-stop="w-1"/);
  assert.match(row, /fleet-state-text">候批/);
  // 闲着的：徽标、锁、中止钮一概没有
  f.pendingApprovals.clear();
  f.fleetWriteLocks.length = 0;
  const idle = f.fleetRow(bot);
  assert.equal(idle.includes("fleet-await"), false);
  assert.equal(idle.includes("data-fleet-stop"), false);
  assert.match(idle, /fleet-state-text">闲着/);
});

test("房长两级·工具面：房长拿管理件拿不到划转；划转只认主簿；worker 照旧一件管理件不拿", () => {
  const leadConv = convOf({ id: "c-lead" }),
    rigLead = rig(leadConv, [{ id: "lead-1", role: "lead", activeConversationId: "c-lead" }]),
    names = rigLead.toolDefinitions(leadConv).map(def => def.function.name);
  for (const managed of ["fleet_list", "fleet_read", "fleet_send", "fleet_stop", "fleet_adopt", "fleet_release", "spawn_bot"])
    assert.equal(names.includes(managed), true, `房长要拿 ${managed}`);
  assert.equal(names.includes("fleet_scope"), false, "扩圈是授权，房长拿不到");
  const chiefConv = convOf({ id: "c-chief" }),
    rigChief = rig(chiefConv, [{ id: "chief-1", role: "chief", activeConversationId: "c-chief" }]),
    chiefNames = rigChief.toolDefinitions(chiefConv).map(def => def.function.name);
  assert.equal(chiefNames.includes("fleet_scope"), true, "主簿拿得到划转");
  const workerConv = convOf({ id: "c-w" }),
    rigWorker = rig(workerConv, [{ id: "w-1", role: "worker", activeConversationId: "c-w" }]),
    workerNames = rigWorker.toolDefinitions(workerConv).map(def => def.function.name);
  for (const managed of ["fleet_list", "fleet_read", "fleet_stop", "fleet_adopt", "fleet_release", "spawn_bot", "fleet_scope"])
    assert.equal(workerNames.includes(managed), false, `worker 拿不到 ${managed}`);
  // 兜底闸：房长照名字硬调 fleet_scope 也拦
  assert.match(String(rigLead.botToolBlock(rigLead.TOOLS.get("fleet_scope"), {}, leadConv) || ""), /不是主簿/);
});

test("房长两级·圈内差遣：点名的与组牌挂上的都寄得，圈外越圈拒；向上寄主簿照放", async () => {
  const leadConv = convOf({ id: "c-lead" }),
    f = rig(leadConv, [
      { id: "lead-1", role: "lead", activeConversationId: "c-lead", scope: { botIds: ["w-1"], groups: ["文案"] } },
      { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
      { id: "w-1", role: "worker", activeConversationId: "c-w1" },
      { id: "w-2", role: "worker", activeConversationId: "c-w2", groups: ["文案"] },
      { id: "w-3", role: "worker", activeConversationId: "c-w3" },
      { id: "lead-2", role: "lead", activeConversationId: "c-l2" }
    ]),
    ctx = { conversation: leadConv, signal: new AbortController().signal },
    send = f.TOOLS.get("fleet_send");
  assert.equal((await send.run({}, { bot: "w-1", message: "去办", taskId: "差-1" }, ctx)).ok, true, "点名的入圈");
  assert.equal((await send.run({}, { bot: "w-2", message: "去办", taskId: "差-1" }, ctx)).ok, true, "组牌挂上的也入圈");
  const out = await send.run({}, { bot: "w-3", message: "去办", taskId: "差-2" }, ctx);
  assert.equal(out.ok, false, "圈外拒发");
  assert.match(out.content, /不在圈内/);
  const peer = await send.run({}, { bot: "lead-2", message: "联手", taskId: "差-3" }, ctx);
  assert.equal(peer.ok, false, "房长寄房长不通——平级相交会踢皮球");
  // 就算主簿误把房长划进房长的圈，圈验也不认——认了扁平两级就破了
  const rig2conv = convOf({ id: "c-lead" }),
    f2 = rig(rig2conv, [
      { id: "lead-1", role: "lead", activeConversationId: "c-lead", scope: { botIds: ["lead-2"], groups: [] } },
      { id: "lead-2", role: "lead", activeConversationId: "c-l2" }
    ]),
    scoped = await f2.TOOLS.get("fleet_send").run({}, { bot: "lead-2", message: "去办", taskId: "差-9" }, { conversation: rig2conv, signal: new AbortController().signal });
  assert.equal(scoped.ok, false, "划进圈的房长也差遣不得");
  assert.equal((await f2.TOOLS.get("fleet_read").run({}, { bot: "lead-2", tail: 1 }, { conversation: rig2conv, signal: new AbortController().signal })).display, "越圈");
  assert.equal((await send.run({}, { bot: "chief-1", message: "成了", taskId: "差-4" }, ctx)).ok, true, "向上寄主簿照放");
  // 翻阅与叫停同尺：圈外越圈
  assert.equal((await f.TOOLS.get("fleet_read").run({}, { bot: "w-3", tail: 1 }, ctx)).display, "越圈");
  assert.equal((await f.TOOLS.get("fleet_stop").run({}, { bot: "w-3" }, ctx)).display, "越圈");
  // 圈内照旧放得行（stop 走真驱动，会话不在册也无妨——这里只验不被越圈拦下）
  assert.notEqual((await f.TOOLS.get("fleet_read").run({}, { bot: "w-1", tail: 1 }, ctx)).display, "越圈");
});

test("房长两级·接管：房长接管普通会话越权拒——收归圈外资产只认主簿", () => {
  const leadConv = convOf({ id: "c-lead" }),
    f = rig(leadConv, [{ id: "lead-1", role: "lead", activeConversationId: "c-lead", scope: { botIds: [], groups: [] } }]),
    adopt = f.TOOLS.get("fleet_adopt"),
    out = adopt.run({}, { bot: "c-lead" }, { conversation: leadConv, signal: new AbortController().signal });
  assert.equal(out.ok, false);
  assert.equal(out.display, "越权");
  assert.match(out.content, /只认主簿/);
});

test("房长两级·立册：主簿立房长带圈；chief 立不出；房长立不出房长，立 worker 自动入圈", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    f = rig(chiefConv, [
      { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
      { id: "w-x", role: "worker", activeConversationId: "c-wx" }
    ]),
    ctx = { conversation: chiefConv, signal: new AbortController().signal },
    spawn = f.TOOLS.get("spawn_bot"),
    out = await spawn.run({}, { id: "lead-1", name: "房长甲", role: "lead", scopeBotIds: "w-x", scopeGroups: "文案" }, ctx);
  assert.equal(out.ok, true, `主簿立房长：${out.content}`);
  const saved = f.calls.posts.find(item => item.path.endsWith("/api/bots/save")),
    entry = saved.body.bots.find(bot => bot.id === "lead-1");
  assert.equal(entry.role, "lead");
  assert.deepEqual(entry.scope, { groups: ["文案"], botIds: ["w-x"] });
  const noChief = await spawn.run({}, { id: "c-2", role: "chief" }, ctx);
  assert.equal(noChief.ok, false, "主簿立不出主簿");
  assert.match(noChief.content, /点卯面板/);
  // 房长手里：lead 立不出，worker 立得且自动入圈
  const leadConv = convOf({ id: "c-lead" }),
    f2 = rig(leadConv, [{ id: "lead-1", role: "lead", activeConversationId: "c-lead", scope: { botIds: [], groups: [] } }]),
    ctx2 = { conversation: leadConv, signal: new AbortController().signal },
    spawn2 = f2.TOOLS.get("spawn_bot"),
    noLead = await spawn2.run({}, { id: "l-2", role: "lead" }, ctx2);
  assert.equal(noLead.ok, false, "房长立不出房长");
  assert.match(noLead.content, /扁平两级/);
  const won = await spawn2.run({}, { id: "w-9", name: "小九" }, ctx2);
  assert.equal(won.ok, true, `房长立 worker：${won.content}`);
  const saved2 = f2.calls.posts.find(item => item.path.endsWith("/api/bots/save")),
    leadEntry = saved2.body.bots.find(bot => bot.id === "lead-1"),
    wEntry = saved2.body.bots.find(bot => bot.id === "w-9");
  assert.equal(wEntry.role, "worker");
  assert.equal(leadEntry.scope.botIds.includes("w-9"), true, "新册自动记进房长的圈，不然立完管不着");
});

test("房长两级·划转：fleet_scope 整圈替换——点名与组牌照写，原来的一并不留", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    f = rig(chiefConv, [
      { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
      { id: "lead-1", role: "lead", activeConversationId: "c-lead", scope: { botIds: ["w-1"], groups: [] } }
    ]),
    out = await f.TOOLS.get("fleet_scope").run({}, { bot: "lead-1", botIds: "w-2, w-3", groups: "文案" }, { conversation: chiefConv, signal: new AbortController().signal });
  assert.equal(out.ok, true);
  const saved = f.calls.posts.find(item => item.path.endsWith("/api/bots/save")),
    entry = saved.body.bots.find(bot => bot.id === "lead-1");
  assert.deepEqual(entry.scope.botIds, ["w-2", "w-3"]);
  assert.deepEqual(entry.scope.groups, ["文案"]);
});

test("记事：recollect 整份写进 memoryRef 路由，翻照磁盘刷镜像；普通对谈拿不到这件", async () => {
  const workerConv = convOf({ id: "c-w" }),
    f = rig(workerConv, [{ id: "w-1", role: "worker", activeConversationId: "c-w" }]),
    recollect = f.TOOLS.get("recollect"),
    ctx = { conversation: workerConv, signal: new AbortController().signal };
  // 名册位拿得到；普通对谈拿不到
  assert.equal(f.toolDefinitions(workerConv).map(def => def.function.name).includes("recollect"), true);
  const plainConv = convOf({ id: "c-p" }),
    rigPlain = rig(plainConv, []);
  assert.equal(rigPlain.toolDefinitions(plainConv).map(def => def.function.name).includes("recollect"), false, "普通对谈没有记事簿");
  // 写：整份替换照 memory/write 路由递出，镜像顺势记下
  const out = await recollect.run({}, { text: "【要领】先查后写" }, ctx);
  assert.equal(out.ok, true);
  const posted = f.calls.posts.find(item => item.path.endsWith("/api/bots/memory/write"));
  assert.equal(posted.body.id, "w-1");
  assert.equal(posted.body.content, "【要领】先查后写");
  assert.equal(f.botMemoryCache.get("w-1").content, "【要领】先查后写");
  // 翻：照 /memory 刷一遍镜像再交回（rig 的桥回空，内容即空——但刷的路由要走对）
  const before = f.calls.posts.filter(item => item.path.endsWith("/api/bots/memory")).length;
  await recollect.run({}, {}, ctx);
  assert.equal(f.calls.posts.filter(item => item.path.endsWith("/api/bots/memory")).length, before + 1, "翻要先刷磁盘真本");
  // 名册位的会话不再进用户的记忆：remember/recall 不给了
  assert.equal(f.memoryOn(workerConv), false, "名册位不用用户的录");
  const names = f.toolDefinitions(workerConv).map(def => def.function.name);
  assert.equal(names.includes("remember"), false);
  assert.equal(names.includes("recall"), false);
});

test("换段：fleet_rotate 新会话接棒——名册指到新段、会话档照抄旧段；越圈照拦", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    workerOld = convOf({ id: "c-w-old", workdir: "E:/差事", profileId: "p1" }),
    f = rig(
      chiefConv,
      [
        { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
        { id: "w-1", role: "worker", activeConversationId: "c-w-old" }
      ],
      [workerOld]
    ),
    rotate = f.TOOLS.get("fleet_rotate"),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  const out = await rotate.run({}, { bot: "w-1" }, ctx);
  assert.equal(out.ok, true, `换段要成：${out.content}`);
  assert.match(out.content, /旧段 c-w-old 归档留存/);
  const saved = f.calls.posts.find(item => item.path.endsWith("/api/bots/save")),
    entry = saved.body.bots.find(bot => bot.id === "w-1");
  assert.notEqual(entry.activeConversationId, "c-w-old", "名册要指到新段");
  const fresh = f.calls.storeRef.conversations.find(c => c.id === entry.activeConversationId);
  assert.ok(fresh, "新段要在对话册里");
  assert.equal(fresh.workdir, "E:/差事", "写域照抄旧段");
  assert.equal(fresh.messages.length, 0, "新段是干净的一段");
  // 房长越圈照拦
  const leadConv = convOf({ id: "c-lead" }),
    f2 = rig(leadConv, [
      { id: "lead-1", role: "lead", activeConversationId: "c-lead", scope: { botIds: [], groups: [] } },
      { id: "w-1", role: "worker", activeConversationId: "c-w1" }
    ]),
    blocked = await f2.TOOLS.get("fleet_rotate").run({}, { bot: "w-1" }, { conversation: leadConv, signal: new AbortController().signal });
  assert.equal(blocked.display, "越圈");
});

test("到点回报：名册位的约无锚步也送到（换段后新段本无那一步）；普通定时无步骤照旧不送", async () => {
  const conv = convOf({ id: "c-w" }),
    f = rig(conv, [{ id: "w-1", role: "worker", activeConversationId: "c-w" }]);
  f.mailReport(conv, {
    report: "到点了，巡检",
    step: undefined,
    relay: { kind: "timer", bot: "w-1", rerouted: true, ok: true, title: "巡检", delivery: "f-bot-1" },
    profile: { id: "p1" }
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.calls.starts, 1, "名册位的到点约无锚步也要叫醒");
  // 对照：普通定时无步骤照样不送
  const plain = convOf({ id: "c-p" }),
    f2 = rig(plain, []);
  f2.mailReport(plain, {
    report: "到点了",
    step: undefined,
    relay: { kind: "timer", ok: true, title: "巡检", delivery: "f-plain-1" },
    profile: { id: "p1" }
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f2.calls.starts, 0, "普通定时无步骤不送");
});

test("换段后寄信路由到新段：主簿再寄差，投邮的落点是名册新指的会话，不是归档的旧段", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    workerOld = convOf({ id: "c-w-old" }),
    f = rig(
      chiefConv,
      [
        { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
        { id: "w-1", role: "worker", activeConversationId: "c-w-old" }
      ],
      [workerOld]
    ),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  const rotate = await f.TOOLS.get("fleet_rotate").run({}, { bot: "w-1" }, ctx);
  assert.equal(rotate.ok, true, `换段要成：${rotate.content}`);
  const freshId = (calls => calls.posts.find(p => p.path.endsWith("/api/bots/save")).body.bots.find(b => b.id === "w-1").activeConversationId)(f.calls);
  assert.notEqual(freshId, "c-w-old");
  // 换段后再寄差：投邮落点要是新段——缓存照 saveBots→syncBots 链路刷过，不能再往归档的旧段寄
  const sent = await f.TOOLS.get("fleet_send").run({}, { bot: "w-1", message: "新段接差", taskId: "差-rot-1" }, ctx);
  assert.equal(sent.ok, true, `寄信要成：${sent.content}`);
  const post = f.calls.posts.find(item => item.path.endsWith("/api/mail/post"));
  assert.equal(post.body.to, freshId, `投邮落点要指到新段 ${freshId}，不是归档的 c-w-old——寄到的是 ${post.body.to}`);
});

test("断答续写：名册位的无锚步到点回报出得了暂存——换段后新段续写不丢回报", async () => {
  // 新段末尾一条断着的答复（error）：回报先进 heldReports；开工续写时 takeHeldReports 要把它交出来
  const conv = convOf({ id: "c-w2" });
  conv.messages.push({ id: "m-err", role: "assistant", status: "error", content: "断" });
  const f = rig(conv, [{ id: "w-1", role: "worker", activeConversationId: "c-w2" }]);
  f.mailReport(conv, {
    report: "到点了",
    step: undefined,
    relay: { kind: "timer", bot: "w-1", rerouted: true, ok: true, title: "巡检", delivery: "f-held-1" },
    profile: { id: "p1" }
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(f.calls.starts, 0, "断答续写路不开新答");
  assert.equal((conv.heldReports || []).length, 1, "回报要先记在暂存");
  const job = { assistantId: "none", queue: [] },
    taken = f.takeHeldReports(conv, job);
  assert.equal(taken.length, 1, "无锚步的名册位回报要出得了暂存进本轮");
  assert.equal(job.queue.length, 1);
  // 对照：普通无步骤定时回报在入口就不收
  const plain = convOf({ id: "c-p2" });
  plain.messages.push({ id: "m-err2", role: "assistant", status: "error", content: "断" });
  const f2 = rig(plain, []);
  f2.mailReport(plain, { report: "x", step: undefined, relay: { kind: "timer", ok: true, title: "t", delivery: "f-held-2" }, profile: { id: "p1" } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal((plain.heldReports || []).length, 0, "普通无步骤定时回报在入口就不收");
});

test("换段继承用户叫停：旧段 userHalted 的名册位，新段收差只登记不开工，用户开口才放行", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    workerOld = convOf({ id: "c-w-halted", userHalted: true }),
    f = rig(
      chiefConv,
      [
        { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
        { id: "w-1", role: "worker", activeConversationId: "c-w-halted" }
      ],
      [workerOld]
    ),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  const out = await f.TOOLS.get("fleet_rotate").run({}, { bot: "w-1" }, ctx);
  assert.equal(out.ok, true, `换段要成：${out.content}`);
  const freshId = f.calls.posts.find(p => p.path.endsWith("/api/bots/save")).body.bots.find(b => b.id === "w-1").activeConversationId,
    fresh = f.calls.storeRef.conversations.find(c => c.id === freshId);
  assert.equal(fresh.userHalted, true, "用户叫停的锁要继承到新段");
  // 新段收到差事：只登记，不开工——用户的锁主簿绕不过
  const before = f.calls.starts;
  await f.deliverLetter({ id: "m-rot-1", to: freshId, from: "chief-1", taskId: "差-h", payload: "再办一件", postedAt: Date.now() });
  assert.equal(f.calls.starts, before, "叫停未解，来信只登记不叫醒");
  assert.equal(fresh.messages.length, 1, "信照记入册");
});

test("名册历史认归属：换段后旧段凭 priorConversationIds 仍是这只 Bot——除名才回到普通对谈", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    workerOld = convOf({ id: "c-w-stamp" }),
    f = rig(
      chiefConv,
      [
        { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
        { id: "w-1", role: "worker", activeConversationId: "c-w-stamp" }
      ],
      [workerOld]
    ),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  const out = await f.TOOLS.get("fleet_rotate").run({}, { bot: "w-1" }, ctx);
  assert.equal(out.ok, true, `换段要成：${out.content}`);
  const entry = f.calls.posts.find(p => p.path.endsWith("/api/bots/save")).body.bots.find(b => b.id === "w-1");
  assert.deepEqual(entry.priorConversationIds, ["c-w-stamp"], "旧段编号记进名册历史");
  // 名册历史进镜像后：旧段不再是 active，凭历史 botOf 仍认得出——写护栏、游目闸、向上回报不半路卸掉
  f.botsCache.bots.splice(0, f.botsCache.bots.length, ...f.calls.roster);
  assert.equal(f.botOf(workerOld)?.id, "w-1", "旧段收尾那程仍是这只 Bot");
  assert.equal(f.botOf(f.calls.storeRef.conversations.find(c => c.id === entry.activeConversationId))?.id, "w-1", "新段照 active 认");
  // 除名后历史失效：回到普通对谈
  f.botsCache.bots.splice(0, f.botsCache.bots.length, ...f.botsCache.bots.filter(b => b.id !== "w-1"));
  assert.equal(f.botOf(workerOld), null, "除名即回到普通对谈");
});

test("换段继承接管记名与重派账：它们约束的是这只 Bot 的差事，不是哪一段会话——换段不是清零", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    workerOld = convOf({ id: "c-w-adopted", adoptedBy: "chief-1", taskReassigns: { "差-9": 2 } }),
    f = rig(
      chiefConv,
      [
        { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
        { id: "w-1", role: "worker", activeConversationId: "c-w-adopted" }
      ],
      [workerOld]
    ),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  const out = await f.TOOLS.get("fleet_rotate").run({}, { bot: "w-1" }, ctx);
  assert.equal(out.ok, true, `换段要成：${out.content}`);
  const freshId = f.calls.posts.find(p => p.path.endsWith("/api/bots/save")).body.bots.find(b => b.id === "w-1").activeConversationId,
    fresh = f.calls.storeRef.conversations.find(c => c.id === freshId);
  assert.equal(fresh.adoptedBy, "chief-1", "接管记名跟到新段——放还之前来信只登记不开工");
  assert.deepEqual(fresh.taskReassigns, { "差-9": 2 }, "重派账跟到新段——额度不因换段重置");
  assert.notEqual(fresh.taskReassigns, workerOld.taskReassigns, "账是抄件不是同一份引用");
  // 新段接管中收到差事：只登记不开工
  const before = f.calls.starts;
  await f.deliverLetter({ id: "m-ad-1", to: freshId, from: "chief-1", taskId: "差-9", payload: "催", postedAt: Date.now() });
  assert.equal(f.calls.starts, before, "接管中来信只登记");
});

test("无锚步例外只认真换路：同段的名册位约没换路，换版后无锚步照样不送——口子不开", async () => {
  // 同段的 bot 约（relay.bot 在、rerouted 不在）：用户切了版本，挂约那一步不在眼前这条路上——
  // 这一回的结果是另一版的，不往这一版里送。换段的约（rerouted）才免锚步
  const conv = convOf({ id: "c-same" }),
    f = rig(conv, [{ id: "w-1", role: "worker", activeConversationId: "c-same" }]);
  f.mailReport(conv, {
    report: "到点了",
    step: undefined,
    relay: { kind: "timer", bot: "w-1", ok: true, title: "巡检", delivery: "f-noroute-1" },
    profile: { id: "p1" }
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.calls.starts, 0, "同段未换路的无锚步约不叫——免锚步只认 rerouted");
});

test("验权对齐名册真本：房长镜像里还在圈内的，桥接真本已收权——执行这一刻刷新，差遣被拒", async () => {
  const leadConv = convOf({ id: "c-lead" }),
    // 页面镜像：w-1 在房内圈（陈旧）；桥接真本（calls.roster）：圈已空——照真本验权要拒
    f = rig(leadConv, [
      { id: "lead-1", role: "lead", activeConversationId: "c-lead", scope: { botIds: ["w-1"], groups: [] } },
      { id: "w-1", role: "worker", activeConversationId: "c-w1" }
    ]);
  // 真本收权：模拟别页刚划转——磁盘名册里 lead-1 的圈已空
  f.calls.roster = [
    { id: "lead-1", role: "lead", activeConversationId: "c-lead", scope: { botIds: [], groups: [] } },
    { id: "w-1", role: "worker", activeConversationId: "c-w1" }
  ];
  const out = await f.runTool(
    { name: "fleet_send", arguments: JSON.stringify({ bot: "w-1", message: "去办", taskId: "差-r1" }) },
    { conversation: leadConv, signal: new AbortController().signal }
  );
  assert.equal(out.ok, false, "真本已收权，镜像里的旧圈不能作数");
  assert.match(out.content, /不在圈内/);
});

test("删除换段退下的旧段：名册位还有活的新段，继承的约不连坐收掉", async () => {
  // 旧段挂一步等着的候；名册上它已退进 priorConversationIds，新段活着
  const old = convOf({ id: "c-old-del" }),
    fresh = convOf({ id: "c-new-live" });
  old.messages.push({
    id: "m-t",
    role: "assistant",
    status: "complete",
    content: "答",
    steps: [{ id: "s-t", name: "set_timer", status: "done", timer: { state: "waiting", id: "t-9" } }]
  });
  const f = rig(old, [
    { id: "w-1", role: "worker", activeConversationId: "c-new-live", priorConversationIds: ["c-old-del"] }
  ], [fresh]);
  f.haltConversation("c-old-del", { removing: true });
  const cancels = f.calls.posts.filter(p => p.path.includes("/api/timer/cancel"));
  assert.equal(cancels.length, 0, "名册位有活段的，删除旧段不收继承的约");
  // 对照：普通会话删除照收
  const plain = convOf({ id: "c-plain-del" });
  plain.messages.push({
    id: "m-t2",
    role: "assistant",
    status: "complete",
    content: "答",
    steps: [{ id: "s-t2", name: "set_timer", status: "done", timer: { state: "waiting", id: "t-10" } }]
  });
  const f2 = rig(plain, []);
  f2.haltConversation("c-plain-del", { removing: true });
  // cancelRetiredTimer 是异步发的——等它一拍
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f2.calls.posts.filter(p => p.path.includes("/api/timer/cancel")).length, 1, "普通会话删除照收不误");
});

test("换段先落新段再发名册：名册指针不到达早于会话落盘的空窗", async () => {
  const chiefConv = convOf({ id: "c-chief" }),
    workerOld = convOf({ id: "c-w-ord" }),
    f = rig(
      chiefConv,
      [
        { id: "chief-1", role: "chief", activeConversationId: "c-chief" },
        { id: "w-1", role: "worker", activeConversationId: "c-w-ord" }
      ],
      [workerOld]
    ),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  const out = await f.TOOLS.get("fleet_rotate").run({}, { bot: "w-1" }, ctx);
  assert.equal(out.ok, true, `换段要成：${out.content}`);
  const freshId = f.calls.posts.find(p => p.path.endsWith("/api/bots/save")).body.bots.find(b => b.id === "w-1").activeConversationId;
  assert.ok((f.calls.flushes || []).includes(freshId), "新段要先经强制落盘队列，名册才发出去");
});

test("spawn_bot 立册即备工作目录：workRoot 非空时照真调 prepare，书吏首件工具不必是文件工具", async () => {
  const chiefConv = convOf({ id: "c-chief-prep" }),
    f = rig(chiefConv, [{ id: "chief-1", role: "chief", activeConversationId: "c-chief-prep" }]),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  const out = await f.TOOLS.get("spawn_bot").run(
    { title: "" },
    { name: "青笺", instructions: "办差", workRoot: "D:/x/scratch/c-chief/qingjian" },
    ctx
  );
  assert.equal(out.ok, true, `立册要成：${out.content}`);
  const prep = f.calls.posts.find(p => p.path.endsWith("/api/work/prepare"));
  assert.ok(prep, "立册要调 prepare 备目录");
  assert.equal(prep.body.workdir, "D:/x/scratch/c-chief/qingjian", "备的就是 workRoot 指的那层");
});

test("spawn_bot 未指 workRoot 不备目录：空 workdir 走普通会话的懒备路", async () => {
  const chiefConv = convOf({ id: "c-chief-noprep" }),
    f = rig(chiefConv, [{ id: "chief-1", role: "chief", activeConversationId: "c-chief-noprep" }]),
    ctx = { conversation: chiefConv, signal: new AbortController().signal };
  const out = await f.TOOLS.get("spawn_bot").run({ title: "" }, { name: "无根", instructions: "办差" }, ctx);
  assert.equal(out.ok, true, `立册要成：${out.content}`);
  assert.ok(!f.calls.posts.some(p => p.path.endsWith("/api/work/prepare")), "空 workdir 不空备");
});
