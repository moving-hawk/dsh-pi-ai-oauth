/**
 * Pure view-state helpers shared by the OAuth settings UI and its tests.
 * Kept free of React and DOM APIs so the conditions can be checked directly.
 *
 * @module dsh-pi-ai-oauth/src/client/flow-state
 */
import type { FlowSummary } from '../shared/types.ts'

/**
 * Whether another session is authorizing this key. The local attempt snapshot
 * cannot describe an attempt started elsewhere, so the UI must rely on the
 * authorization service's own `inFlight` flag and disable starting a duplicate.
 * @param flow - flow summary from `GET /api/pi-ai-oauth/flows`.
 * @returns true when the key is busy outside this page's running attempt.
 */
export function isLoginBlockedByOtherSession(flow: FlowSummary): boolean {
  return flow.inFlight && flow.attempt.status !== 'running'
}

/**
 * Whether account switch/remove buttons must be disabled: an authorization
 * attempt (this page's or another session's) or an account mutation is in
 * progress for the key.
 * @param flow - flow summary from `GET /api/pi-ai-oauth/flows`.
 * @returns true while switching/removing saved accounts is forbidden.
 */
export function isAccountMutationBlocked(flow: FlowSummary): boolean {
  return flow.inFlight || flow.attempt.status === 'running' || flow.switching
}

/**
 * Whether the page must keep polling flows: a local authorization attempt,
 * another session's authorization, or an account mutation may still change
 * the key's usability when it settles elsewhere.
 * @param flows - flow summaries from `GET /api/pi-ai-oauth/flows`.
 * @returns true while any flow is running, in flight externally, or switching.
 */
export function shouldPollFlows(flows: readonly FlowSummary[]): boolean {
  return flows.some(flow => (
    flow.attempt.status === 'running' || flow.inFlight || flow.switching
  ))
}
