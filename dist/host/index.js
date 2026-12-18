// src/host/bridge.ts
import { createHash, randomBytes } from "node:crypto";
var PI_AI_SCOPE = "llm-pi-ai";
var PRIMARY_FLOW_KEY = "llm-pi-ai/openai-codex";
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
function isPlainRecord(value) {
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
function findMatchingSlot(status, slots) {
  if (status.accountId !== void 0) {
    const match = slots.find((slot) => slot.status.accountId === status.accountId);
    if (match !== void 0) return match;
  }
  if (status.email !== void 0) {
    const match = slots.find((slot) => slot.status.email === status.email);
    if (match !== void 0) return match;
  }
  if (status.accountId === void 0 && status.email === void 0) {
    const match = slots.find((slot) => slot.status.accountId === void 0 && slot.status.email === void 0);
    if (match !== void 0) return match;
  }
  return void 0;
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
  return createHash("sha256").update(identity).digest("hex").slice(0, 8);
}
function savedAccountFor(slot, activeSlotId) {
  const account = { slotId: slot.slotId, active: slot.slotId === activeSlotId };
  if (slot.status.accountId !== void 0) account.accountId = slot.status.accountId;
  if (slot.status.email !== void 0) account.email = slot.status.email;
  if (slot.status.planType !== void 0) account.planType = slot.status.planType;
  if (slot.status.expiresAt !== void 0) account.expiresAt = slot.status.expiresAt;
  return account;
}
var OAuthBridge = class {
  authorization;
  credentials;
  attempts = /* @__PURE__ */ new Map();
  /** Keys whose account mutation (switch/remove/logout) is currently in progress. */
  busyKeys = /* @__PURE__ */ new Set();
  /** Per-key tail of the serialized vault write-back chain. */
  vaultSyncChains = /* @__PURE__ */ new Map();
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
      const { credentialStatus, accounts } = await this.readAccountState(entry.key);
      summaries.push({
        key: entry.key,
        label: entry.label,
        methods: entry.methods.map((method) => ({ id: method.id, label: method.label })),
        inFlight: entry.inFlight,
        credentialStatus,
        attempt: this.snapshot(entry.key),
        accounts,
        switching: this.busyKeys.has(entry.key)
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
    if (this.busyKeys.has(key)) {
      throw new BridgeError("ACCOUNT_BUSY", `An account operation for "${key}" is already running.`, 409);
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
      await this.credentials.deleteRecord(key);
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
        throw new BridgeError("NO_ACCOUNT", `No saved account "${slotId}" exists for "${key}".`, 404);
      }
      await this.syncActiveToVault(key);
      const latest = await this.credentials.readRecord(targetKey);
      if (latest === void 0 || latest.kind !== "grant") {
        throw new BridgeError("NO_ACCOUNT", `No saved account "${slotId}" exists for "${key}".`, 404);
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
        throw new BridgeError("NO_ACCOUNT", `No saved account "${slotId}" exists for "${key}".`, 404);
      }
      const active = await this.credentials.readRecord(key);
      const slots = await this.listVaultSlots(provider);
      if (!slots.some((slot) => slot.slotId === slotId)) {
        slots.push({ slotId, key: targetKey, record: target, status: sanitizeCredential(target) });
      }
      const activeSlotId = active !== void 0 && active.kind === "grant" ? findMatchingSlot(sanitizeCredential(active), slots)?.slotId : void 0;
      await this.credentials.deleteRecord(targetKey);
      if (activeSlotId === slotId) await this.credentials.deleteRecord(key);
    });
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
  assertSlotId(slotId) {
    if (!isValidSlotId(slotId)) {
      throw new BridgeError("BAD_SLOT_ID", `"${slotId}" is not a valid account slot id.`, 400);
    }
  }
  /** Refuse switch/remove while any authorization attempt for `key` is running. */
  assertKeyIdle(key) {
    if (this.authorization.describe(key)?.inFlight === true || this.attempts.get(key)?.active === true) {
      throw new BridgeError("AUTHORIZATION_IN_FLIGHT", `An authorization attempt for "${key}" is in progress.`, 409);
    }
  }
  /** Per-key mutex rejecting overlapping switch/remove/logout operations. */
  withKeyLock(key, action) {
    if (this.busyKeys.has(key)) {
      return Promise.reject(new BridgeError("ACCOUNT_BUSY", `Another account operation for "${key}" is already running.`, 409));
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
      const match = findMatchingSlot(credentialStatus, slots);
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
      slots.push({ slotId, key: entry.key, record, status: sanitizeCredential(record) });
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
      return { slotId, key, record: result, status: sanitizeCredential(result) };
    };
    const preferred = slotIdFor(identity);
    if (!used.has(preferred)) {
      const created = await tryCreate(preferred);
      if (created !== void 0) return created;
    }
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const slotId = randomBytes(4).toString("hex");
      if (used.has(slotId) || slotId === preferred) continue;
      const created = await tryCreate(slotId);
      if (created !== void 0) return created;
    }
    throw new BridgeError("VAULT_SLOT_ID_EXHAUSTED", "Could not allocate a new account slot id.", 500);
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
    const match = findMatchingSlot(sanitizeCredential(active), slots);
    if (match !== void 0) {
      await this.credentials.modifyRecord(match.key, async () => active);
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
