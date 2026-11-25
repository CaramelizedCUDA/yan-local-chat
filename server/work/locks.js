// 言 · 桥接 · 执事的写锁
"use strict";
const fs = require("node:fs");
const path = require("node:path");

// ---- 并行帮手共用一个目录时的写锁：同一文件的写入 / 修改按先后排队（edit 的读—改—写在锁内，不会互相覆盖），不同文件照常并行。
// run_command 不拿锁：对谈的工作目录都是卷宗，一把整目录的锁会让所有对话、所有帮手的指令与写入排成一队，
// 一条长指令（或子进程拖着没关输出、等到超时的）就把别处全卡住。指令与 edit 恰好同时改同一个文件的少见情形，
// 由 edit 的原文比对兜着——对不上就报错重读，不会悄悄盖掉
class Mutex {
  constructor() {
    this.held = false;
    this.queue = [];
  }
  // signal：请求那头停了（页面点停止、断线）——还在排队就出队，排到时已停就随手还锁；两种都以「已停止」落空，不再去动文件
  acquire(signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(stopped());
      const onAbort = () => {
        const at = this.queue.indexOf(entry);
        if (at < 0) return;
        this.queue.splice(at, 1);
        reject(stopped());
      };
      const entry = release => {
        signal?.removeEventListener("abort", onAbort);
        if (!signal?.aborted) return resolve(release);
        release();
        reject(stopped());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(entry);
      this.pump();
    });
  }
  pump() {
    if (this.held || !this.queue.length) return;
    this.held = true;
    let released = false;
    this.queue.shift()(() => {
      if (released) return;
      released = true;
      this.held = false;
      this.pump();
    });
  }
}
const stopped = () => Object.assign(Error("已停止"), { stopped: true });
module.exports = function createLocks() {
  const pathLocks = new Map();
  // Windows 与 macOS 默认都不分大小写；分大小写的盘上只差大小写的两个文件多排一回队，无妨
  const lockKey = file => file.toLowerCase();
  // 同一个文件有几种写法（目录链接、junction、符号链接）：按真实路径认锁，不然两条路各拿一把、同时改同一份。
  // 还不存在的文件取最深一层在的上级的真实路径，再把余下几段接回去
  async function canonical(file) {
    const rest = [];
    for (let dir = file; ; ) {
      try {
        return path.join(await fs.promises.realpath(dir), ...rest);
      } catch {
        const up = path.dirname(dir);
        if (up === dir) return file;
        rest.unshift(path.basename(dir));
        dir = up;
      }
    }
  }
  // 取一个键的独占锁；返回一次性的释放函数。没人握着、也没人排队的锁随手清掉
  async function lockAt(key, signal) {
    let lock = pathLocks.get(key);
    if (!lock) pathLocks.set(key, (lock = new Mutex()));
    const forget = () => {
      if (pathLocks.get(key) === lock && !lock.held && !lock.queue.length) pathLocks.delete(key);
    };
    try {
      const release = await lock.acquire(signal);
      return () => {
        release();
        forget();
      };
    } catch (error) {
      forget();
      throw error;
    }
  }
  // 写一个文件：该路径的独占锁
  async function lockFile(file, signal) {
    return lockAt(lockKey(await canonical(file)), signal);
  }
  // ---- 名册写护栏的串行锁：serialized（worktree 暂同）档位的 Bot 写同一目录时按真实路径排队。
  // 重叠即互斥：父目录握着锁，子目录就得排（反之亦然）——锁的是一整棵子树的写权，精确匹配认不出
  // 父子嵌套，会放两条写同时进同一片目录。只读的不取锁——稽核只看不写，不该挡写型的队。
  // 与文件锁分两路：文件锁按精确键排 Mutex 足够（同一份文件的写法有限），目录锁得按重叠关系排——
  // 持锁集合 + FIFO 队列逐个扫，与任何持锁键重叠的继续排，不重叠的跳过先放（不同仓的写不该互相堵）
  const dirHeld = new Set(),
    dirQueue = [];
  // a 在 b 里（或就是 b）：b 结尾带分隔符的是盘符根，直接前缀就是
  const dirInside = (a, b) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
  const dirsOverlap = (a, b) => dirInside(a, b) || dirInside(b, a);
  function pumpDirs() {
    // 逐个扫：队里第一个不与任何持锁键重叠的放行，重叠的留在队里等下一巡。
    // 先摘出队再 grant——grant 里若因中止当场还锁会重入这里，摘过了就不会重放
    for (;;) {
      const at = dirQueue.findIndex(entry => ![...dirHeld].some(held => dirsOverlap(held, entry.key)));
      if (at < 0) return;
      const [entry] = dirQueue.splice(at, 1);
      dirHeld.add(entry.key);
      entry.grant();
    }
  }
  function acquireDir(key, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(stopped());
      const entry = {
        key,
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          // 排到的那一刻已停：到手的锁随手还掉，以「已停止」落空，不去动目录
          if (signal?.aborted) {
            releaseDirKey(key);
            reject(stopped());
            return;
          }
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            releaseDirKey(key);
          });
        }
      };
      const onAbort = () => {
        const at = dirQueue.indexOf(entry);
        if (at < 0) return;
        dirQueue.splice(at, 1);
        reject(stopped());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      dirQueue.push(entry);
      pumpDirs();
    });
  }
  function releaseDirKey(key) {
    dirHeld.delete(key);
    pumpDirs();
  }
  async function lockDir(dir, signal) {
    return acquireDir(lockKey(await canonical(dir)), signal);
  }
  return { lockFile, lockDir, canonical, heldDirs: () => [...dirHeld], queuedDirs: () => dirQueue.length };
};
