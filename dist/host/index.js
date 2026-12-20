// src/host/bridge.ts
import { createHash as createHash2, randomBytes as randomBytes2 } from "node:crypto";

// src/host/openai-chatgpt-oauth.ts
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
var OPENAI_CHATGPT_AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize";
var OPENAI_CHATGPT_TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
var OPENAI_CHATGPT_DYNAMIC_CLIENT_ID = "dynamic_agent_client";
var OPENAI_CHATGPT_AGENT_NAME_HINT = "Pi";
var OPENAI_CHATGPT_RESOURCE = "https://api.openai.com/v1";
var OPENAI_CHATGPT_CALLBACK_HOST = "127.0.0.1";
var OPENAI_CHATGPT_CALLBACK_PORT = 1455;
var OPENAI_CHATGPT_CALLBACK_PATH = "/auth/callback";
var OPENAI_CHATGPT_REDIRECT_URI = `http://${OPENAI_CHATGPT_CALLBACK_HOST}:${OPENAI_CHATGPT_CALLBACK_PORT}${OPENAI_CHATGPT_CALLBACK_PATH}`;
var OPENAI_CHATGPT_DIRECT_TOKEN_SCOPE = "chatgpt.tokens.use.direct";
var OPENAI_CHATGPT_SCOPE = `openid profile email offline_access resource.invoke ${OPENAI_CHATGPT_DIRECT_TOKEN_SCOPE}`;
var OPENAI_CHATGPT_EXPIRY_MARGIN_MS = 18e4;
var OPENAI_DEVICE_ID_RECORD_KEY = "pi-ai-oauth/openai-device-id";
var UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function abortError(reason) {
  const message = typeof reason === "string" && reason.trim() !== "" ? reason : "Login cancelled";
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}
function throwIfAborted(signal) {
  if (signal.aborted) throw abortError(signal.reason);
}
function requireTokenString(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`OpenAI OAuth token response has invalid ${field}`);
  }
  return value;
}
function readDeviceId(record) {
  if (record === void 0 || record.kind !== "grant" || !isPlainRecord(record.payload)) return void 0;
  const value = record.payload.deviceId;
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) return void 0;
  return value.toLowerCase();
}
async function getOrCreateOpenAIDeviceId(credentials) {
  let generated;
  const stored = await credentials.modifyRecord(OPENAI_DEVICE_ID_RECORD_KEY, async (current) => {
    if (readDeviceId(current) !== void 0) return current;
    generated = randomUUID();
    return { kind: "grant", payload: { deviceId: generated } };
  });
  const resolved = readDeviceId(stored) ?? generated;
  if (resolved === void 0) {
    throw new Error("Sign in with ChatGPT requires a device ID (UUID) for this installation");
  }
  return resolved;
}
function openAIAgentHostId(deviceId) {
  if (!UUID_PATTERN.test(deviceId)) {
    throw new Error("Sign in with ChatGPT requires a device ID (UUID) for this installation");
  }
  return `urn:uuid:${deviceId.toLowerCase()}`;
}
function decodeJwtPayload(token) {
  const parts = token.split(".");
  const encoded = parts[1];
  if (encoded === void 0 || encoded === "") return void 0;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return isPlainRecord(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function metadataFromIdToken(idToken, expectedNonce) {
  const payload = decodeJwtPayload(idToken);
  if (payload === void 0) throw new Error("Invalid OpenAI ID token");
  if (payload.nonce !== expectedNonce) throw new Error("OpenAI ID token nonce mismatch");
  const metadata = {};
  const auth = payload["https://api.openai.com/auth"];
  if (isPlainRecord(auth)) {
    if (typeof auth.chatgpt_account_id === "string" && auth.chatgpt_account_id !== "") {
      metadata.accountId = auth.chatgpt_account_id;
    }
    if (typeof auth.chatgpt_plan_type === "string" && auth.chatgpt_plan_type !== "") {
      metadata.planType = auth.chatgpt_plan_type;
    }
  }
  const profile = payload["https://api.openai.com/profile"];
  const email = isPlainRecord(profile) && typeof profile.email === "string" ? profile.email : typeof payload.email === "string" ? payload.email : void 0;
  if (email !== void 0 && email !== "") metadata.email = email;
  if (typeof payload.sub === "string" && payload.sub !== "") metadata.sub = payload.sub;
  return metadata;
}
function authorizationResultFromCallback(url, expectedState) {
  const state = url.searchParams.get("state");
  if (state === null || state === "") throw new Error("Missing OAuth state");
  if (state !== expectedState) throw new Error("OAuth state mismatch");
  const code = url.searchParams.get("code");
  if (code === null || code === "") throw new Error("Missing authorization code");
  const clientId = url.searchParams.get("client_id")?.trim();
  if (clientId === void 0 || clientId === "") {
    throw new Error("Callback missing client ID");
  }
  return { code, clientId };
}
function authorizationResultFromManualInput(input, expectedState, redirectUri) {
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Paste the full callback URL");
  }
  const expected = new URL(redirectUri);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname) {
    throw new Error(`Callback URL must start with ${redirectUri}`);
  }
  const error = url.searchParams.get("error");
  if (error !== null && error !== "") {
    throw new Error(`ChatGPT authorization failed: ${error}`);
  }
  return authorizationResultFromCallback(url, expectedState);
}
function escapeHtml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
function pageHtml(title, message, details) {
  const detailBlock = details === void 0 ? "" : `<p>${escapeHtml(details)}</p>`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    ${detailBlock}
  </main>
</body>
</html>`;
}
function sendHtml(response, status, body) {
  if (response.writableEnded) return;
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(body);
}
function startCallbackServer(expectedState, callbackPath, host, port) {
  return new Promise((resolve, reject) => {
    let resolveResult = () => {
    };
    let rejectResult = () => {
    };
    const result = new Promise((resolvePromise, rejectPromise) => {
      resolveResult = resolvePromise;
      rejectResult = rejectPromise;
    });
    const handleRequest = (request, response) => {
      try {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        if (url.pathname !== callbackPath) {
          sendHtml(response, 404, pageHtml("Authentication failed", "Callback route not found."));
          return;
        }
        const state = url.searchParams.get("state");
        if (state === null || state === "") {
          sendHtml(response, 400, pageHtml("Authentication failed", "Missing OAuth state"));
          return;
        }
        if (state !== expectedState) {
          sendHtml(response, 400, pageHtml("Authentication failed", "OAuth state mismatch"));
          return;
        }
        const error = url.searchParams.get("error");
        if (error !== null && error !== "") {
          sendHtml(response, 400, pageHtml(
            "Authentication failed",
            "ChatGPT was not connected.",
            `Error: ${error}`
          ));
          rejectResult(new Error(`ChatGPT authorization failed: ${error}`));
          return;
        }
        let authorizationResult;
        try {
          authorizationResult = authorizationResultFromCallback(url, expectedState);
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : "Invalid callback";
          sendHtml(response, 400, pageHtml("Authentication failed", message));
          return;
        }
        sendHtml(response, 200, pageHtml(
          "Authentication successful",
          "Signed in. You can close this window."
        ));
        resolveResult(authorizationResult);
      } catch {
        sendHtml(response, 500, pageHtml("Authentication failed", "Internal error while processing the callback."));
      }
    };
    const server = createServer(handleRequest);
    const onListening = () => {
      server.removeListener("error", onError);
      server.on("error", (error) => {
        rejectResult(error instanceof Error ? error : new Error(String(error)));
      });
      const address = server.address();
      const boundPort = typeof address === "object" && address !== null ? address.port : port;
      resolve({ server, port: boundPort, result });
    };
    const onError = (error) => {
      server.removeListener("listening", onListening);
      const code = error.code;
      if (code === "EADDRINUSE") {
        reject(new Error(
          `Port ${port} is in use. Cancel the other login and try again.`
        ));
        return;
      }
      reject(error);
    };
    server.once("listening", onListening);
    server.once("error", onError);
    server.listen(port, host);
  });
}
async function requestToken(body, signal, tokenUrl, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(tokenUrl, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded"
      },
      body,
      signal
    });
  } catch (error) {
    if (signal.aborted) throw abortError(signal.reason);
    throw error;
  }
  if (!response.ok) {
    throw new Error(`OpenAI OAuth token request failed with status ${response.status}`);
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("OpenAI OAuth token response must be a JSON object");
  }
  if (!isPlainRecord(data)) throw new Error("OpenAI OAuth token response must be a JSON object");
  return data;
}
function credentialFromTokenResponse(token, clientId, expiryMarginMs, expectedNonce) {
  const access = requireTokenString(token.access_token, "access_token");
  const refresh = requireTokenString(token.refresh_token, "refresh_token");
  const idToken = requireTokenString(token.id_token, "id_token");
  const scope = requireTokenString(token.scope, "scope");
  const expiresIn = token.expires_in;
  if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error("OpenAI OAuth token response has invalid expires_in");
  }
  const scopes = scope.trim().split(/\s+/).filter(Boolean);
  if (!scopes.includes(OPENAI_CHATGPT_DIRECT_TOKEN_SCOPE)) {
    throw new Error(`OpenAI OAuth grant did not include ${OPENAI_CHATGPT_DIRECT_TOKEN_SCOPE}`);
  }
  const grant = {
    type: "oauth",
    access,
    refresh,
    expires: Date.now() + expiresIn * 1e3 - expiryMarginMs,
    clientId,
    scopes
  };
  return { grant, metadata: metadataFromIdToken(idToken, expectedNonce) };
}
async function loginOpenAIChatGPT(interaction, options) {
  const flowSignal = interaction.signal ?? new AbortController().signal;
  throwIfAborted(flowSignal);
  const deviceId = await getOrCreateOpenAIDeviceId(options.credentials);
  throwIfAborted(flowSignal);
  const hostId = openAIAgentHostId(deviceId);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const callbackHost = options.callbackHost ?? OPENAI_CHATGPT_CALLBACK_HOST;
  const callbackPort = options.callbackPort ?? OPENAI_CHATGPT_CALLBACK_PORT;
  const requestedRedirectUri = options.redirectUri;
  const callbackPath = requestedRedirectUri !== void 0 ? new URL(requestedRedirectUri).pathname : OPENAI_CHATGPT_CALLBACK_PATH;
  const manualAbort = new AbortController();
  let callback;
  try {
    callback = await startCallbackServer(state, callbackPath, callbackHost, callbackPort);
    const redirectUri = requestedRedirectUri ?? `http://${callbackHost}:${callback.port}${callbackPath}`;
    const authorizationUrl = new URL(options.authorizeUrl ?? OPENAI_CHATGPT_AUTHORIZE_URL);
    authorizationUrl.search = new URLSearchParams({
      client_id: OPENAI_CHATGPT_DYNAMIC_CLIENT_ID,
      agent_name_hint: options.agentName ?? OPENAI_CHATGPT_AGENT_NAME_HINT,
      ext_agent_host_id: hostId,
      response_type: "code",
      redirect_uri: redirectUri,
      resource: options.resource ?? OPENAI_CHATGPT_RESOURCE,
      scope: OPENAI_CHATGPT_SCOPE,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      nonce
    }).toString();
    interaction.notify({
      message: "Open the link below to sign in.",
      url: authorizationUrl.toString()
    });
    const promptSignal = AbortSignal.any([manualAbort.signal, flowSignal]);
    const manualCode = interaction.prompt({
      kind: "secret",
      message: "Paste redirect URL",
      placeholder: redirectUri,
      signal: promptSignal
    }).then((input) => authorizationResultFromManualInput(input, state, redirectUri));
    const authorization = await Promise.race([callback.result, manualCode]);
    throwIfAborted(flowSignal);
    interaction.notify({ message: "Exchanging code\u2026" });
    const token = await requestToken(new URLSearchParams({
      grant_type: "authorization_code",
      client_id: authorization.clientId,
      code: authorization.code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: options.resource ?? OPENAI_CHATGPT_RESOURCE
    }), flowSignal, options.tokenUrl ?? OPENAI_CHATGPT_TOKEN_URL, options.fetch ?? fetch);
    throwIfAborted(flowSignal);
    return credentialFromTokenResponse(
      token,
      authorization.clientId,
      options.expiryMarginMs ?? OPENAI_CHATGPT_EXPIRY_MARGIN_MS,
      nonce
    );
  } catch (error) {
    if (flowSignal.aborted) throw abortError(flowSignal.reason);
    throw error;
  } finally {
    manualAbort.abort();
    if (callback !== void 0) {
      callback.server.close();
      callback.server.closeAllConnections();
    }
  }
}

