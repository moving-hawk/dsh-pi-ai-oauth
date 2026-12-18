import assert from 'node:assert/strict'
import test from 'node:test'
import { OAuthBridge, BridgeError } from '../src/host/bridge.ts'

const flowKey = 'llm-pi-ai/openai-codex'
const otherKey = 'llm-pi-ai/anthropic'
const apiKeyOnlyKey = 'llm-pi-ai/api-key-only'

/** Let promise continuations and microtasks run without relying on wall-clock timers. */
const settle = () => new Promise(resolve => setImmediate(resolve))

/** Build an unsigned JWT-shaped token carrying `payload` with base64url encoding. */
function fakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT', note: 'SECRET_HEADER' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.SECRET_SIGNATURE`
}

class MockAuthorization {
  constructor() {
    this.flows = [
      { key: otherKey, label: 'Anthropic', methods: [{ id: 'oauth', label: 'OAuth' }] },
      { key: flowKey, label: 'OpenAI Codex', methods: [{ id: 'oauth', label: 'OAuth' }] },
      { key: apiKeyOnlyKey, label: 'API Key Only', methods: [{ id: 'api-key', label: 'API Key' }] },
      { key: 'other/plugin', label: 'Other', methods: [{ id: 'login', label: 'Login' }] },
    ]
    this.running = new Set()
    this.cancelled = []
    this.behavior = null
  }

  list() {
    return this.flows.map(flow => ({ ...flow, inFlight: this.running.has(flow.key) }))
  }

  describe(key) {
    const flow = this.flows.find(candidate => candidate.key === key)
    return flow === undefined ? undefined : { ...flow, inFlight: this.running.has(key) }
  }

  async begin({ key, method, interaction, signal }) {
    if (this.running.has(key)) throw new Error('already running')
    this.running.add(key)
    try {
      return await this.behavior({ key, method, interaction, signal })
    } finally {
      this.running.delete(key)
    }
  }

  cancel(key) {
    this.cancelled.push(key)
  }
}

class MockCredentials {
  constructor() {
    this.records = new Map()
    this.deletes = []
  }

  async readRecord(key) {
    return this.records.get(key)
  }

  async deleteRecord(key) {
    this.deletes.push(key)
    this.records.delete(key)
  }
}

function setup() {
  const authorization = new MockAuthorization()
  const credentials = new MockCredentials()
  credentials.records.set(flowKey, {
    kind: 'grant',
    payload: {
      type: 'oauth',
      access: 'SECRET_ACCESS',
      refresh: 'SECRET_REFRESH',
      expires: 1735689600000,
      accountId: 'acct_123',
    },
  })
  const bridge = new OAuthBridge({ authorization, credentials })
  return { authorization, credentials, bridge }
}

test('listFlows filters to llm-pi-ai, pins openai-codex first, and never leaks tokens', async () => {
  const { bridge } = setup()
  const flows = await bridge.listFlows()
  assert.deepEqual(flows.map(flow => flow.key), [flowKey, otherKey])
  assert.deepEqual(flows.map(flow => flow.inFlight), [false, false])
  assert.deepEqual(flows[0].credentialStatus, { configured: true, accountId: 'acct_123', expiresAt: 1735689600000 })
  assert.deepEqual(flows[1].credentialStatus, { configured: false })
  const serialized = JSON.stringify(flows)
  assert.ok(!serialized.includes('SECRET_ACCESS'))
  assert.ok(!serialized.includes('SECRET_REFRESH'))
})

test('begin validates keys, methods, and single-flight', async () => {
  const { authorization, bridge } = setup()
  authorization.behavior = async ({ interaction }) => {
    await interaction.prompt({ kind: 'select', message: 'Pick', options: [{ id: 'browser', label: 'Browser' }] })
    return { status: 'authorized' }
  }
  assert.throws(() => bridge.begin('other/plugin'), error => error instanceof BridgeError && error.status === 400)
  assert.throws(() => bridge.begin('llm-pi-ai/missing'), error => error instanceof BridgeError && error.status === 404)
  assert.throws(() => bridge.begin(flowKey, 'nope'), error => error instanceof BridgeError && error.status === 400)

  const attempt = bridge.begin(flowKey)
  assert.equal(attempt.status, 'running')
  assert.equal(attempt.method, 'oauth')
  assert.equal(attempt.pendingPrompt.kind, 'select')
  assert.throws(() => bridge.begin(flowKey), error => error instanceof BridgeError && error.status === 409 && error.code === 'ALREADY_IN_FLIGHT')
  bridge.dispose()
})

