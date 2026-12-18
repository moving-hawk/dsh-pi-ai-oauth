// src/host/bridge.ts
var PRIMARY_FLOW_KEY = "llm-pi-ai/openai-codex";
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
function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isPiAiKey(key) {
  return /^llm-pi-ai\/[^/\s]+$/.test(key);
}
function abortError(message = "The operation was aborted") {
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
function decodeCredentialClaims(access) {
  if (typeof access !== "string" || access === "") return {};
  const jwt = decodeJwtPayload(access);
  if (jwt === void 0) return {};
  const profile = jwt["https://api.openai.com/profile"];
  const auth = jwt["https://api.openai.com/auth"];
  const profileEmail = isPlainRecord(profile) && typeof profile.email === "string" ? profile.email : void 0;
  const topLevelEmail = typeof jwt.email === "string" ? jwt.email : void 0;
  const planType = isPlainRecord(auth) && typeof auth.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type : void 0;
  const claims = {};
  const email = profileEmail ?? topLevelEmail;
  if (email !== void 0 && email !== "") claims.email = email;
  if (planType !== void 0 && planType !== "") claims.planType = planType;
  return claims;
}
function sanitizeCredential(record) {
  if (record === void 0) return { configured: false };
  const status = { configured: true };
  if (record.kind === "grant" && isPlainRecord(record.payload)) {
    const { accountId, expires, access } = record.payload;
    if (typeof accountId === "string" && accountId !== "") status.accountId = accountId;
    if (typeof expires === "number" && Number.isFinite(expires)) status.expiresAt = expires;
    const claims = decodeCredentialClaims(access);
    if (claims.email !== void 0) status.email = claims.email;
    if (claims.planType !== void 0) status.planType = claims.planType;
  }
  return status;
}
var OAuthBridge = class {
  authorization;
  credentials;
  attempts = /* @__PURE__ */ new Map();
  promptSeq = 0;
  constructor(deps) {
    this.authorization = deps.authorization;
    this.credentials = deps.credentials;
  }
  /**
   * List every `llm-pi-ai/*` flow with sanitized credential status and the
   * current attempt snapshot. `llm-pi-ai/openai-codex` is pinned first.
   * @returns flow summaries in display order.
   */
  async listFlows() {
    const entries = this.authorization.list().filter((entry) => isPiAiKey(entry.key) && entry.methods.some((method) => method.id === "oauth"));
    const summaries = [];
    for (const entry of entries) {
      summaries.push({
        key: entry.key,
        label: entry.label,
        methods: entry.methods.map((method) => ({ id: method.id, label: method.label })),
        inFlight: entry.inFlight,
        credentialStatus: await this.readCredentialStatus(entry.key),
        attempt: this.snapshot(entry.key)
      });
    }
    summaries.sort((a, b) => Number(b.key === PRIMARY_FLOW_KEY) - Number(a.key === PRIMARY_FLOW_KEY));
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
    const flow = this.authorization.describe(key);
    if (flow === void 0 || !flow.methods.some((candidate) => candidate.id === "oauth")) {
      throw new BridgeError("NO_FLOW", `No authorization flow is registered for "${key}".`, 404);
    }
    if (method !== void 0 && !flow.methods.some((candidate) => candidate.id === method)) {
      throw new BridgeError("UNKNOWN_METHOD", `The authorization flow for "${key}" offers no method "${method}".`, 400);
    }
    const selected = method ?? flow.methods[0]?.id;
    if (selected === void 0) {
      throw new BridgeError("NO_METHOD", `The authorization flow for "${key}" offers no method.`, 400);
    }
    if (this.attempts.get(key)?.active === true || flow.inFlight) {
      throw new BridgeError("ALREADY_IN_FLIGHT", `An authorization attempt for "${key}" is already running.`, 409);
    }
    const attempt = {
      status: "running",
      active: true,
      method: selected,
      updatedAt: Date.now(),
      controller: new AbortController()
    };
    this.attempts.set(key, attempt);
    void this.runAttempt(key, attempt, selected);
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
      throw new BridgeError("NO_ACTIVE_ATTEMPT", `No authorization attempt is running for "${key}".`, 409);
    }
    const pending = attempt.pendingPrompt;
    if (pending === void 0 || pending.snapshot.id !== promptId) {
      throw new BridgeError("PROMPT_MISMATCH", "The prompt is no longer pending for this authorization attempt.", 409);
    }
    attempt.pendingPrompt = void 0;
    pending.detach();
    attempt.updatedAt = Date.now();
    pending.resolve(value);
  }
  /**
   * Withdraw the running attempt for `key`, if any. Idempotent: cancelling an
   * idle key still forwards to `authorization.cancel()` as a no-op.
   * @param key - credential key to cancel.
   */
  cancel(key) {
    this.assertPiAiKey(key);
    const attempt = this.attempts.get(key);
    if (attempt?.active === true) {
      attempt.controller.abort();
      attempt.status = "cancelled";
      attempt.updatedAt = Date.now();
      this.rejectPending(attempt, abortError("Authorization cancelled"));
    }
    this.authorization.cancel(key);
  }
  /**
   * Cancel any running attempt and delete the stored credential record.
   * @param key - credential key to sign out.
   */
  async logout(key) {
    this.assertPiAiKey(key);
    this.cancel(key);
    await this.credentials.deleteRecord(key);
    const attempt = this.attempts.get(key);
    if (attempt !== void 0 && !attempt.active) this.attempts.delete(key);
  }
  /** Cancel every running attempt (called when the plugin unloads). */
  dispose() {
    for (const [key, attempt] of this.attempts) {
      if (attempt.active) {
        attempt.controller.abort();
        this.authorization.cancel(key);
        this.rejectPending(attempt, abortError("OAuth plugin disposed"));
        attempt.active = false;
        attempt.status = "cancelled";
        attempt.updatedAt = Date.now();
      }
    }
    this.attempts.clear();
  }
  assertPiAiKey(key) {
    if (!isPiAiKey(key)) {
      throw new BridgeError("BAD_KEY", `"${key}" is not a llm-pi-ai credential key.`, 400);
    }
  }
  async readCredentialStatus(key) {
    try {
      return sanitizeCredential(await this.credentials.readRecord(key));
    } catch {
      return { configured: false };
    }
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
      const outcome = await this.authorization.begin({
        key,
        method,
        interaction,
        signal: attempt.controller.signal
      });
      attempt.status = attempt.controller.signal.aborted ? "cancelled" : outcome.status;
      delete attempt.error;
    } catch (error) {
      if (attempt.controller.signal.aborted || isAbortError(error)) {
        attempt.status = "cancelled";
      } else {
        attempt.status = "error";
        attempt.error = failureMessage(error);
      }
    } finally {
      this.rejectPending(attempt, abortError("Authorization attempt finished"));
      attempt.active = false;
      attempt.updatedAt = Date.now();
    }
  }
  ask(attempt, prompt) {
    return new Promise((resolve, reject) => {
      if (!attempt.active || attempt.controller.signal.aborted) {
        reject(abortError());
        return;
      }
      if (prompt.signal?.aborted === true) {
        reject(abortError());
        return;
      }
      this.rejectPending(attempt, abortError("Prompt superseded"));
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
        reject(abortError());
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
