import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isAccountMutationBlocked, isLoginBlockedByOtherSession, shouldPollFlows,
} from '../src/client/flow-state.ts'

/** Minimal FlowSummary fixture; fields irrelevant to the helper stay stable. */
function flow(overrides = {}) {
  return {
    key: 'llm-pi-ai/openai-codex',
    label: 'OpenAI Codex',
    methods: [{ id: 'oauth', label: 'OAuth' }],
    inFlight: false,
    credentialStatus: { configured: false },
    attempt: { status: 'idle', updatedAt: 0 },
    accounts: [],
    switching: false,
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

test('account switch/remove is blocked while authorizing or another mutation is in flight', () => {
  assert.equal(isAccountMutationBlocked(flow()), false)
  for (const status of ['authorized', 'cancelled', 'error']) {
    assert.equal(
      isAccountMutationBlocked(flow({ attempt: { status, updatedAt: 1 } })),
      false,
      `settled ${status} attempt does not block account mutations`,
    )
  }
  assert.equal(isAccountMutationBlocked(flow({ inFlight: true })), true)
  assert.equal(
    isAccountMutationBlocked(flow({ inFlight: true, attempt: { status: 'running', updatedAt: 1 } })),
    true,
  )
  assert.equal(
    isAccountMutationBlocked(flow({ attempt: { status: 'running', updatedAt: 1 } })),
    true,
  )
  assert.equal(isAccountMutationBlocked(flow({ switching: true })), true)
})

test('polling continues while an attempt, external in-flight, or switch is active', () => {
  assert.equal(shouldPollFlows([]), false)
  assert.equal(shouldPollFlows([flow()]), false)
  for (const status of ['authorized', 'cancelled', 'error']) {
    assert.equal(
      shouldPollFlows([flow({ attempt: { status, updatedAt: 1 } })]),
      false,
      `settled ${status} attempt stops polling`,
    )
  }
  assert.equal(shouldPollFlows([flow({ attempt: { status: 'running', updatedAt: 1 } })]), true)
  assert.equal(shouldPollFlows([flow({ inFlight: true })]), true)
  assert.equal(shouldPollFlows([flow({ switching: true })]), true)
  // A settled flow next to a busy one still keeps the page polling.
  assert.equal(
    shouldPollFlows([
      flow(),
      flow({ key: 'llm-pi-ai/anthropic', switching: true }),
    ]),
    true,
  )
})