test('api-key-only llm-pi-ai flows are hidden from listFlows and rejected by begin', async () => {
  const { bridge } = setup()
  const flows = await bridge.listFlows()
  assert.ok(!flows.some(flow => flow.key === apiKeyOnlyKey))
  assert.throws(
    () => bridge.begin(apiKeyOnlyKey),
    error => error instanceof BridgeError && error.status === 404 && error.code === 'NO_FLOW',
  )
  assert.throws(
    () => bridge.begin(apiKeyOnlyKey, 'api-key'),
    error => error instanceof BridgeError && error.status === 404 && error.code === 'NO_FLOW',
  )
})

test('listFlows reports external in-flight attempts and begin refuses a duplicate', async () => {
  const { authorization, bridge } = setup()
  // Another browser tab/session started an attempt directly on the seam; this
  // bridge has no local attempt snapshot for it.
  authorization.running.add(flowKey)
  const flows = await bridge.listFlows()
  const codex = flows.find(flow => flow.key === flowKey)
  assert.equal(codex.inFlight, true)
  assert.equal(codex.attempt.status, 'idle')
  assert.throws(() => bridge.begin(flowKey), error => (
    error instanceof BridgeError && error.status === 409 && error.code === 'ALREADY_IN_FLIGHT'
  ))
})

test('browser flow: prompt id checks, notice, prompt.signal abort clears pendingPrompt', async () => {
  const { authorization, bridge } = setup()
  let selected
  let manualAbort
  authorization.behavior = async ({ interaction }) => {
    selected = await interaction.prompt({
      kind: 'select',
      message: 'Select login method',
      options: [{ id: 'browser', label: 'Browser login', description: 'local callback' }, { id: 'device_code', label: 'Device code' }],
    })
    interaction.notify({ message: 'Open this page', url: 'https://auth.openai.com/oauth/authorize?x=1' })
    manualAbort = new AbortController()
    await interaction.prompt({
      kind: 'text', message: 'Paste callback URL', placeholder: 'http://localhost:1455/auth/callback', signal: manualAbort.signal,
    }).catch(() => undefined)
    return { status: 'authorized' }
  }

  const started = bridge.begin(flowKey)
  assert.equal(started.pendingPrompt.kind, 'select')
  assert.equal(started.pendingPrompt.options.length, 2)
  assert.equal(started.pendingPrompt.options[0].description, 'local callback')
  assert.throws(() => bridge.answerPrompt(flowKey, 'wrong', 'browser'), error => error instanceof BridgeError && error.status === 409)

  bridge.answerPrompt(flowKey, started.pendingPrompt.id, 'browser')
  await settle()
  assert.equal(selected, 'browser')
  let attempt = (await bridge.listFlows())[0].attempt
  assert.equal(attempt.status, 'running')
  assert.equal(attempt.notice.url, 'https://auth.openai.com/oauth/authorize?x=1')
  assert.equal(attempt.pendingPrompt.kind, 'text')
  assert.equal(attempt.pendingPrompt.placeholder, 'http://localhost:1455/auth/callback')

  manualAbort.abort()
  await settle()
  attempt = (await bridge.listFlows())[0].attempt
  assert.equal(attempt.pendingPrompt, undefined)
  assert.equal(attempt.status, 'authorized')
})

test('device-code flow resolves and updates sanitized credential status', async () => {
  const { authorization, credentials, bridge } = setup()
  authorization.behavior = async ({ interaction }) => {
    const choice = await interaction.prompt({
      kind: 'select', message: 'Pick', options: [{ id: 'browser', label: 'Browser' }, { id: 'device_code', label: 'Device code' }],
    })
    assert.equal(choice, 'device_code')
    interaction.notify({ message: 'Enter code', url: 'https://auth.openai.com/codex/device', code: 'ABCD-1234' })
    credentials.records.set(flowKey, {
      kind: 'grant',
      payload: { type: 'oauth', access: 'TOP_SECRET', refresh: 'TOP_REFRESH', expires: 2100000000000, accountId: 'acct_2' },
    })
    return { status: 'authorized' }
  }

  const started = bridge.begin(flowKey)
  bridge.answerPrompt(flowKey, started.pendingPrompt.id, 'device_code')
  await settle()
  const flow = (await bridge.listFlows())[0]
  assert.equal(flow.attempt.status, 'authorized')
  assert.equal(flow.attempt.notice.code, 'ABCD-1234')
  assert.deepEqual(flow.credentialStatus, { configured: true, accountId: 'acct_2', expiresAt: 2100000000000 })
  assert.ok(!JSON.stringify(flow).includes('TOP_SECRET'))
  assert.ok(!JSON.stringify(flow).includes('TOP_REFRESH'))
})

