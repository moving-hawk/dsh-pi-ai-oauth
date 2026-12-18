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

  async listRecords() {
    return [...this.records.entries()].map(([key, record]) => ({ key, kind: record.kind }))
  }

  async modifyRecord(key, mutate) {
    const current = this.records.get(key)
    const next = await mutate(current)
    if (next === undefined) return current
    this.records.set(key, next)
    return next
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
  await settle()
  const running = (await bridge.listFlows()).find(flow => flow.key === flowKey)
  assert.equal(running.attempt.pendingPrompt.kind, 'select')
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
  assert.equal(started.status, 'running')
  await settle()
  const selectPrompt = (await bridge.listFlows()).find(flow => flow.key === flowKey).attempt.pendingPrompt
  assert.equal(selectPrompt.kind, 'select')
  assert.equal(selectPrompt.options.length, 2)
  assert.equal(selectPrompt.options[0].description, 'local callback')
  assert.throws(() => bridge.answerPrompt(flowKey, 'wrong', 'browser'), error => error instanceof BridgeError && error.status === 409)

  bridge.answerPrompt(flowKey, selectPrompt.id, 'browser')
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
  assert.equal(started.status, 'running')
  await settle()
  const pending = (await bridge.listFlows()).find(flow => flow.key === flowKey).attempt.pendingPrompt
  bridge.answerPrompt(flowKey, pending.id, 'device_code')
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
  assert.equal(started.status, 'running')
  await settle()
  const pending = (await bridge.listFlows()).find(flow => flow.key === flowKey).attempt.pendingPrompt
  assert.equal(pending.kind, 'select')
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

test('logout waits for a pending pre-login vault sync before deleting the active key', async () => {
  const { authorization, credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  credentials.records.set(keyA, grantRecord({ accountId: 'acct_123', refresh: 'R_OLD' }))
  credentials.records.set(flowKey, grantRecord({ accountId: 'acct_123', refresh: 'R_PRE' }))

  // Stall the first vault sync's read of the active key, keeping the older
  // grant snapshot it captured so a late write-back would overwrite newer data.
  let release
  const gate = new Promise(resolve => { release = resolve })
  const originalRead = credentials.readRecord.bind(credentials)
  let gated = true
  credentials.readRecord = async (key) => {
    if (gated && key === flowKey) {
      gated = false
      const stale = credentials.records.get(key)
      await gate
      return stale
    }
    return originalRead(key)
  }

  authorization.behavior = async () => ({ status: 'authorized' })
  bridge.begin(flowKey)
  // A refresh rotation reached the active key while the pre-sync was stalled.
  credentials.records.set(flowKey, grantRecord({ accountId: 'acct_123', refresh: 'R_NEW' }))

  let logoutSettled = false
  const logout = bridge.logout(flowKey).finally(() => { logoutSettled = true })
  await settle()
  assert.equal(logoutSettled, false, 'logout must wait for the pending vault sync')
  assert.equal(
    credentials.records.has(flowKey),
    true,
    'logout must not delete the active key before the pending sync settles',
  )

  release()
  await logout
  await settle()
  assert.equal(credentials.records.has(flowKey), false)
  assert.equal(credentials.records.get(keyA).payload.refresh, 'R_NEW')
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
  await settle()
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

/** Build a grant record whose optional email/plan claims live inside a fake JWT. */
function grantRecord({ access = 'SECRET_ACCESS', refresh = 'SECRET_REFRESH', expires = 2100000000000, accountId, email, planType } = {}) {
  const payload = { type: 'oauth', access, refresh, expires }
  if (accountId !== undefined) payload.accountId = accountId
  if (email !== undefined || planType !== undefined) {
    const claims = {}
    if (email !== undefined) claims['https://api.openai.com/profile'] = { email }
    if (planType !== undefined) claims['https://api.openai.com/auth'] = { chatgpt_plan_type: planType }
    payload.access = fakeJwt(claims)
  }
  return { kind: 'grant', payload }
}

function vaultKeys(credentials) {
  return [...credentials.records.keys()].filter(key => key.startsWith('pi-ai-oauth/'))
}

test('account routes enforce two-segment keys, strict slot ids, and missing accounts', async () => {
  const { bridge } = setup()
  const badStatus = expected => error => error instanceof BridgeError && error.status === expected

  for (const badSlot of ['', 'abc', 'a'.repeat(33), 'BAD_SLOT', 'bad_slot', 'bad.slot', 'bad-slot', 'a/b/c']) {
    await assert.rejects(() => bridge.switchAccount(flowKey, badSlot), badStatus(400), `switch slot ${JSON.stringify(badSlot)}`)
    await assert.rejects(() => bridge.removeAccount(flowKey, badSlot), badStatus(400), `remove slot ${JSON.stringify(badSlot)}`)
  }
  for (const badKey of ['other/plugin', 'llm-pi-ai/Bad_Provider', 'llm-pi-ai/a/b']) {
    await assert.rejects(() => bridge.switchAccount(badKey, 'a1b2c3d4'), badStatus(400), `switch key ${badKey}`)
    await assert.rejects(() => bridge.removeAccount(badKey, 'a1b2c3d4'), badStatus(400), `remove key ${badKey}`)
  }
  await assert.rejects(() => bridge.switchAccount(flowKey, 'a1b2c3d4'), badStatus(404))
  await assert.rejects(() => bridge.removeAccount(flowKey, 'a1b2c3d4'), badStatus(404))
  await assert.rejects(() => bridge.switchAccount('llm-pi-ai/missing', 'a1b2c3d4'), badStatus(404))
})

test('old users with an un-vaulted active grant are adopted once into a strict two-segment vault key', async () => {
  const { credentials, bridge } = setup()
  let flows = await bridge.listFlows()
  let account = flows[0].accounts[0]
  const slotId = account.slotId
  assert.equal(flows[0].accounts.length, 1)
  assert.equal(account.accountId, 'acct_123')
  assert.equal(account.active, true)
  assert.match(account.slotId, /^[a-z0-9]{8}$/)
  assert.equal(flows[0].switching, false)

  let keys = vaultKeys(credentials)
  assert.equal(keys.length, 1)
  assert.match(keys[0], /^pi-ai-oauth\/openai-codex-[a-z0-9]{8}$/)
  for (const segment of keys[0].split('/')) assert.match(segment, /^[a-z][a-z0-9-]*$/)
  assert.equal(credentials.records.get(keys[0]).payload.refresh, 'SECRET_REFRESH')
  assert.ok(!JSON.stringify(flows).includes('SECRET_REFRESH'))
  assert.ok(!JSON.stringify(flows).includes('SECRET_ACCESS'))

  flows = await bridge.listFlows()
  account = flows[0].accounts[0]
  assert.equal(flows[0].accounts.length, 1)
  assert.equal(account.slotId, slotId)
  assert.equal(vaultKeys(credentials).length, 1)
})

test('begin backs up the active grant before login, then saves a second account without leaks', async () => {
  const { authorization, credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  credentials.records.set(keyA, grantRecord({ accountId: 'acct_123', refresh: 'REFRESH_OLD' }))
  // Simulate a refresh-token rotation that only reached the active key.
  credentials.records.set(flowKey, grantRecord({ accountId: 'acct_123', refresh: 'REFRESH_NEW' }))
  let vaultAtStart
  authorization.behavior = async () => {
    vaultAtStart = credentials.records.get(keyA).payload.refresh
    credentials.records.set(flowKey, grantRecord({ accountId: 'acct_234', refresh: 'REFRESH_ACCT2' }))
    return { status: 'authorized' }
  }
  bridge.begin(flowKey)
  await settle()

  assert.equal(vaultAtStart, 'REFRESH_NEW')
  const flow = (await bridge.listFlows()).find(candidate => candidate.key === flowKey)
  assert.equal(flow.attempt.status, 'authorized')
  const keys = vaultKeys(credentials)
  assert.equal(keys.length, 2)
  assert.equal(credentials.records.get(keyA).payload.refresh, 'REFRESH_NEW')
  assert.equal(credentials.records.get(flowKey).payload.accountId, 'acct_234')
  assert.equal(flow.credentialStatus.accountId, 'acct_234')
  assert.equal(flow.accounts.length, 2)
  assert.equal(flow.accounts[0].accountId, 'acct_234')
  assert.equal(flow.accounts[0].active, true)
  assert.equal(flow.accounts[1].accountId, 'acct_123')
  assert.equal(flow.accounts[1].active, false)
  const serialized = JSON.stringify(flow)
  for (const secret of ['REFRESH_NEW', 'REFRESH_OLD', 'REFRESH_ACCT2', 'SECRET_ACCESS', 'SECRET_REFRESH']) {
    assert.ok(!serialized.includes(secret), `flow leaked ${secret}`)
  }
})

test('re-login to the same account updates its vault slot without duplicates', async () => {
  const { authorization, credentials, bridge } = setup()
  let flows = await bridge.listFlows()
  const slotId = flows[0].accounts[0].slotId
  authorization.behavior = async () => {
    credentials.records.set(flowKey, grantRecord({ accountId: 'acct_123', refresh: 'REFRESH_RELOGIN' }))
    return { status: 'authorized' }
  }
  bridge.begin(flowKey)
  await settle()
  flows = await bridge.listFlows()
  assert.equal(flows[0].accounts.length, 1)
  assert.equal(flows[0].accounts[0].slotId, slotId)
  assert.equal(flows[0].accounts[0].active, true)
  const keys = vaultKeys(credentials)
  assert.equal(keys.length, 1)
  assert.equal(credentials.records.get(keys[0]).payload.refresh, 'REFRESH_RELOGIN')
  assert.equal(credentials.records.get(flowKey).payload.refresh, 'REFRESH_RELOGIN')
})

test('email matching backs up a refreshed grant on logout and keeps the vault account', async () => {
  const { credentials, bridge } = setup()
  const vaultKey = 'pi-ai-oauth/openai-codex-e1e2e3e4'
  credentials.records.set(vaultKey, grantRecord({ email: 'dev@example.com', refresh: 'R_OLD' }))
  credentials.records.set(flowKey, grantRecord({ email: 'dev@example.com', refresh: 'R_NEW' }))
  let flow = (await bridge.listFlows())[0]
  assert.equal(flow.accounts.length, 1)
  assert.equal(flow.accounts[0].slotId, 'e1e2e3e4')
  assert.equal(flow.accounts[0].email, 'dev@example.com')
  assert.equal(flow.accounts[0].active, true)

  await bridge.logout(flowKey)
  assert.equal(credentials.records.has(flowKey), false)
  assert.equal(credentials.records.get(vaultKey).payload.refresh, 'R_NEW')
  flow = (await bridge.listFlows())[0]
  assert.deepEqual(flow.credentialStatus, { configured: false })
  assert.equal(flow.accounts.length, 1)
  assert.equal(flow.accounts[0].active, false)
})

test('switchAccount backs up the active grant and activates the target slot', async () => {
  const { credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const slotB = 'b2c3d4e5'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  const keyB = `pi-ai-oauth/openai-codex-${slotB}`
  credentials.records.set(keyA, grantRecord({ accountId: 'acct_1', refresh: 'R1_OLD' }))
  credentials.records.set(keyB, grantRecord({ accountId: 'acct_2', refresh: 'R2' }))
  credentials.records.set(flowKey, grantRecord({ accountId: 'acct_1', refresh: 'R1_NEW' }))

  let flows = await bridge.listFlows()
  assert.equal(flows[0].accounts.length, 2)
  assert.equal(flows[0].accounts[0].slotId, slotA)
  assert.equal(flows[0].accounts[0].active, true)

  await bridge.switchAccount(flowKey, slotB)
  assert.equal(credentials.records.get(keyA).payload.refresh, 'R1_NEW')
  assert.equal(credentials.records.get(flowKey).payload.accountId, 'acct_2')
  assert.equal(credentials.records.get(flowKey).payload.refresh, 'R2')
  flows = await bridge.listFlows()
  assert.equal(flows[0].credentialStatus.accountId, 'acct_2')
  assert.equal(flows[0].accounts[0].slotId, slotB)
  assert.equal(flows[0].accounts[0].active, true)
  assert.equal(flows[0].accounts[1].active, false)
  assert.ok(!JSON.stringify(flows).includes('R1_NEW'))
  assert.ok(!JSON.stringify(flows).includes('R2'))

  // Switching to the already-active account must not roll back a fresh token.
  credentials.records.set(flowKey, grantRecord({ accountId: 'acct_2', refresh: 'R2_NEW' }))
  await bridge.switchAccount(flowKey, slotB)
  assert.equal(credentials.records.get(keyB).payload.refresh, 'R2_NEW')
  assert.equal(credentials.records.get(flowKey).payload.refresh, 'R2_NEW')
})

test('removeAccount deletes vault slots and clears the active key only for the active account', async () => {
  const { credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const slotB = 'b2c3d4e5'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  const keyB = `pi-ai-oauth/openai-codex-${slotB}`
  credentials.records.set(keyA, grantRecord({ accountId: 'acct_1', refresh: 'R1' }))
  credentials.records.set(keyB, grantRecord({ accountId: 'acct_2', refresh: 'R2' }))
  credentials.records.set(flowKey, grantRecord({ accountId: 'acct_2', refresh: 'R2_NEW' }))

  await bridge.removeAccount(flowKey, slotA)
  assert.equal(credentials.records.has(keyA), false)
  assert.equal(credentials.records.has(keyB), true)
  assert.equal(credentials.records.get(flowKey).payload.accountId, 'acct_2')
  let flows = await bridge.listFlows()
  assert.equal(flows[0].accounts.length, 1)
  assert.equal(flows[0].accounts[0].slotId, slotB)
  assert.equal(flows[0].accounts[0].active, true)

  await bridge.removeAccount(flowKey, slotB)
  assert.equal(credentials.records.has(keyB), false)
  assert.equal(credentials.records.has(flowKey), false)
  flows = await bridge.listFlows()
  assert.deepEqual(flows[0].credentialStatus, { configured: false })
  assert.deepEqual(flows[0].accounts, [])
})

test('switch/remove are refused with 409 while authorizing or while another account operation holds the key', async () => {
  const { authorization, credentials, bridge } = setup()
  const slotB = 'b2c3d4e5'
  const keyB = `pi-ai-oauth/openai-codex-${slotB}`
  credentials.records.set(keyB, grantRecord({ accountId: 'acct_2', refresh: 'R2' }))

  authorization.running.add(flowKey)
  await assert.rejects(() => bridge.switchAccount(flowKey, slotB), error => (
    error instanceof BridgeError && error.status === 409
  ))
  await assert.rejects(() => bridge.removeAccount(flowKey, slotB), error => (
    error instanceof BridgeError && error.status === 409
  ))
  authorization.running.delete(flowKey)

  const first = bridge.switchAccount(flowKey, slotB)
  const second = bridge.switchAccount(flowKey, slotB)
  const third = bridge.removeAccount(flowKey, slotB)
  const fourth = bridge.logout(flowKey)
  assert.throws(() => bridge.begin(flowKey), error => (
    error instanceof BridgeError && error.status === 409 && error.code === 'ACCOUNT_BUSY'
  ))
  for (const pending of [second, third, fourth]) {
    await assert.rejects(() => pending, error => (
      error instanceof BridgeError && error.status === 409 && error.code === 'ACCOUNT_BUSY'
    ))
  }
  await first
  assert.equal(credentials.records.get(flowKey).payload.accountId, 'acct_2')
})

test('switch/remove are refused with 409 while this page has a running attempt', async () => {
  const { authorization, credentials, bridge } = setup()
  const slotB = 'b2c3d4e5'
  credentials.records.set(`pi-ai-oauth/openai-codex-${slotB}`, grantRecord({ accountId: 'acct_2', refresh: 'R2' }))
  authorization.behavior = async ({ interaction }) => {
    await interaction.prompt({ kind: 'select', message: 'Pick', options: [{ id: 'browser', label: 'Browser' }] })
    return { status: 'authorized' }
  }
  bridge.begin(flowKey)
  await settle()
  await assert.rejects(() => bridge.switchAccount(flowKey, slotB), error => (
    error instanceof BridgeError && error.status === 409
  ))
  await assert.rejects(() => bridge.removeAccount(flowKey, slotB), error => (
    error instanceof BridgeError && error.status === 409
  ))
  bridge.dispose()
})

test('listFlows reports switching while an account mutation holds the key', async () => {
  const { credentials, bridge } = setup()
  const slotB = 'b2c3d4e5'
  const keyB = `pi-ai-oauth/openai-codex-${slotB}`
  credentials.records.set(keyB, grantRecord({ accountId: 'acct_2', refresh: 'R2' }))
  const originalRead = credentials.readRecord.bind(credentials)
  let release
  const gate = new Promise(resolve => { release = resolve })
  let gated = true
  credentials.readRecord = async (key) => {
    if (gated && key === keyB) {
      gated = false
      await gate
    }
    return originalRead(key)
  }

  const pendingSwitch = bridge.switchAccount(flowKey, slotB)
  const during = (await bridge.listFlows()).find(flow => flow.key === flowKey)
  assert.equal(during.switching, true)
  release()
  await pendingSwitch
  const after = (await bridge.listFlows()).find(flow => flow.key === flowKey)
  assert.equal(after.switching, false)
})
