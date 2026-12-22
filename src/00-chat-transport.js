// 通用对话端点能力的共同约束（供页面与桥接复用）。这里只允许声明会话标识的头名和本应用标识开关，不接受任意请求头值。
function sessionHeaderName(value) {
  const name = String(value || "")
    .trim()
    .toLowerCase();
  if (name.length > 64 || name.startsWith("x-yan-")) return "";
  return /^(?:session-id|x-(?:[a-z0-9]+-)*session(?:-id)?)$/.test(name) ? name : "";
}
function chatTransportScope(baseUrl, api) {
  const base = String(baseUrl || "").trim(),
    protocol = String(api || "openai")
      .trim()
      .toLowerCase();
  if (!["openai", "siliconflow", "anthropic"].includes(protocol)) return null;
  try {
    const url = new URL(base);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) return null;
    return { baseUrl: base, api: protocol };
  } catch {
    return null;
  }
}
/** @param {any} declared */
function scopedChatTransport(declared, baseUrl, api) {
  if (!declared) return null;
  // 地址或接口 改过，旧声明不再适用。比较实际配置而不是只比较域名。
  const scope = chatTransportScope(baseUrl, api);
  if (!scope || declared.baseUrl !== scope.baseUrl || declared.api !== scope.api) return null;
  const header = sessionHeaderName(declared.sessionHeader);
  if ((declared.sessionHeader && !header) || (declared.identifyClient !== undefined && typeof declared.identifyClient !== "boolean"))
    throw Error("会话能力只接受合法会话头名及客户端标识开关");
  return header || declared.identifyClient === true
    ? { ...scope, sessionHeader: header, identifyClient: declared.identifyClient === true }
    : null;
}
if (typeof module === "object" && module.exports) module.exports = { sessionHeaderName, chatTransportScope, scopedChatTransport };
