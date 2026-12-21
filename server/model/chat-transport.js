"use strict";
// Endpoint capabilities are independent of the chat wire protocol.
const { randomUUID, createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
let version = "unknown";
try {
  version = String(JSON.parse(readFileSync(path.join(__dirname, "../../package.json"), "utf8")).version || "unknown");
} catch {}
const CHAT_TRANSPORT_PRESETS = [
  { origin: "https://opencode.ai", pathPrefix: "/inference/go/", sessionHeader: "x-opencode-session", identifyClient: true }
];
function endpointCapabilities(endpoint) {
  const u = new URL(endpoint);
  return CHAT_TRANSPORT_PRESETS.find(p => u.origin === p.origin && u.pathname.startsWith(p.pathPrefix)) || null;
}
function sessionValue(raw) {
  // A valid stable ID is reused. Noncanonical input is not silently collapsed.
  const s = String(raw || "");
  if (/^[\w.-]{1,128}$/.test(s)) return s;
  return s ? "ses_yan_" + createHash("sha256").update(s).digest("hex") : "ses_yan_" + randomUUID();
}
function chatTransport(endpoint, config, headers) {
  const cap = endpointCapabilities(endpoint);
  if (!cap) return { headers };
  return {
    headers: {
      ...headers,
      ...(cap.identifyClient ? { "User-Agent": "Yan/" + version } : {}),
      ...(cap.sessionHeader ? { [cap.sessionHeader]: sessionValue(config.sessionId) } : {})
    },
    // Do not carry endpoint-specific identifiers to unverified redirected origins.
    // Fail visibly rather than replay requests or silently switch billing path.
    redirect: "manual"
  };
}
module.exports = { chatTransport, endpointCapabilities, sessionValue };
