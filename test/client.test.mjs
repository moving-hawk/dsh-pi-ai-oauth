import assert from 'node:assert/strict'
import test from 'node:test'
import { isLoginBlockedByOtherSession } from '../src/client/flow-state.ts'

/** Minimal FlowSummary fixture; fields irrelevant to the helper stay stable. */
function flow(overrides = {}) {
  return {
    key: 'llm-pi-ai/openai-codex',
    label: 'OpenAI Codex',
    methods: [{ id: 'oauth', label: 'OAuth' }],
    inFlight: false,
    credentialStatus: { configured: false },
    attempt: { status: 'idle', updatedAt: 0 },
    ...overrides,
  }
}

test('login is blocked only when another session is in flight outside this page\'s running attempt', () => {
  assert.equal(isLoginBlockedByOtherSession(flow({ inFlight: true })), true)
  for (const status of ['authorized', 'cancelled', 'error']) {
    assert.equal(
      isLoginBlockedByOtherSession(flow({ inFlight: true, attempt: { status, updatedAt: 1 } })),
      true,
      `inFlight with local ${status} still blocks a duplicate login`,
    )
  }
  // The running attempt is this page's own: the UI offers Cancel, not Sign in.
  assert.equal(
    isLoginBlockedByOtherSession(flow({ inFlight: true, attempt: { status: 'running', updatedAt: 1 } })),
    false,
  )
  // No in-flight attempt, whether idle or locally running, never shows the foreign-session hint.
  assert.equal(isLoginBlockedByOtherSession(flow()), false)
  assert.equal(
    isLoginBlockedByOtherSession(flow({ attempt: { status: 'running', updatedAt: 1 } })),
    false,
  )
})
