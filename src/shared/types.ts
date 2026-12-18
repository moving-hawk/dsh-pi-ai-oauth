/**
 * DTOs shared by the Host bridge and the browser OAuth settings section.
 *
 * Pure types with zero runtime dependencies. The Host only ever sends the
 * sanitized credential status — never a grant payload, access token, or
 * refresh token.
 */

/** Sanitized credential status for one authorization key. */
export interface CredentialStatus {
  /** Whether a credential record is currently stored for the key. */
  configured: boolean
  /** Account identifier carried by an OAuth grant, when present. */
  accountId?: string
  /** Grant expiry as epoch milliseconds, when present. */
  expiresAt?: number
  /** Account email decoded locally from the OAuth access token, when present. */
  email?: string
  /** ChatGPT plan type decoded locally from the OAuth access token, when present. */
  planType?: string
}

/** A running flow's report to the UI. Never carries a secret. */
export interface NoticeSnapshot {
  /** What the flow is doing, or what the human should do next. */
  message: string
  /** A page the human must open to continue. */
  url?: string
  /** A short code the human must enter on that page. */
  code?: string
}

/** One choice offered by a select prompt. */
export interface PromptOption {
  /** Value submitted when this option is chosen. */
  id: string
  /** User-facing label. */
  label: string
  /** Optional extra context. */
  description?: string
}

/** Kind of question the Host is waiting for. */
export type PromptKind = 'text' | 'secret' | 'select'

/** A pending question the UI must answer to continue the flow. */
export interface PendingPromptSnapshot {
  /** Opaque id used to answer exactly this prompt. */
  id: string
  /** Presentation kind. */
  kind: PromptKind
  /** Question text. */
  message: string
  /** Placeholder for text inputs. */
  placeholder?: string
  /** Choices for a select prompt. */
  options?: PromptOption[]
}

/** Lifecycle state of one key's authorization attempt. */
export type AttemptStatus = 'idle' | 'running' | 'authorized' | 'cancelled' | 'error'

/** UI-safe snapshot of one key's authorization attempt. */
export interface AttemptSnapshot {
  /** Current attempt state. */
  status: AttemptStatus
  /** Method id selected for this attempt, when known. */
  method?: string
  /** Latest notice emitted by the flow. */
  notice?: NoticeSnapshot
  /** Question currently waiting for the human, if any. */
  pendingPrompt?: PendingPromptSnapshot
  /** Failure message for an `error` attempt. */
  error?: string
  /** Epoch milliseconds of the last state change; zero for an untouched key. */
  updatedAt: number
}

/** One method a flow offers. */
export interface FlowMethod {
  /** Flow-owned method id. */
  id: string
  /** User-facing label. */
  label: string
}

/** Everything the UI needs about one `llm-pi-ai/*` flow. */
export interface FlowSummary {
  /** Credential key, e.g. `llm-pi-ai/openai-codex`. */
  key: string
  /** User-facing flow name. */
  label: string
  /** Methods in preference order. */
  methods: FlowMethod[]
  /** Whether the authorization service currently has an attempt in flight for this key (possibly from another session). */
  inFlight: boolean
  /** Sanitized credential status. */
  credentialStatus: CredentialStatus
  /** Attempt state, including terminal outcomes for this key. */
  attempt: AttemptSnapshot
}

/** Response body of `GET /api/pi-ai-oauth/flows`. */
export interface FlowsResponse {
  flows: FlowSummary[]
}

/** Request body of `POST /api/pi-ai-oauth/begin`. */
export interface BeginRequest {
  key: string
  method?: string
}

/** Request body of `POST /api/pi-ai-oauth/prompt`. */
export interface PromptRequest {
  key: string
  promptId: string
  value: string
}

/** Request body of `POST /api/pi-ai-oauth/cancel`. */
export interface CancelRequest {
  key: string
}

/** Request body of `POST /api/pi-ai-oauth/logout`. */
export interface LogoutRequest {
  key: string
}

/** Successful acknowledgement response. */
export interface OkResponse {
  ok: true
}

/** Error response body. */
export interface ErrorResponse {
  error: string
  code?: string
}
