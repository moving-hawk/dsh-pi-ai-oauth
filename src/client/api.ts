/**
 * Same-origin client for the `/api/pi-ai-oauth/*` Host routes.
 *
 * Thin wrappers only: JSON request/response handling, non-2xx error message
 * extraction, and typed return values. No UI or React dependency lives here.
 *
 * @module dsh-pi-ai-oauth/src/client/api
 */
import type {
  AttemptSnapshot, BeginRequest, CancelRequest, FlowsResponse, FlowSummary, LogoutRequest, OkResponse, PromptRequest,
  RemoveAccountRequest, SwitchAccountRequest,
} from '../shared/types.ts'

const API_BASE = '/api/pi-ai-oauth'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function apiError(message: string, status: number, code?: string): Error {
  const error = new Error(message) as Error & { status?: number; code?: string }
  error.name = 'OAuthApiError'
  error.status = status
  if (code !== undefined) error.code = code
  return error
}

async function requestJson<T>(path: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/json')
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers,
  })
  const text = await response.text()
  let payload: unknown
  if (text !== '') {
    try {
      payload = JSON.parse(text) as unknown
    } catch {
      payload = undefined
    }
  }
  if (!response.ok) {
    const message = isRecord(payload) && typeof payload.error === 'string' && payload.error !== ''
      ? payload.error
      : `Request failed with status ${response.status}`
    const code = isRecord(payload) && typeof payload.code === 'string' ? payload.code : undefined
    throw apiError(message, response.status, code)
  }
  return payload as T
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return requestJson<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/**
 * Fetch every `llm-pi-ai/*` flow with sanitized credential status and attempt state.
 * @returns flows in display order (`openai-codex` first).
 */
export async function fetchFlows(): Promise<FlowSummary[]> {
  const response = await requestJson<FlowsResponse>('/flows', { method: 'GET' })
  return response.flows
}

/**
 * Start an authorization attempt.
 * @param key - `llm-pi-ai/<provider>` credential key.
 * @param method - optional method id; omitted lets the flow ask for a method.
 * @returns the initial attempt snapshot.
 */
export function beginFlow(key: string, method?: string): Promise<AttemptSnapshot> {
  const body: BeginRequest = method === undefined ? { key } : { key, method }
  return postJson<AttemptSnapshot>('/begin', body)
}

/**
 * Answer the pending prompt of a running attempt.
 * @param key - credential key.
 * @param promptId - id of the prompt from the latest snapshot.
 * @param value - selected option id or typed text.
 */
export async function submitPrompt(key: string, promptId: string, value: string): Promise<void> {
  const body: PromptRequest = { key, promptId, value }
  await postJson<OkResponse>('/prompt', body)
}

/**
 * Cancel a running attempt (idempotent).
 * @param key - credential key.
 */
export async function cancelFlow(key: string): Promise<void> {
  const body: CancelRequest = { key }
  await postJson<OkResponse>('/cancel', body)
}

/**
 * Cancel any running attempt and delete the stored credential record.
 * @param key - credential key.
 */
export async function logoutFlow(key: string): Promise<void> {
  const body: LogoutRequest = { key }
  await postJson<OkResponse>('/logout', body)
}

/**
 * Switch the active credential key to one saved vault account.
 * @param key - `llm-pi-ai/<provider>` credential key.
 * @param slotId - saved account slot id from `FlowSummary.accounts`.
 */
export async function switchAccount(key: string, slotId: string): Promise<void> {
  const body: SwitchAccountRequest = { key, slotId }
  await postJson<OkResponse>('/accounts/switch', body)
}

/**
 * Delete a saved vault account (and clear the active key when it was active).
 * @param key - `llm-pi-ai/<provider>` credential key.
 * @param slotId - saved account slot id from `FlowSummary.accounts`.
 */
export async function removeAccount(key: string, slotId: string): Promise<void> {
  const body: RemoveAccountRequest = { key, slotId }
  await postJson<OkResponse>('/accounts/remove', body)
}
