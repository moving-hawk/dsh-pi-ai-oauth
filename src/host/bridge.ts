/**
 * Host-side OAuth bridge: owns one in-memory attempt per `llm-pi-ai/*` key and
 * adapts the real `ctx.authorization` / `ctx.credentials` services into the
 * sanitized DTOs the browser settings section consumes.
 *
 * No HTTP knowledge lives here: this module must stay usable (and testable)
 * without a request or response. It also never logs or returns grant payloads.
 *
 * @module dsh-pi-ai-oauth/src/host/bridge
 */
import type {
  AttemptSnapshot, AttemptStatus, CredentialStatus, FlowSummary, NoticeSnapshot, PendingPromptSnapshot, PromptKind,
} from '../shared/types.ts'

/** Scope of the credential keys this plugin is allowed to drive. */
export const PI_AI_SCOPE = 'llm-pi-ai'
/** The provider the UI pins first when it is registered. */
export const PRIMARY_FLOW_KEY = 'llm-pi-ai/openai-codex'

/** One method as `ctx.authorization.list()` reports it. */
export interface AuthorizationMethodLike {
  id: string
  label: string
}
/** One registered flow as `ctx.authorization.describe()` reports it. */
export interface AuthorizationEntryLike {
  key: string
  label: string
  methods: readonly AuthorizationMethodLike[]
  inFlight: boolean
}
/** A notice emitted by a running flow. */
export interface AuthorizationNoticeLike {
  message: string
  url?: string
  code?: string
}
/** One select option in a neutral authorization prompt. */
export interface AuthorizationPromptOptionLike {
  id: string
  label: string
  description?: string
}
/** A neutral authorization prompt, as the seam hands it to a surface. */
export type AuthorizationPromptLike = { signal?: AbortSignal } & (
  | { kind: 'text'; message: string; placeholder?: string }
  | { kind: 'secret'; message: string; placeholder?: string }
  | { kind: 'select'; message: string; options: readonly AuthorizationPromptOptionLike[] }
)
/** Surface half of one attempt, supplied with the begin request. */
export interface AuthorizationInteractionLike {
  notify(notice: AuthorizationNoticeLike): void
  prompt(prompt: AuthorizationPromptLike): Promise<string>
}
/** Request passed to `ctx.authorization.begin()`. */
export interface AuthorizationRequestLike {
  key: string
  method?: string
  interaction: AuthorizationInteractionLike
  signal?: AbortSignal
}
/** Result of `ctx.authorization.begin()`. */
export interface AuthorizationOutcomeLike {
  status: 'authorized' | 'cancelled'
}
/** Structural view of `ctx.authorization`. */
export interface AuthorizationServiceLike {
  list(): readonly AuthorizationEntryLike[]
  describe(key: string): AuthorizationEntryLike | undefined
  begin(request: AuthorizationRequestLike): Promise<AuthorizationOutcomeLike>
  cancel(key: string): void
}
/** Structural view of a stored credential record. */
export interface CredentialRecordLike {
  kind: string
  payload?: unknown
}
/** Structural view of `ctx.credentials`. */
export interface CredentialsServiceLike {
  readRecord(key: string): Promise<CredentialRecordLike | undefined>
  deleteRecord(key: string): Promise<void>
}

/** Failure that maps directly onto an HTTP response. */
export class BridgeError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    this.status = status
  }
}

interface PendingPrompt {
  snapshot: PendingPromptSnapshot
  resolve: (value: string) => void
  reject: (error: Error) => void
  detach: () => void
}

interface Attempt {
  status: AttemptStatus
  /** Whether the underlying `authorization.begin()` call is still unsettled. */
  active: boolean
  method?: string
  notice?: NoticeSnapshot
  pendingPrompt?: PendingPrompt
  error?: string
  updatedAt: number
  readonly controller: AbortController
}

/** Dependencies needed by {@link OAuthBridge}. */
export interface OAuthBridgeDeps {
  authorization: AuthorizationServiceLike
  credentials: CredentialsServiceLike
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `key` names a `llm-pi-ai/<provider>` credential owned by the flows we list. */
export function isPiAiKey(key: string): boolean {
  return /^llm-pi-ai\/[^/\s]+$/.test(key)
}

function abortError(message = 'The operation was aborted'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'AbortSignal')
}

function failureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const trimmed = message.trim()
  return (trimmed === '' ? 'Authorization failed' : trimmed).slice(0, 500)
}

function noticeSnapshot(notice: AuthorizationNoticeLike): NoticeSnapshot {
  const snapshot: NoticeSnapshot = { message: typeof notice.message === 'string' ? notice.message : '' }
  if (typeof notice.url === 'string' && notice.url !== '') snapshot.url = notice.url
  if (typeof notice.code === 'string' && notice.code !== '') snapshot.code = notice.code
  return snapshot
}

function clonePrompt(prompt: PendingPromptSnapshot): PendingPromptSnapshot {
  const clone: PendingPromptSnapshot = { id: prompt.id, kind: prompt.kind, message: prompt.message }
  if (prompt.placeholder !== undefined) clone.placeholder = prompt.placeholder
  if (prompt.options !== undefined) clone.options = prompt.options.map(option => ({ ...option }))
  return clone
}

interface CredentialClaims {
  email?: string
  planType?: string
}

/** Decode the JWT payload of an access token without verifying it; failures stay silent. */
function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
  const parts = token.split('.')
  const encoded = parts[1]
  if (encoded === undefined || encoded === '') return undefined
  try {
    const parsed: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    return isPlainRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Read the display-only account email and plan type from an access-token JWT. */
function decodeCredentialClaims(access: unknown): CredentialClaims {
  if (typeof access !== 'string' || access === '') return {}
  const jwt = decodeJwtPayload(access)
  if (jwt === undefined) return {}
  const profile = jwt['https://api.openai.com/profile']
  const auth = jwt['https://api.openai.com/auth']
  const profileEmail = isPlainRecord(profile) && typeof profile.email === 'string' ? profile.email : undefined
  const topLevelEmail = typeof jwt.email === 'string' ? jwt.email : undefined
  const planType = isPlainRecord(auth) && typeof auth.chatgpt_plan_type === 'string'
    ? auth.chatgpt_plan_type
    : undefined
  const claims: CredentialClaims = {}
  const email = profileEmail ?? topLevelEmail
  if (email !== undefined && email !== '') claims.email = email
  if (planType !== undefined && planType !== '') claims.planType = planType
  return claims
}

/**
 * Whitelist only the fields the UI may see. A `grant` payload is pi-ai's own
 * token object (`access` / `refresh` / `expires` / `accountId`); only the
 * account id, expiry, and display-only claims decoded from the access token
 * cross this boundary. The tokens themselves never do.
 */
function sanitizeCredential(record: CredentialRecordLike | undefined): CredentialStatus {
  if (record === undefined) return { configured: false }
  const status: CredentialStatus = { configured: true }
  if (record.kind === 'grant' && isPlainRecord(record.payload)) {
    const { accountId, expires, access } = record.payload
    if (typeof accountId === 'string' && accountId !== '') status.accountId = accountId
    if (typeof expires === 'number' && Number.isFinite(expires)) status.expiresAt = expires
    const claims = decodeCredentialClaims(access)
    if (claims.email !== undefined) status.email = claims.email
    if (claims.planType !== undefined) status.planType = claims.planType
  }
  return status
}

/** Bridge between the in-memory attempt state machine and DSH services. */
export class OAuthBridge {
  private readonly authorization: AuthorizationServiceLike
  private readonly credentials: CredentialsServiceLike
  private readonly attempts = new Map<string, Attempt>()
  private promptSeq = 0

  constructor(deps: OAuthBridgeDeps) {
    this.authorization = deps.authorization
    this.credentials = deps.credentials
  }

  /**
   * List every `llm-pi-ai/*` flow with sanitized credential status and the
   * current attempt snapshot. `llm-pi-ai/openai-codex` is pinned first.
   * @returns flow summaries in display order.
   */
  async listFlows(): Promise<FlowSummary[]> {
    const entries = this.authorization.list().filter(entry => (
      isPiAiKey(entry.key) && entry.methods.some(method => method.id === 'oauth')
    ))
    const summaries: FlowSummary[] = []
    for (const entry of entries) {
      summaries.push({
        key: entry.key,
        label: entry.label,
        methods: entry.methods.map(method => ({ id: method.id, label: method.label })),
        inFlight: entry.inFlight,
        credentialStatus: await this.readCredentialStatus(entry.key),
        attempt: this.snapshot(entry.key),
      })
    }
    summaries.sort((a, b) => Number(b.key === PRIMARY_FLOW_KEY) - Number(a.key === PRIMARY_FLOW_KEY))
    return summaries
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
  begin(key: string, method?: string): AttemptSnapshot {
    this.assertPiAiKey(key)
    const flow = this.authorization.describe(key)
    if (flow === undefined || !flow.methods.some(candidate => candidate.id === 'oauth')) {
      throw new BridgeError('NO_FLOW', `No authorization flow is registered for "${key}".`, 404)
    }
    if (method !== undefined && !flow.methods.some(candidate => candidate.id === method)) {
      throw new BridgeError('UNKNOWN_METHOD', `The authorization flow for "${key}" offers no method "${method}".`, 400)
    }
    const selected = method ?? flow.methods[0]?.id
    if (selected === undefined) {
      throw new BridgeError('NO_METHOD', `The authorization flow for "${key}" offers no method.`, 400)
    }
    if (this.attempts.get(key)?.active === true || flow.inFlight) {
      throw new BridgeError('ALREADY_IN_FLIGHT', `An authorization attempt for "${key}" is already running.`, 409)
    }
    const attempt: Attempt = {
      status: 'running',
      active: true,
      method: selected,
      updatedAt: Date.now(),
      controller: new AbortController(),
    }
    this.attempts.set(key, attempt)
    void this.runAttempt(key, attempt, selected)
    return this.snapshot(key)
  }

  /**
   * Resolve the pending prompt of an active attempt after validating its id.
   * @param key - credential key the prompt belongs to.
   * @param promptId - opaque id from the latest snapshot.
   * @param value - selected option id or typed text.
   * @throws {BridgeError} 409 when no active prompt matches.
   */
  answerPrompt(key: string, promptId: string, value: string): void {
    this.assertPiAiKey(key)
    const attempt = this.attempts.get(key)
    if (attempt === undefined || !attempt.active) {
      throw new BridgeError('NO_ACTIVE_ATTEMPT', `No authorization attempt is running for "${key}".`, 409)
    }
    const pending = attempt.pendingPrompt
    if (pending === undefined || pending.snapshot.id !== promptId) {
      throw new BridgeError('PROMPT_MISMATCH', 'The prompt is no longer pending for this authorization attempt.', 409)
    }
    attempt.pendingPrompt = undefined
    pending.detach()
    attempt.updatedAt = Date.now()
    pending.resolve(value)
  }

  /**
   * Withdraw the running attempt for `key`, if any. Idempotent: cancelling an
   * idle key still forwards to `authorization.cancel()` as a no-op.
   * @param key - credential key to cancel.
   */
  cancel(key: string): void {
    this.assertPiAiKey(key)
    const attempt = this.attempts.get(key)
    if (attempt?.active === true) {
      attempt.controller.abort()
      attempt.status = 'cancelled'
      attempt.updatedAt = Date.now()
      this.rejectPending(attempt, abortError('Authorization cancelled'))
    }
    this.authorization.cancel(key)
  }

  /**
   * Cancel any running attempt and delete the stored credential record.
   * @param key - credential key to sign out.
   */
  async logout(key: string): Promise<void> {
    this.assertPiAiKey(key)
    this.cancel(key)
    await this.credentials.deleteRecord(key)
    const attempt = this.attempts.get(key)
    if (attempt !== undefined && !attempt.active) this.attempts.delete(key)
  }

  /** Cancel every running attempt (called when the plugin unloads). */
  dispose(): void {
    for (const [key, attempt] of this.attempts) {
      if (attempt.active) {
        attempt.controller.abort()
        this.authorization.cancel(key)
        this.rejectPending(attempt, abortError('OAuth plugin disposed'))
        attempt.active = false
        attempt.status = 'cancelled'
        attempt.updatedAt = Date.now()
      }
    }
    this.attempts.clear()
  }

  private assertPiAiKey(key: string): void {
    if (!isPiAiKey(key)) {
      throw new BridgeError('BAD_KEY', `"${key}" is not a llm-pi-ai credential key.`, 400)
    }
  }

  private async readCredentialStatus(key: string): Promise<CredentialStatus> {
    try {
      return sanitizeCredential(await this.credentials.readRecord(key))
    } catch {
      // A read failure must not make the whole list unusable, and its details
      // could contain store paths — report "not configured" and nothing else.
      return { configured: false }
    }
  }

  private snapshot(key: string): AttemptSnapshot {
    const attempt = this.attempts.get(key)
    if (attempt === undefined) return { status: 'idle', updatedAt: 0 }
    const snapshot: AttemptSnapshot = { status: attempt.status, updatedAt: attempt.updatedAt }
    if (attempt.method !== undefined) snapshot.method = attempt.method
    if (attempt.notice !== undefined) snapshot.notice = { ...attempt.notice }
    if (attempt.pendingPrompt !== undefined) snapshot.pendingPrompt = clonePrompt(attempt.pendingPrompt.snapshot)
    if (attempt.error !== undefined) snapshot.error = attempt.error
    return snapshot
  }

  private async runAttempt(key: string, attempt: Attempt, method: string): Promise<void> {
    const interaction: AuthorizationInteractionLike = {
      notify: (notice) => {
        if (!attempt.active || attempt.controller.signal.aborted) return
        attempt.notice = noticeSnapshot(notice)
        attempt.updatedAt = Date.now()
      },
      prompt: prompt => this.ask(attempt, prompt),
    }
    try {
      const outcome = await this.authorization.begin({
        key,
        method,
        interaction,
        signal: attempt.controller.signal,
      })
      attempt.status = attempt.controller.signal.aborted ? 'cancelled' : outcome.status
      delete attempt.error
    } catch (error) {
      if (attempt.controller.signal.aborted || isAbortError(error)) {
        attempt.status = 'cancelled'
      } else {
        attempt.status = 'error'
        attempt.error = failureMessage(error)
      }
    } finally {
      this.rejectPending(attempt, abortError('Authorization attempt finished'))
      attempt.active = false
      attempt.updatedAt = Date.now()
    }
  }

  private ask(attempt: Attempt, prompt: AuthorizationPromptLike): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (!attempt.active || attempt.controller.signal.aborted) {
        reject(abortError())
        return
      }
      if (prompt.signal?.aborted === true) {
        reject(abortError())
        return
      }
      // A flow should await each prompt before asking the next; if a buggy
      // flow leaves one behind, settle the old promise instead of stranding it.
      this.rejectPending(attempt, abortError('Prompt superseded'))
      const promptId = `p${++this.promptSeq}`
      const kind: PromptKind = prompt.kind
      const snapshot: PendingPromptSnapshot = { id: promptId, kind, message: prompt.message }
      if (prompt.kind === 'select') {
        snapshot.options = prompt.options.map(option => {
          const copy = { id: option.id, label: option.label }
          return option.description === undefined ? copy : { ...copy, description: option.description }
        })
      } else if (prompt.placeholder !== undefined) {
        snapshot.placeholder = prompt.placeholder
      }

      let detach = (): void => {}
      const onAbort = (): void => {
        const pending = attempt.pendingPrompt
        if (pending === undefined || pending.snapshot.id !== promptId) return
        attempt.pendingPrompt = undefined
        attempt.updatedAt = Date.now()
        detach()
        reject(abortError())
      }
      const pending: PendingPrompt = {
        snapshot,
        resolve,
        reject,
        detach: () => { detach() },
      }
      detach = (): void => { prompt.signal?.removeEventListener('abort', onAbort) }
      attempt.pendingPrompt = pending
      attempt.updatedAt = Date.now()
      prompt.signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  private rejectPending(attempt: Attempt, error: Error): void {
    const pending = attempt.pendingPrompt
    if (pending === undefined) return
    attempt.pendingPrompt = undefined
    pending.detach()
    pending.reject(error)
    attempt.updatedAt = Date.now()
  }
}
