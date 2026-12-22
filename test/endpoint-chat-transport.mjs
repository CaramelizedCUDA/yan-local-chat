// 通用端点能力（真正页面输入、存盘和地址/协议切换）。网络安全边界见 opencode-session.test.mjs 的真实 HTTP 用例。
import { connect, check, sleep, PAGE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(500);
await evalJs(`localStorage.setItem("yan-chat-v1", JSON.stringify({
  version: 5, settings: { name:"测", theme:"light", inkMotion:"off", mode:"chat", activeProfileId:"p1", autoTitle:false },
  profiles: [{id:"p1",name:"custom",api:"openai",baseUrl:"http://127.0.0.1:8798/v1",model:"fake",apiKey:"synthetic",quota:"",usedTokens:0}],
  conversations:[],library:[],drafts:{}
})); true`);
await send("Page.navigate", { url: PAGE });
await sleep(1200);
const card = `document.querySelector('[data-profile-card="p1"]')`,
  header = `${card}.querySelector('[data-session-header]')`,
  identify = `${card}.querySelector('[data-identify-client]')`,
  state = "__yanState().profiles[0].chatTransport";
async function openCard() {
  await evalJs(`document.querySelector("#openSettings").click(); true`);
  await sleep(150);
  await evalJs(`document.querySelector('.tab-btn[data-tab="models"]').click(); true`);
  await waitFor(card, 5000);
  await evalJs(`${card}.open=true; ${card}.querySelector(".profile-advanced").open=true; true`);
}
const setHeader = value => evalJs(`${header}.value=${JSON.stringify(value)}; ${header}.dispatchEvent(new Event("input")); true`);
try {
  await openCard();
  check(
    "ordinary profile has blank opt-in capability",
    (await evalJs(`${header}.value === "" && !${identify}.checked && !${state}`)) === true
  );
  await setHeader("X-New-Vendor-Session-Id");
  await evalJs(`${identify}.checked=true; ${identify}.dispatchEvent(new Event("change")); true`);
  check(
    "settings save normalized scoped declaration",
    (await evalJs(
      `${state}.sessionHeader === "x-new-vendor-session-id" && ${state}.identifyClient && ${state}.baseUrl.endsWith("/v1") && ${state}.api === "openai"`
    )) === true
  );
  await evalJs("__yanSave(); true");
  await sleep(1000);
  await send("Page.navigate", { url: PAGE });
  await sleep(1000);
  await openCard();
  check(
    "saved declaration restored after reload",
    (await evalJs(
      `${header}.value === "x-new-vendor-session-id" && ${identify}.checked && ${state}.sessionHeader === "x-new-vendor-session-id"`
    )) === true
  );
  await evalJs(
    `const urlInput=${card}.querySelector('[data-field="baseUrl"]'); urlInput.value="http://127.0.0.1:8798/other"; urlInput.dispatchEvent(new Event("input")); true`
  );
  check(
    "editing Base URL clears both declaration controls and data",
    (await evalJs(`${header}.value === "" && !${identify}.checked && !${state}`)) === true
  );
  await setHeader("Cookie");
  check(
    "invalid header is visible and never stored",
    (await evalJs(`${header}.getAttribute("aria-invalid")==="true" && ${header}.validity.customError && !${state}`)) === true
  );
  await setHeader("x-session-id");
  check(
    "valid replacement is stored and clears validation",
    (await evalJs(`${state}.sessionHeader==="x-session-id" && !${header}.validity.customError`)) === true
  );
  await evalJs(`${card}.querySelector('[data-choice-field="api"][data-value="anthropic"]').click(); true`);
  await sleep(300);
  check(
    "changing protocol clears previous declaration",
    (await evalJs(`! ${state} && ${header}.value==="" && !${identify}.checked`)) === true
  );

  // 模拟另一页配置先到，本页旧卡片还没刷新。不能把旧卡片的能力挂到看不见的新地址。
  await evalJs('__yanState().profiles[0].baseUrl="http://127.0.0.1:8798/synced"; true');
  await setHeader("x-session-id");
  check(
    "stale card cannot declare for a remotely updated endpoint",
    (await evalJs(`!${state} && ${card}.querySelector('[data-field="baseUrl"]').value.endsWith("/synced")`)) === true
  );
} finally {
  await close();
}