// src/host/bridge.ts
var PI_AI_SCOPE = "llm-pi-ai";
var OPENAI_FLOW_KEY = "llm-pi-ai/openai";
var OPENAI_CODEX_FLOW_KEY = "llm-pi-ai/openai-codex";
var OPENAI_SIWC_LABEL = "OpenAI (SIWC)";
var OPENAI_SIWC_METHOD_LABEL = "Sign in with ChatGPT";
var VAULT_SCOPE = "pi-ai-oauth";
var KEY_SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/;
var SLOT_ID_PATTERN = /^[a-z0-9]{4,32}$/;
var BridgeError = class extends Error {
  code;
  status;
  constructor(code, message, status) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.status = status;
  }
};
function isPlainRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isPiAiKey(key) {
  const segments = key.split("/");
  return segments.length === 2 && segments[0] === PI_AI_SCOPE && segments[1] !== void 0 && KEY_SEGMENT_PATTERN.test(segments[1]);
}
function isValidSlotId(slotId) {
  return SLOT_ID_PATTERN.test(slotId);
}
function isValidCredentialKey(key) {
  const segments = key.split("/");
  return segments.length === 2 && segments.every((segment) => KEY_SEGMENT_PATTERN.test(segment));
}
function providerOf(key) {
  return key.slice(PI_AI_SCOPE.length + 1);
}
function vaultKeyFor(provider, slotId) {
  return `${VAULT_SCOPE}/${provider}-${slotId}`;
}
function parseVaultSlotId(vaultKey, provider) {
  if (!isValidCredentialKey(vaultKey)) return void 0;
  const prefix = `${VAULT_SCOPE}/${provider}-`;
  if (!vaultKey.startsWith(prefix)) return void 0;
  const slotId = vaultKey.slice(prefix.length);
  return SLOT_ID_PATTERN.test(slotId) ? slotId : void 0;
}
function abortError2(message = "The operation was aborted") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}
function isAbortError(error) {
  return error instanceof Error && (error.name === "AbortError" || error.name === "AbortSignal");
}
function failureMessage(error) {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const trimmed = message.trim();
  return (trimmed === "" ? "Authorization failed" : trimmed).slice(0, 500);
}
function noticeSnapshot(notice) {
  const snapshot = { message: typeof notice.message === "string" ? notice.message : "" };
  if (typeof notice.url === "string" && notice.url !== "") snapshot.url = notice.url;
  if (typeof notice.code === "string" && notice.code !== "") snapshot.code = notice.code;
  return snapshot;
}
function clonePrompt(prompt) {
  const clone = { id: prompt.id, kind: prompt.kind, message: prompt.message };
  if (prompt.placeholder !== void 0) clone.placeholder = prompt.placeholder;
  if (prompt.options !== void 0) clone.options = prompt.options.map((option) => ({ ...option }));
  return clone;
}
function decodeJwtPayload2(token) {
  const parts = token.split(".");
  const encoded = parts[1];
  if (encoded === void 0 || encoded === "") return void 0;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return isPlainRecord2(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function decodeCredentialClaims(access) {
  if (typeof access !== "string" || access === "") return {};
  const jwt = decodeJwtPayload2(access);
  if (jwt === void 0) return {};
  const profile = jwt["https://api.openai.com/profile"];
  const auth = jwt["https://api.openai.com/auth"];
  const profileEmail = isPlainRecord2(profile) && typeof profile.email === "string" ? profile.email : void 0;
  const topLevelEmail = typeof jwt.email === "string" ? jwt.email : void 0;
  const planType = isPlainRecord2(auth) && typeof auth.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type : void 0;
  const jwtAccountId = isPlainRecord2(auth) && typeof auth.chatgpt_account_id === "string" ? auth.chatgpt_account_id : void 0;
  const claims = {};
  const email = profileEmail ?? topLevelEmail;
  if (email !== void 0 && email !== "") claims.email = email;
  if (planType !== void 0 && planType !== "") claims.planType = planType;
  if (jwtAccountId !== void 0 && jwtAccountId !== "") claims.accountId = jwtAccountId;
  return claims;
}
function sanitizeCredential(record) {
  if (record === void 0 || record.kind !== "grant") return { configured: false };
  const status = { configured: true };
  if (isPlainRecord2(record.payload)) {
    const { accountId, expires, access, email: storedEmail, planType: storedPlanType } = record.payload;
    const claims = decodeCredentialClaims(access);
    const resolvedAccountId = typeof accountId === "string" && accountId !== "" ? accountId : claims.accountId;
    if (resolvedAccountId !== void 0 && resolvedAccountId !== "") status.accountId = resolvedAccountId;
    if (typeof expires === "number" && Number.isFinite(expires)) status.expiresAt = expires;
    const resolvedEmail = claims.email ?? (typeof storedEmail === "string" && storedEmail !== "" ? storedEmail : void 0);
    if (resolvedEmail !== void 0) status.email = resolvedEmail;
    const resolvedPlanType = claims.planType ?? (typeof storedPlanType === "string" && storedPlanType !== "" ? storedPlanType : void 0);
    if (resolvedPlanType !== void 0) status.planType = resolvedPlanType;
  }
  return status;
}
function credentialIdentityOf(record) {
  const identity = {};
  if (record === void 0 || record.kind !== "grant") return identity;
  const status = sanitizeCredential(record);
  if (status.accountId !== void 0) identity.accountId = status.accountId;
  if (status.email !== void 0) identity.email = status.email;
  if (isPlainRecord2(record.payload)) {
    const clientId = record.payload.clientId;
    if (typeof clientId === "string" && clientId !== "") identity.clientId = clientId;
  }
  return identity;
}
function hasConflictingAccountId(a, b) {
  return a.accountId !== void 0 && b.accountId !== void 0 && a.accountId !== b.accountId;
}
function hasConflictingEmail(a, b) {
  return a.email !== void 0 && b.email !== void 0 && a.email !== b.email;
}
function hasConflictingClientId(a, b) {
  return a.clientId !== void 0 && b.clientId !== void 0 && a.clientId !== b.clientId;
}
function findMatchingSlot(identity, slots) {
  if (identity.accountId !== void 0) {
    const match = slots.find((slot) => slot.identity.accountId === identity.accountId);
    if (match !== void 0) return match;
  }
  if (identity.email !== void 0) {
    const match = slots.find((slot) => slot.identity.email === identity.email && !hasConflictingAccountId(identity, slot.identity));
    if (match !== void 0) return match;
  }
  if (identity.clientId !== void 0) {
    const matches = slots.filter((slot) => slot.identity.clientId === identity.clientId && !hasConflictingAccountId(identity, slot.identity) && !hasConflictingEmail(identity, slot.identity));
    if (matches.length === 1) return matches[0];
  }
  if (identity.accountId === void 0 && identity.email === void 0) {
    const match = slots.find((slot) => slot.identity.accountId === void 0 && slot.identity.email === void 0 && !hasConflictingClientId(identity, slot.identity));
    if (match !== void 0) return match;
  }
  return void 0;
}
function mergeGrantRecord(active, slot) {
  if (!isPlainRecord2(active.payload)) return active;
  const payload = { ...active.payload };
  if (isPlainRecord2(slot.payload)) {
    for (const field of ["accountId", "email", "planType"]) {
      const current = payload[field];
      if (typeof current === "string" && current !== "") continue;
      const previous = slot.payload[field];
      if (typeof previous === "string" && previous !== "") payload[field] = previous;
    }
  }
  return { ...active, payload };
}
function identityKey(record) {
  const status = sanitizeCredential(record);
  if (status.accountId !== void 0) return `account:${status.accountId}`;
  if (status.email !== void 0) return `email:${status.email}`;
  try {
    return `payload:${JSON.stringify(record.payload ?? null)}`;
  } catch {
    return "payload:unserializable";
  }
}
function slotIdFor(identity) {
  return createHash2("sha256").update(identity).digest("hex").slice(0, 8);
}
function savedAccountFor(slot, activeSlotId) {
  const account = { slotId: slot.slotId, active: slot.slotId === activeSlotId };
  if (slot.status.accountId !== void 0) account.accountId = slot.status.accountId;
  if (slot.status.email !== void 0) account.email = slot.status.email;
  if (slot.status.planType !== void 0) account.planType = slot.status.planType;
  if (slot.status.expiresAt !== void 0) account.expiresAt = slot.status.expiresAt;
  return account;
}
function oauthMethodOf(flow) {
  return flow.methods.find((method) => method.id === "oauth");
}
function hasOAuthMethod(flow) {
  return oauthMethodOf(flow) !== void 0;
}
function flowRank(key) {
  if (key === OPENAI_FLOW_KEY) return 0;
  if (key === OPENAI_CODEX_FLOW_KEY) return 1;
  return 2;
}
function effectiveFlowFromEntry(entry) {
  if (!isPiAiKey(entry.key)) return void 0;
  if (entry.key === OPENAI_FLOW_KEY && !hasOAuthMethod(entry)) {
    return {
      key: entry.key,
      label: OPENAI_SIWC_LABEL,
      methods: [{ id: "oauth", label: OPENAI_SIWC_METHOD_LABEL }],
      inFlight: entry.inFlight,
      source: "local"
    };
  }
  if (!hasOAuthMethod(entry)) return void 0;
  return {
    key: entry.key,
    label: entry.label,
    methods: entry.methods.map((method) => ({ id: method.id, label: method.label })),
    inFlight: entry.inFlight,
    source: "host"
  };
}
function grantRecordFromLogin(result) {
  const payload = {
    type: result.grant.type,
    access: result.grant.access,
    refresh: result.grant.refresh,
    expires: result.grant.expires,
    clientId: result.grant.clientId,
    scopes: [...result.grant.scopes]
  };
  const accountId = result.metadata.accountId;
  const email = result.metadata.email;
  const sub = result.metadata.sub;
  if (accountId !== void 0 && accountId !== "") {
    payload.accountId = accountId;
  } else if (email === void 0 || email === "") {
    const fallback = sub !== void 0 && sub !== "" ? sub : result.grant.clientId;
    payload.accountId = fallback;
  }
  if (email !== void 0 && email !== "") payload.email = email;
  if (result.metadata.planType !== void 0 && result.metadata.planType !== "") payload.planType = result.metadata.planType;
  return { kind: "grant", payload };
}
function sameGrantPayload(record, expected) {
  if (record === void 0 || record.kind !== "grant" || expected.kind !== "grant") return false;
  if (!isPlainRecord2(record.payload) || !isPlainRecord2(expected.payload)) return false;
  return record.payload.type === expected.payload.type && record.payload.access === expected.payload.access && record.payload.refresh === expected.payload.refresh && record.payload.expires === expected.payload.expires && record.payload.clientId === expected.payload.clientId;
}
var OAuthBridge = class {
  authorization;
  credentials;
  loginOpenAIChatGPT;
  attempts = /* @__PURE__ */ new Map();
  /** Keys whose account mutation (switch/remove/logout) is currently in progress. */
  busyKeys = /* @__PURE__ */ new Set();
  /** Per-key tail of the serialized vault write-back chain. */
  vaultSyncChains = /* @__PURE__ */ new Map();
  promptSeq = 0;
  constructor(deps) {
    this.authorization = deps.authorization;
    this.credentials = deps.credentials;
    this.loginOpenAIChatGPT = deps.loginOpenAIChatGPT ?? loginOpenAIChatGPT;
  }
  /** Resolve the flow this plugin drives for `key`, synthesizing OpenAI SIWC. */
  effectiveFlow(key) {
    const entry = this.authorization.describe(key);
    return entry === void 0 ? void 0 : effectiveFlowFromEntry(entry);
  }
  /** Whether the host itself provides an OAuth method for `key`. */
  hostHasOAuth(key) {
    const entry = this.authorization.describe(key);
    return entry !== void 0 && hasOAuthMethod(entry);
  }
  /**
   * List every `llm-pi-ai/*` flow with sanitized credential status and the
   * current attempt snapshot. `openai` (SIWC) is pinned first and
   * `openai-codex` second.
   * @returns flow summaries in display order.
   */
  async listFlows() {
    const flows = [];
    for (const entry of this.authorization.list()) {
      const flow = effectiveFlowFromEntry(entry);
      if (flow !== void 0) flows.push(flow);
    }
    const summaries = [];
    for (const flow of flows) {
      const { credentialStatus, accounts } = await this.readAccountState(flow.key);
      summaries.push({
        key: flow.key,
        label: flow.label,
        methods: flow.methods.map((method) => ({ id: method.id, label: method.label })),
        inFlight: flow.inFlight,
        credentialStatus,
        attempt: this.snapshot(flow.key),
        accounts,
        switching: this.busyKeys.has(flow.key)
      });
    }
    summaries.sort((a, b) => flowRank(a.key) - flowRank(b.key));
    return summaries;
  }
  /**
   * Start one attempt for `key` and return its initial snapshot synchronously.
   * The underlying `authorization.begin()` runs without blocking the caller;
   * its outcome is folded into later snapshots.
   * @param key - `llm-pi-ai/<provider>` credential key.
   * @param method - optional flow method id; defaults to the flow's first method.
   * @returns the running attempt snapshot.
   * @throws {BridgeError} 400 for an unknown method/key, 404 for no flow, 409 when already running.
   */
  begin(key, method) {
    this.assertPiAiKey(key);
    const flow = this.effectiveFlow(key);
    if (flow === void 0) {
      throw new BridgeError("NO_FLOW", `No authorization flow for "${key}".`, 404);
    }
    const selected = flow.methods.find((candidate) => candidate.id === "oauth");
    if (selected === void 0) {
      throw new BridgeError("NO_METHOD", `"${key}" has no OAuth method.`, 400);
    }
    if (method !== void 0 && method !== selected.id) {
      throw new BridgeError("UNKNOWN_METHOD", `"${key}" has no method "${method}".`, 400);
    }
    if (this.busyKeys.has(key)) {
      throw new BridgeError("ACCOUNT_BUSY", `An account operation for "${key}" is running.`, 409);
    }
    if (this.attempts.get(key)?.active === true || flow.inFlight) {
      throw new BridgeError("ALREADY_IN_FLIGHT", `Authorization for "${key}" is already running.`, 409);
    }
    const attempt = {
      status: "running",
      active: true,
      source: flow.source,
      method: selected.id,
      updatedAt: Date.now(),
      controller: new AbortController()
    };
    this.attempts.set(key, attempt);
    void this.runAttempt(key, attempt, selected.id);
    return this.snapshot(key);
  }
  /**
   * Resolve the pending prompt of an active attempt after validating its id.
   * @param key - credential key the prompt belongs to.
   * @param promptId - opaque id from the latest snapshot.
   * @param value - selected option id or typed text.
   * @throws {BridgeError} 409 when no active prompt matches.
   */
  answerPrompt(key, promptId, value) {
    this.assertPiAiKey(key);
    const attempt = this.attempts.get(key);
    if (attempt === void 0 || !attempt.active) {
      throw new BridgeError("NO_ACTIVE_ATTEMPT", `No authorization is running for "${key}".`, 409);
    }
    const pending = attempt.pendingPrompt;
    if (pending === void 0 || pending.snapshot.id !== promptId) {
      throw new BridgeError("PROMPT_MISMATCH", "This prompt is no longer pending.", 409);
    }
    attempt.pendingPrompt = void 0;
    pending.detach();
    attempt.updatedAt = Date.now();
    pending.resolve(value);
  }
  /**
   * Withdraw the running attempt for `key`, if any. Local attempts only abort
   * their own controller; host attempts (and idle host-backed keys) forward to
   * `authorization.cancel()`. This keeps cancelling the synthesized OpenAI
   * SIWC flow from aborting a host API-key flow on the same key.
   * @param key - credential key to cancel.
   */
  cancel(key) {
    this.assertPiAiKey(key);
    const attempt = this.attempts.get(key);
    if (attempt?.active === true) {
      attempt.controller.abort();
      attempt.status = "cancelled";
      attempt.updatedAt = Date.now();
      this.rejectPending(attempt, abortError2("Authorization cancelled"));
    }
    const forwardToHost = attempt !== void 0 ? attempt.source === "host" : key !== OPENAI_FLOW_KEY || this.hostHasOAuth(key);
    if (forwardToHost) this.authorization.cancel(key);
  }
  /**
   * Sign out of the currently active account: cancel any running attempt,
   * back up the latest active grant into its vault slot, then clear the active
   * credential key. Saved vault accounts are kept.
   * @param key - credential key to sign out.
   * @throws {BridgeError} 409 when another account operation for `key` is running.
   */
  async logout(key) {
    this.assertPiAiKey(key);
    await this.withKeyLock(key, async () => {
      this.cancel(key);
      await this.syncActiveToVault(key);
      const active = await this.credentials.readRecord(key);
      if (active?.kind === "grant") await this.credentials.deleteRecord(key);
      const attempt = this.attempts.get(key);
      if (attempt !== void 0 && !attempt.active) this.attempts.delete(key);
    });
  }
  /**
   * Switch the active credential key to a saved vault account. The current
   * active grant is backed up first so a rotated refresh token is not lost.
   * @param key - `llm-pi-ai/<provider>` credential key.
   * @param slotId - saved account slot id from `FlowSummary.accounts`.
   * @throws {BridgeError} 400 for an invalid key/slot, 404 for a missing slot,
   *   409 while authorizing or another account operation holds the key.
   */
  async switchAccount(key, slotId) {
    this.assertPiAiKey(key);
    this.assertSlotId(slotId);
    await this.withKeyLock(key, async () => {
      this.assertKeyIdle(key);
      const provider = providerOf(key);
      const targetKey = vaultKeyFor(provider, slotId);
      const target = await this.credentials.readRecord(targetKey);
      if (target === void 0 || target.kind !== "grant") {
        throw new BridgeError("NO_ACCOUNT", `No saved account "${slotId}" for "${key}".`, 404);
      }
      await this.syncActiveToVault(key);
      const latest = await this.credentials.readRecord(targetKey);
      if (latest === void 0 || latest.kind !== "grant") {
        throw new BridgeError("NO_ACCOUNT", `No saved account "${slotId}" for "${key}".`, 404);
      }
      await this.credentials.modifyRecord(key, async () => latest);
    });
  }
  /**
   * Delete a saved vault account; when it is the active account, clear the
   * active credential key too.
   * @param key - `llm-pi-ai/<provider>` credential key.
   * @param slotId - saved account slot id from `FlowSummary.accounts`.
   * @throws {BridgeError} 400 for an invalid key/slot, 404 for a missing slot,
   *   409 while authorizing or another account operation holds the key.
   */
  async removeAccount(key, slotId) {
    this.assertPiAiKey(key);
    this.assertSlotId(slotId);
    await this.withKeyLock(key, async () => {
      this.assertKeyIdle(key);
      const provider = providerOf(key);
      const targetKey = vaultKeyFor(provider, slotId);
      const target = await this.credentials.readRecord(targetKey);
      if (target === void 0 || target.kind !== "grant") {
        throw new BridgeError("NO_ACCOUNT", `No saved account "${slotId}" for "${key}".`, 404);
      }
      const active = await this.credentials.readRecord(key);
      const slots = await this.listVaultSlots(provider);
      if (!slots.some((slot) => slot.slotId === slotId)) {
        slots.push({
          slotId,
          key: targetKey,
          record: target,
          status: sanitizeCredential(target),
          identity: credentialIdentityOf(target)
        });
      }
      const activeSlotId = active !== void 0 && active.kind === "grant" ? findMatchingSlot(credentialIdentityOf(active), slots)?.slotId : void 0;
      await this.credentials.deleteRecord(targetKey);
      if (activeSlotId === slotId) await this.credentials.deleteRecord(key);
    });
  }
  /** Cancel every running attempt (called when the plugin unloads). */
  dispose() {
    for (const [key, attempt] of this.attempts) {
      if (attempt.active) {
        attempt.controller.abort();
        if (attempt.source === "host") this.authorization.cancel(key);
        this.rejectPending(attempt, abortError2("OAuth plugin disposed"));
        attempt.active = false;
        attempt.status = "cancelled";
        attempt.updatedAt = Date.now();
      }
    }
    this.attempts.clear();
  }
  assertPiAiKey(key) {
    if (!isPiAiKey(key)) {
      throw new BridgeError("BAD_KEY", `"${key}" is not a llm-pi-ai key.`, 400);
    }
  }
  assertSlotId(slotId) {
    if (!isValidSlotId(slotId)) {
      throw new BridgeError("BAD_SLOT_ID", `"${slotId}" is not a valid slot id.`, 400);
    }
  }
  /** Refuse switch/remove while any authorization attempt for `key` is running. */
  assertKeyIdle(key) {
    if (this.authorization.describe(key)?.inFlight === true || this.attempts.get(key)?.active === true) {
      throw new BridgeError("AUTHORIZATION_IN_FLIGHT", `Authorization for "${key}" is running.`, 409);
    }
  }
  /** Per-key mutex rejecting overlapping switch/remove/logout operations. */
  withKeyLock(key, action) {
    if (this.busyKeys.has(key)) {
      return Promise.reject(new BridgeError("ACCOUNT_BUSY", `Another account operation for "${key}" is running.`, 409));
    }
    this.busyKeys.add(key);
    let result;
    try {
      result = action();
    } catch (error) {
      this.busyKeys.delete(key);
      throw error;
    }
    return Promise.resolve(result).finally(() => {
      this.busyKeys.delete(key);
    });
  }
  /** Read one flow's sanitized active status and the saved vault accounts. */
  async readAccountState(key) {
    let activeRecord;
    let credentialStatus;
    try {
      activeRecord = await this.credentials.readRecord(key);
      credentialStatus = sanitizeCredential(activeRecord);
    } catch {
      activeRecord = void 0;
      credentialStatus = { configured: false };
    }
    const provider = providerOf(key);
    let slots = [];
    try {
      slots = await this.listVaultSlots(provider);
    } catch {
      slots = [];
    }
    let activeSlotId;
    if (activeRecord !== void 0 && activeRecord.kind === "grant") {
      const match = findMatchingSlot(credentialIdentityOf(activeRecord), slots);
      if (match !== void 0) {
        activeSlotId = match.slotId;
      } else if (!this.busyKeys.has(key)) {
        try {
          const created = await this.createVaultSlot(provider, activeRecord, new Set(slots.map((slot) => slot.slotId)));
          if (created !== void 0) {
            activeSlotId = created.slotId;
            slots.push(created);
          }
        } catch {
        }
      }
    }
    const accounts = slots.map((slot) => savedAccountFor(slot, activeSlotId)).sort((a, b) => Number(b.active) - Number(a.active));
    return { credentialStatus, accounts };
  }
  /** Read every grant-backed vault slot for `provider`. */
  async listVaultSlots(provider) {
    const entries = await this.credentials.listRecords();
    const slots = [];
    for (const entry of entries) {
      if (entry.kind !== "grant") continue;
      const slotId = parseVaultSlotId(entry.key, provider);
      if (slotId === void 0) continue;
      let record;
      try {
        record = await this.credentials.readRecord(entry.key);
      } catch {
        continue;
      }
      if (record === void 0 || record.kind !== "grant") continue;
      slots.push({
        slotId,
        key: entry.key,
        record,
        status: sanitizeCredential(record),
        identity: credentialIdentityOf(record)
      });
    }
    return slots;
  }
  /**
   * Create a vault slot for `record`. The preferred slot id is derived from
   * the account identity so concurrent adoptions converge on one slot; random
   * ids are only a collision fallback.
   */
  async createVaultSlot(provider, record, used) {
    const identity = identityKey(record);
    const tryCreate = async (slotId) => {
      const key = vaultKeyFor(provider, slotId);
      let wrote = false;
      let stored;
      await this.credentials.modifyRecord(key, async (current) => {
        if (current !== void 0 && identityKey(current) !== identity) return void 0;
        wrote = true;
        stored = record;
        return record;
      });
      if (!wrote) return void 0;
      const result = stored ?? record;
      return {
        slotId,
        key,
        record: result,
        status: sanitizeCredential(result),
        identity: credentialIdentityOf(result)
      };
    };
    const preferred = slotIdFor(identity);
    if (!used.has(preferred)) {
      const created = await tryCreate(preferred);
      if (created !== void 0) return created;
    }
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const slotId = randomBytes2(4).toString("hex");
      if (used.has(slotId) || slotId === preferred) continue;
      const created = await tryCreate(slotId);
      if (created !== void 0) return created;
    }
    throw new BridgeError("VAULT_SLOT_ID_EXHAUSTED", "Could not allocate a new account slot.", 500);
  }
  /**
   * Back up the active grant for `key` into its vault slot (matched by account
   * id, then email; a new slot otherwise) so a rotated refresh token is kept.
   * Write-backs for one key are serialized so a sync left over from a cancelled
   * attempt cannot interleave with, and overwrite, a logout or switch.
   */
  syncActiveToVault(key) {
    const previous = this.vaultSyncChains.get(key) ?? Promise.resolve();
    const run = previous.catch(() => void 0).then(() => this.syncActiveToVaultNow(key));
    const tracked = run.finally(() => {
      if (this.vaultSyncChains.get(key) === tracked) this.vaultSyncChains.delete(key);
    });
    this.vaultSyncChains.set(key, tracked);
    return tracked;
  }
  async syncActiveToVaultNow(key) {
    const provider = providerOf(key);
    const active = await this.credentials.readRecord(key);
    if (active === void 0 || active.kind !== "grant") return;
    const slots = await this.listVaultSlots(provider);
    const match = findMatchingSlot(credentialIdentityOf(active), slots);
    if (match !== void 0) {
      await this.credentials.modifyRecord(match.key, async (current) => {
        if (current === void 0 || current.kind !== "grant") return void 0;
        return mergeGrantRecord(active, current);
      });
      return;
    }
    await this.createVaultSlot(provider, active, new Set(slots.map((slot) => slot.slotId)));
  }
  snapshot(key) {
    const attempt = this.attempts.get(key);
    if (attempt === void 0) return { status: "idle", updatedAt: 0 };
    const snapshot = { status: attempt.status, updatedAt: attempt.updatedAt };
    if (attempt.method !== void 0) snapshot.method = attempt.method;
    if (attempt.notice !== void 0) snapshot.notice = { ...attempt.notice };
    if (attempt.pendingPrompt !== void 0) snapshot.pendingPrompt = clonePrompt(attempt.pendingPrompt.snapshot);
    if (attempt.error !== void 0) snapshot.error = attempt.error;
    return snapshot;
  }
  async runAttempt(key, attempt, method) {
    const interaction = {
      notify: (notice) => {
        if (!attempt.active || attempt.controller.signal.aborted) return;
        attempt.notice = noticeSnapshot(notice);
        attempt.updatedAt = Date.now();
      },
      prompt: (prompt) => this.ask(attempt, prompt)
    };
    try {
      await this.syncActiveToVault(key);
      delete attempt.error;
      if (attempt.controller.signal.aborted) {
        attempt.status = "cancelled";
      } else if (attempt.source === "local") {
        const outcome = await this.runLocalOpenAI(key, attempt, interaction);
        if (attempt.controller.signal.aborted) {
          attempt.status = "cancelled";
        } else if (outcome === "authorized") {
          attempt.status = "authorized";
          await this.syncActiveToVault(key);
        } else {
          attempt.status = "cancelled";
        }
      } else {
        const outcome = await this.authorization.begin({
          key,
          method,
          interaction,
          signal: attempt.controller.signal
        });
        attempt.status = attempt.controller.signal.aborted ? "cancelled" : outcome.status;
        if (outcome.status === "authorized" && !attempt.controller.signal.aborted) {
          await this.syncActiveToVault(key);
        }
      }
    } catch (error) {
      if (attempt.controller.signal.aborted || isAbortError(error)) {
        attempt.status = "cancelled";
      } else {
        attempt.status = "error";
        attempt.error = failureMessage(error);
      }
    } finally {
      this.rejectPending(attempt, abortError2("Authorization attempt finished"));
      attempt.active = false;
      attempt.updatedAt = Date.now();
    }
  }
  /**
   * Run the local Sign in with ChatGPT flow and commit its grant to
   * `llm-pi-ai/openai`. Cancellation state is rechecked before and after the
   * write; a cancel that lands too late rolls the grant back when the record
   * is still ours.
   */
  async runLocalOpenAI(key, attempt, interaction) {
    const signal = attempt.controller.signal;
    const result = await this.loginOpenAIChatGPT({
      signal,
      notify: (notice) => {
        interaction.notify(notice);
      },
      prompt: (prompt) => interaction.prompt(prompt)
    }, { credentials: this.credentials });
    if (signal.aborted) return "cancelled";
    const record = grantRecordFromLogin(result);
    const committed = await this.commitLocalGrant(key, signal, record);
    return committed ? "authorized" : "cancelled";
  }
  /** Write a local grant with pre/post cancellation checks and rollback. */
  async commitLocalGrant(key, signal, record) {
    if (signal.aborted) return false;
    let previous;
    let wrote = false;
    await this.credentials.modifyRecord(key, async (current) => {
      if (signal.aborted) return void 0;
      previous = current;
      wrote = true;
      return record;
    });
    if (!wrote) return false;
    if (signal.aborted) {
      await this.rollbackLocalGrant(key, record, previous);
      return false;
    }
    return true;
  }
  /** Best-effort rollback of a local grant written just as cancellation landed. */
  async rollbackLocalGrant(key, written, previous) {
    try {
      const current = await this.credentials.readRecord(key);
      if (!sameGrantPayload(current, written)) return;
      if (previous === void 0) {
        await this.credentials.deleteRecord(key);
        return;
      }
      await this.credentials.modifyRecord(key, async (latest) => sameGrantPayload(latest, written) ? previous : void 0);
    } catch {
    }
  }
  ask(attempt, prompt) {
    return new Promise((resolve, reject) => {
      if (!attempt.active || attempt.controller.signal.aborted) {
        reject(abortError2());
        return;
      }
      if (prompt.signal?.aborted === true) {
        reject(abortError2());
        return;
      }
      this.rejectPending(attempt, abortError2("Prompt superseded"));
      const promptId = `p${++this.promptSeq}`;
      const kind = prompt.kind;
      const snapshot = { id: promptId, kind, message: prompt.message };
      if (prompt.kind === "select") {
        snapshot.options = prompt.options.map((option) => {
          const copy = { id: option.id, label: option.label };
          return option.description === void 0 ? copy : { ...copy, description: option.description };
        });
      } else if (prompt.placeholder !== void 0) {
        snapshot.placeholder = prompt.placeholder;
      }
      let detach = () => {
      };
      const onAbort = () => {
        const pending2 = attempt.pendingPrompt;
        if (pending2 === void 0 || pending2.snapshot.id !== promptId) return;
        attempt.pendingPrompt = void 0;
        attempt.updatedAt = Date.now();
        detach();
        reject(abortError2());
      };
      const pending = {
        snapshot,
        resolve,
        reject,
        detach: () => {
          detach();
        }
      };
      detach = () => {
        prompt.signal?.removeEventListener("abort", onAbort);
      };
      attempt.pendingPrompt = pending;
      attempt.updatedAt = Date.now();
      prompt.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  rejectPending(attempt, error) {
    const pending = attempt.pendingPrompt;
    if (pending === void 0) return;
    attempt.pendingPrompt = void 0;
    pending.detach();
    pending.reject(error);
    attempt.updatedAt = Date.now();
  }
};

// src/host/index.ts
var inject = ["authorization", "credentials", "webServer"];
var API_BASE = "/api/pi-ai-oauth";
var MAX_BODY_BYTES = 64 * 1024;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function badRequest(message) {
  return new BridgeError("BAD_REQUEST", message, 400);
}
function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(payload));
}
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) {
      throw new BridgeError("PAYLOAD_TOO_LARGE", "Request body is too large.", 413);
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text === "") throw badRequest("Request body must be a JSON object.");
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
}
async function readObjectBody(req) {
  const body = await readJsonBody(req);
  if (!isRecord(body)) throw badRequest("Request body must be a JSON object.");
  return body;
}
function readString(body, field, allowEmpty = false) {
  const value = body[field];
  if (typeof value !== "string") throw badRequest(`"${field}" must be a string.`);
  if (!allowEmpty && value.trim() === "") throw badRequest(`"${field}" must not be empty.`);
  return value;
}
function readOptionalString(body, field) {
  const value = body[field];
  if (value === void 0) return void 0;
  if (typeof value !== "string") throw badRequest(`"${field}" must be a string.`);
  return value;
}
function requireMethod(req, res, expected) {
  if (req.method === expected) return true;
  res.setHeader("allow", expected);
  sendJson(res, 405, { error: `Method ${req.method ?? "UNKNOWN"} is not allowed.`, code: "METHOD_NOT_ALLOWED" });
  return false;
}
function guard(handler) {
  return async (req, res, peer) => {
    try {
      if (peer?.principal.kind !== "owner") {
        sendJson(res, 403, { error: "Owner access is required.", code: "FORBIDDEN" });
        return;
      }
      await handler(req, res, peer);
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) res.destroy();
        return;
      }
      if (error instanceof BridgeError) {
        sendJson(res, error.status, { error: error.message, code: error.code });
        return;
      }
      sendJson(res, 500, { error: "Internal server error.", code: "INTERNAL" });
    }
  };
}
function apply(ctx) {
  const bridge = new OAuthBridge({ authorization: ctx.authorization, credentials: ctx.credentials });
  ctx.effect(() => {
    const disposers = [];
    const register = (path, handler) => {
      disposers.push(ctx.webServer.register({
        kind: "exact",
        path: `${API_BASE}${path}`,
        auth: "required",
        handler: guard(handler)
      }));
    };
    try {
      register("/flows", async (req, res) => {
        if (!requireMethod(req, res, "GET")) return;
        const flows = await bridge.listFlows();
        sendJson(res, 200, { flows });
      });
      register("/begin", async (req, res) => {
        if (!requireMethod(req, res, "POST")) return;
        const body = await readObjectBody(req);
        const key = readString(body, "key");
        const method = readOptionalString(body, "method");
        const attempt = bridge.begin(key, method);
        sendJson(res, 200, attempt);
      });
      register("/prompt", async (req, res) => {
        if (!requireMethod(req, res, "POST")) return;
        const body = await readObjectBody(req);
        const request = {
          key: readString(body, "key"),
          promptId: readString(body, "promptId"),
          value: readString(body, "value", true)
        };
        bridge.answerPrompt(request.key, request.promptId, request.value);
        sendJson(res, 200, { ok: true });
      });
      register("/cancel", async (req, res) => {
        if (!requireMethod(req, res, "POST")) return;
        const body = await readObjectBody(req);
        const request = { key: readString(body, "key") };
        bridge.cancel(request.key);
        sendJson(res, 200, { ok: true });
      });
      register("/logout", async (req, res) => {
        if (!requireMethod(req, res, "POST")) return;
        const body = await readObjectBody(req);
        const request = { key: readString(body, "key") };
        await bridge.logout(request.key);
        sendJson(res, 200, { ok: true });
      });
      register("/accounts/switch", async (req, res) => {
        if (!requireMethod(req, res, "POST")) return;
        const body = await readObjectBody(req);
        const request = {
          key: readString(body, "key"),
          slotId: readString(body, "slotId")
        };
        await bridge.switchAccount(request.key, request.slotId);
        sendJson(res, 200, { ok: true });
      });
      register("/accounts/remove", async (req, res) => {
        if (!requireMethod(req, res, "POST")) return;
        const body = await readObjectBody(req);
        const request = {
          key: readString(body, "key"),
          slotId: readString(body, "slotId")
        };
        await bridge.removeAccount(request.key, request.slotId);
        sendJson(res, 200, { ok: true });
      });
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose();
      bridge.dispose();
      throw error;
    }
    return () => {
      for (const dispose of disposers.reverse()) dispose();
      disposers.length = 0;
      bridge.dispose();
    };
  }, "dsh-pi-ai-oauth: routes");
}
export {
  apply,
  inject
};