test('cancel aborts the attempt, clears its prompt, and forwards cancellation', async () => {
  const { authorization, bridge } = setup()
  authorization.behavior = async ({ interaction, signal }) => {
    await interaction.prompt({ kind: 'select', message: 'Pick', options: [{ id: 'browser', label: 'Browser' }] })
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
    })
  }
  const started = bridge.begin(flowKey)
  assert.equal(started.pendingPrompt.kind, 'select')
  bridge.cancel(flowKey)
  const attempt = (await bridge.listFlows())[0].attempt
  assert.equal(attempt.status, 'cancelled')
  assert.equal(attempt.pendingPrompt, undefined)
  assert.ok(authorization.cancelled.includes(flowKey))
  await settle()
})

test('logout cancels, deletes the record, and clears the terminal attempt', async () => {
  const { credentials, bridge } = setup()
  await bridge.logout(flowKey)
  assert.ok(credentials.deletes.includes(flowKey))
  const flow = (await bridge.listFlows())[0]
  assert.deepEqual(flow.credentialStatus, { configured: false })
  assert.equal(flow.attempt.status, 'idle')
})

test('flow failures become error snapshots without throwing from begin', async () => {
  const { authorization, bridge } = setup()
  authorization.behavior = async () => {
    throw new Error('boom from flow')
  }
  assert.equal(bridge.begin(flowKey).status, 'running')
  await settle()
  const attempt = (await bridge.listFlows())[0].attempt
  assert.equal(attempt.status, 'error')
  assert.equal(attempt.error, 'boom from flow')
})

test('dispose cancels active attempts and empties state', async () => {
  const { authorization, bridge } = setup()
  let signal
  authorization.behavior = async ({ interaction, signal: flowSignal }) => {
    signal = flowSignal
    await interaction.prompt({ kind: 'select', message: 'Pick', options: [{ id: 'browser', label: 'Browser' }] })
    return { status: 'authorized' }
  }
  bridge.begin(flowKey)
  assert.equal(signal.aborted, false)
  bridge.dispose()
  assert.equal(signal.aborted, true)
  assert.ok(authorization.cancelled.includes(flowKey))
  assert.equal((await bridge.listFlows())[0].attempt.status, 'idle')
  await settle()
})

test('sanitizeCredential decodes email and planType locally from the access JWT without leaking tokens', async () => {
  const { credentials, bridge } = setup()
  const access = fakeJwt({
    'https://api.openai.com/profile': { email: 'dev@example.com' },
    'https://api.openai.com/auth': { chatgpt_plan_type: 'plus', organization_id: 'org_1' },
  })
  credentials.records.set(flowKey, {
    kind: 'grant',
    payload: {
      type: 'oauth',
      access,
      refresh: 'SECRET_REFRESH',
      expires: 1735689600000,
      accountId: 'acct_jwt',
    },
  })
  const flows = await bridge.listFlows()
  assert.deepEqual(flows[0].credentialStatus, {
    configured: true,
    accountId: 'acct_jwt',
    expiresAt: 1735689600000,
    email: 'dev@example.com',
    planType: 'plus',
  })
  const serialized = JSON.stringify(flows)
  assert.ok(!serialized.includes(access))
  assert.ok(!serialized.includes('SECRET_REFRESH'))
  assert.ok(!serialized.includes('SECRET_SIGNATURE'))
  assert.ok(!serialized.includes('SECRET_HEADER'))
  assert.ok(!serialized.includes('org_1'))
})

test('sanitizeCredential falls back to top-level jwt.email and ignores malformed access tokens', async () => {
  const { credentials, bridge } = setup()
  credentials.records.set(flowKey, {
    kind: 'grant',
    payload: {
      access: fakeJwt({
        email: 'fallback@example.com',
        'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' },
      }),
      refresh: 'SECRET_REFRESH',
      expires: 1735689600000,
    },
  })
  let flow = (await bridge.listFlows())[0]
  assert.deepEqual(flow.credentialStatus, {
    configured: true,
    expiresAt: 1735689600000,
    email: 'fallback@example.com',
    planType: 'pro',
  })

  // Profile email wins over the top-level fallback.
  credentials.records.set(flowKey, {
    kind: 'grant',
    payload: {
      access: fakeJwt({
        email: 'top@example.com',
        'https://api.openai.com/profile': { email: 'profile@example.com' },
        'https://api.openai.com/auth': { chatgpt_plan_type: 'team' },
      }),
    },
  })
  flow = (await bridge.listFlows())[0]
  assert.equal(flow.credentialStatus.email, 'profile@example.com')
  assert.equal(flow.credentialStatus.planType, 'team')

  // Malformed or non-JWT access tokens are ignored silently.
  for (const access of ['not-a-jwt', 'a.%%%invalid%%%.c', 'a.', '']) {
    credentials.records.set(flowKey, {
      kind: 'grant',
      payload: { access, refresh: 'SECRET_REFRESH', expires: 2100000000000 },
    })
    flow = (await bridge.listFlows())[0]
    assert.deepEqual(flow.credentialStatus, { configured: true, expiresAt: 2100000000000 })
  }
})
