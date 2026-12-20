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
function grantRecord({ access = 'SECRET_ACCESS', refresh = 'SECRET_REFRESH', expires = 2100000000000, accountId, email, planType, clientId } = {}) {
  const payload = { type: 'oauth', access, refresh, expires }
  if (accountId !== undefined) payload.accountId = accountId
  if (clientId !== undefined) payload.clientId = clientId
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

function openaiVaultKeys(credentials) {
  return [...credentials.records.keys()].filter(key => /^pi-ai-oauth\/openai-[0-9a-f]{8}$/.test(key))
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

const openaiKey = 'llm-pi-ai/openai'

function addOpenAIApiKeyFlow(authorization, methods = [{ id: 'api-key', label: 'OpenAI API key' }]) {
  authorization.flows.unshift({ key: openaiKey, label: 'OpenAI', methods })
}

function siwcResult(overrides = {}) {
  const { access = 'SIWC_ACCESS', refresh = 'SIWC_REFRESH', clientId = 'CLIENT_1', metadata = {} } = overrides
  return {
    grant: {
      type: 'oauth',
      access,
      refresh,
      expires: 2100000000000,
      clientId,
      scopes: ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'],
    },
    metadata,
  }
}

function localLogin(result, { onNotify, onPrompt } = {}) {
  const calls = []
  const fn = async (interaction, options) => {
    calls.push({ interaction, options })
    interaction.notify({ message: 'Complete sign-in in your browser.', url: 'https://auth.openai.com/api/accounts/authorize?x=1' })
    if (onPrompt !== undefined) await onPrompt(interaction)
    if (onNotify !== undefined) onNotify(interaction)
    return typeof result === 'function' ? result(interaction, options) : result
  }
  fn.calls = calls
  return fn
}

test('listFlows synthesizes OpenAI (SIWC) first, openai-codex second, and defers to a host oauth method', async () => {
  const { authorization, bridge } = setup()
  addOpenAIApiKeyFlow(authorization)
  let flows = await bridge.listFlows()
  assert.deepEqual(flows.map(flow => flow.key), [openaiKey, flowKey, otherKey])
  assert.equal(flows[0].label, 'OpenAI (SIWC)')
  assert.deepEqual(flows[0].methods, [{ id: 'oauth', label: 'Sign in with ChatGPT' }])
  assert.equal(flows[1].label, 'OpenAI Codex')
  assert.equal(flows[2].key, otherKey)

  // Once the host itself offers oauth for openai, its entry wins.
  authorization.flows[0] = {
    key: openaiKey,
    label: 'Host OpenAI OAuth',
    methods: [{ id: 'api-key', label: 'API key' }, { id: 'oauth', label: 'Host OAuth' }],
  }
  flows = await bridge.listFlows()
  assert.equal(flows[0].label, 'Host OpenAI OAuth')
  assert.deepEqual(flows[0].methods, [
    { id: 'api-key', label: 'API key' },
    { id: 'oauth', label: 'Host OAuth' },
  ])
  bridge.dispose()
})

test('host openai oauth is preferred and begin selects oauth explicitly instead of the first method', async () => {
  const { authorization, credentials, bridge } = setup()
  addOpenAIApiKeyFlow(authorization, [{ id: 'api-key', label: 'API key' }, { id: 'oauth', label: 'Host OAuth' }])
  let localCalls = 0
  let selectedMethod
  authorization.behavior = async ({ method }) => {
    selectedMethod = method
    return { status: 'authorized' }
  }
  const hostBridge = new OAuthBridge({
    authorization,
    credentials,
    loginOpenAIChatGPT: async () => {
      localCalls += 1
      return siwcResult()
    },
  })
  const started = hostBridge.begin(openaiKey)
  assert.equal(started.method, 'oauth')
  await settle()
  assert.equal(selectedMethod, 'oauth')
  assert.equal(localCalls, 0)
  assert.throws(() => hostBridge.begin(openaiKey, 'api-key'), error => (
    error instanceof BridgeError && error.status === 400 && error.code === 'UNKNOWN_METHOD'
  ))
  hostBridge.dispose()
  bridge.dispose()
})

test('local OpenAI SIWC login emits auth_url/secret prompt/progress, overwrites API key, and backs up to vault', async () => {
  const { authorization, credentials } = setup()
  addOpenAIApiKeyFlow(authorization)
  credentials.records.set(openaiKey, { kind: 'api-key', key: 'sk-user-api-key' })
  const login = localLogin(
    siwcResult({
      metadata: { accountId: 'acct_siwc', sub: 'sub_siwc', email: 'siwc@example.com', planType: 'plus' },
    }),
    {
      async onPrompt(interaction) {
        await interaction.prompt({
          kind: 'secret',
          message: 'Complete login in your browser, or paste the final redirect URL here:',
          placeholder: 'http://127.0.0.1:1455/auth/callback',
          signal: interaction.signal,
        })
        interaction.notify({ message: 'Exchanging authorization code for tokens...' })
      },
    },
  )
  const bridge = new OAuthBridge({ authorization, credentials, loginOpenAIChatGPT: login })
  const started = bridge.begin(openaiKey)
  assert.equal(started.status, 'running')
  assert.equal(started.method, 'oauth')
  await settle()

  let flow = (await bridge.listFlows())[0]
  assert.equal(flow.key, openaiKey)
  assert.equal(flow.label, 'OpenAI (SIWC)')
  assert.equal(flow.attempt.status, 'running')
  assert.equal(flow.attempt.notice.url.startsWith('https://auth.openai.com/'), true)
  assert.equal(flow.attempt.pendingPrompt.kind, 'secret')
  assert.equal(flow.attempt.pendingPrompt.placeholder, 'http://127.0.0.1:1455/auth/callback')
  assert.equal(login.calls[0].options.credentials, credentials)

  bridge.answerPrompt(openaiKey, flow.attempt.pendingPrompt.id, 'http://127.0.0.1:1455/auth/callback?code=x')
  await settle()
  flow = (await bridge.listFlows())[0]
  assert.equal(flow.attempt.status, 'authorized')
  assert.equal(flow.attempt.notice.message, 'Exchanging authorization code for tokens...')

  const active = credentials.records.get(openaiKey)
  assert.equal(active.kind, 'grant')
  assert.equal(active.payload.access, 'SIWC_ACCESS')
  assert.equal(active.payload.refresh, 'SIWC_REFRESH')
  assert.equal(active.payload.clientId, 'CLIENT_1')
  assert.equal(active.payload.accountId, 'acct_siwc')
  assert.equal(active.payload.email, 'siwc@example.com')
  assert.equal(active.payload.planType, 'plus')
  assert.deepEqual(flow.credentialStatus, {
    configured: true,
    accountId: 'acct_siwc',
    expiresAt: 2100000000000,
    email: 'siwc@example.com',
    planType: 'plus',
  })
  const vaultKeys = [...credentials.records.keys()].filter(key => /^pi-ai-oauth\/openai-[0-9a-f]{8}$/.test(key))
  assert.equal(vaultKeys.length, 1)
  assert.match(vaultKeys[0], /^pi-ai-oauth\/openai-[0-9a-f]{8}$/)
  assert.deepEqual(credentials.records.get(vaultKeys[0]), active)
  assert.equal(flow.accounts.length, 1)
  assert.equal(flow.accounts[0].email, 'siwc@example.com')
  assert.equal(flow.accounts[0].active, true)
  const serialized = JSON.stringify(flow)
  for (const secret of ['SIWC_ACCESS', 'SIWC_REFRESH', 'sk-user-api-key', 'sub_siwc']) {
    assert.equal(serialized.includes(secret), false)
  }
  bridge.dispose()
})

test('cancelling a local OpenAI SIWC attempt does not call host cancel or overwrite credentials', async () => {
  const { authorization, credentials } = setup()
  addOpenAIApiKeyFlow(authorization)
  credentials.records.set(openaiKey, { kind: 'api-key', key: 'sk-keep' })
  const login = async (interaction) => {
    interaction.notify({ message: 'Open this URL', url: 'https://auth.openai.com/api/accounts/authorize?x=1' })
    await interaction.prompt({ kind: 'secret', message: 'Paste callback URL', signal: interaction.signal })
    return siwcResult()
  }
  const bridge = new OAuthBridge({ authorization, credentials, loginOpenAIChatGPT: login })
  bridge.begin(openaiKey)
  await settle()
  assert.equal(bridge.attempts.get(openaiKey).source, 'local')
  const pending = (await bridge.listFlows())[0].attempt.pendingPrompt
  assert.equal(pending.kind, 'secret')

  bridge.cancel(openaiKey)
  const flow = (await bridge.listFlows())[0]
  assert.equal(flow.attempt.status, 'cancelled')
  assert.equal(flow.attempt.pendingPrompt, undefined)
  assert.equal(authorization.cancelled.includes(openaiKey), false)
  await settle()
  assert.deepEqual(credentials.records.get(openaiKey), { kind: 'api-key', key: 'sk-keep' })
  bridge.dispose()
})

test('cancelling idle synthesized openai does not forward to the host API-key flow', async () => {
  const { authorization, credentials, bridge } = setup()
  addOpenAIApiKeyFlow(authorization)
  bridge.cancel(openaiKey)
  assert.equal(authorization.cancelled.includes(openaiKey), false)
  // Host-backed keys keep the old idempotent forwarding behavior.
  bridge.cancel(otherKey)
  assert.equal(authorization.cancelled.includes(otherKey), true)
  // dispose also skips host cancel for local attempts.
  let release
  const gate = new Promise(resolve => { release = resolve })
  const localBridge = new OAuthBridge({
    authorization,
    credentials,
    loginOpenAIChatGPT: async () => {
      await gate
      return siwcResult()
    },
  })
  localBridge.begin(openaiKey)
  await settle()
  localBridge.dispose()
  release()
  await settle()
  assert.equal(authorization.cancelled.includes(openaiKey), false)
  bridge.dispose()
})

test('cancellation racing the local grant write rolls back the credential record', async () => {
  const { authorization, credentials } = setup()
  addOpenAIApiKeyFlow(authorization)
  credentials.records.set(openaiKey, { kind: 'api-key', key: 'sk-original' })
  let bridge
  const originalModify = credentials.modifyRecord.bind(credentials)
  let cancelAfterWrite = true
  credentials.modifyRecord = async (key, mutate) => {
    const written = await originalModify(key, mutate)
    if (cancelAfterWrite && key === openaiKey && written?.kind === 'grant') {
      cancelAfterWrite = false
      bridge.cancel(openaiKey)
    }
    return written
  }
  bridge = new OAuthBridge({
    authorization,
    credentials,
    loginOpenAIChatGPT: async () => siwcResult(),
  })
  bridge.begin(openaiKey)
  await settle()
  const flow = (await bridge.listFlows())[0]
  assert.equal(flow.attempt.status, 'cancelled')
  assert.deepEqual(credentials.records.get(openaiKey), { kind: 'api-key', key: 'sk-original' })
  assert.equal([...credentials.records.keys()].some(key => /^pi-ai-oauth\/openai-[0-9a-f]{8}$/.test(key)), false)
  assert.equal(authorization.cancelled.includes(openaiKey), false)
  bridge.dispose()
})

test('logout never deletes a non-grant API key record', async () => {
  const { authorization, credentials, bridge } = setup()
  addOpenAIApiKeyFlow(authorization)
  credentials.records.set(openaiKey, { kind: 'api-key', key: 'sk-user' })
  await bridge.logout(openaiKey)
  assert.deepEqual(credentials.records.get(openaiKey), { kind: 'api-key', key: 'sk-user' })
  assert.equal(credentials.deletes.includes(openaiKey), false)
  assert.equal(authorization.cancelled.includes(openaiKey), false)

  // Removing a saved vault slot while the API key is active leaves the API key alone.
  const slot = 'a1b2c3d4'
  const vaultKey = `pi-ai-oauth/openai-${slot}`
  credentials.records.set(vaultKey, grantRecord({ accountId: 'acct_saved', refresh: 'R_SAVED' }))
  await bridge.removeAccount(openaiKey, slot)
  assert.equal(credentials.records.has(vaultKey), false)
  assert.deepEqual(credentials.records.get(openaiKey), { kind: 'api-key', key: 'sk-user' })
  bridge.dispose()
})

test('OpenAI SIWC multi-account vault slots stay distinct using accountId/email/sub/clientId', async () => {
  const { authorization, credentials } = setup()
  addOpenAIApiKeyFlow(authorization)
  const results = [
    siwcResult({
      access: 'ACCESS_A', refresh: 'REFRESH_A', clientId: 'client-a',
      metadata: { accountId: 'acct_a', email: 'a@example.com' },
    }),
    siwcResult({
      access: 'ACCESS_B', refresh: 'REFRESH_B', clientId: 'client-b',
      metadata: { email: 'b@example.com' },
    }),
    siwcResult({
      access: 'ACCESS_C', refresh: 'REFRESH_C', clientId: 'client-c',
      metadata: {},
    }),
  ]
  let index = 0
  const bridge = new OAuthBridge({
    authorization,
    credentials,
    loginOpenAIChatGPT: async () => results[index++],
  })
  for (let step = 0; step < results.length; step += 1) {
    bridge.begin(openaiKey)
    await settle()
    const flow = (await bridge.listFlows())[0]
    assert.equal(flow.attempt.status, 'authorized')
  }
  const flow = (await bridge.listFlows())[0]
  assert.equal(flow.accounts.length, 3)
  const slots = new Set(flow.accounts.map(account => account.slotId))
  assert.equal(slots.size, 3)
  assert.ok(flow.accounts.some(account => account.email === 'a@example.com'))
  assert.ok(flow.accounts.some(account => account.email === 'b@example.com'))
  assert.ok(flow.accounts.some(account => account.accountId === 'client-c'))
  assert.equal(flow.accounts.find(account => account.email === 'a@example.com').active, false)
  assert.equal(flow.accounts.find(account => account.accountId === 'client-c').active, true)
  // Anonymous account (no id/email/sub) fell back to its issued client id.
  assert.equal(credentials.records.get(openaiKey).payload.accountId, 'client-c')
  const vaultKeys = [...credentials.records.keys()].filter(key => /^pi-ai-oauth\/openai-[0-9a-f]{8}$/.test(key))
  assert.equal(vaultKeys.length, 3)
  const serialized = JSON.stringify(flow)
  for (const secret of ['ACCESS_A', 'REFRESH_A', 'ACCESS_B', 'REFRESH_B', 'ACCESS_C', 'REFRESH_C']) {
    assert.equal(serialized.includes(secret), false)
  }
  bridge.dispose()
})

test('same-email SIWC accounts with different accountIds keep distinct vault slots', async () => {
  const { authorization, credentials } = setup()
  addOpenAIApiKeyFlow(authorization)
  const results = [
    siwcResult({
      access: 'ACCESS_A', refresh: 'REFRESH_A', clientId: 'client-a',
      metadata: { accountId: 'acct_a', email: 'shared@example.com' },
    }),
    siwcResult({
      access: 'ACCESS_B', refresh: 'REFRESH_B', clientId: 'client-b',
      metadata: { accountId: 'acct_b', email: 'shared@example.com' },
    }),
  ]
  let index = 0
  const bridge = new OAuthBridge({
    authorization,
    credentials,
    loginOpenAIChatGPT: async () => results[index++],
  })
  for (let step = 0; step < results.length; step += 1) {
    bridge.begin(openaiKey)
    await settle()
    const flow = (await bridge.listFlows())[0]
    assert.equal(flow.attempt.status, 'authorized')
  }
  const flow = (await bridge.listFlows())[0]
  assert.equal(flow.accounts.length, 2)
  assert.equal(new Set(flow.accounts.map(account => account.slotId)).size, 2)
  assert.deepEqual(flow.accounts.map(account => account.accountId).sort(), ['acct_a', 'acct_b'])
  assert.equal(flow.accounts.find(account => account.accountId === 'acct_b').active, true)
  assert.equal(flow.accounts.find(account => account.accountId === 'acct_a').active, false)
  const vaultKeys = [...credentials.records.keys()].filter(key => /^pi-ai-oauth\/openai-[0-9a-f]{8}$/.test(key))
  assert.equal(vaultKeys.length, 2)
  const vaultRecords = vaultKeys.map(key => credentials.records.get(key))
  assert.equal(vaultRecords.find(record => record.payload.accountId === 'acct_a').payload.refresh, 'REFRESH_A')
  assert.equal(vaultRecords.find(record => record.payload.accountId === 'acct_b').payload.refresh, 'REFRESH_B')
  assert.equal(credentials.records.get(openaiKey).payload.accountId, 'acct_b')
  bridge.dispose()
})

test('a pi-ai refresh that drops SIWC metadata keeps the original vault slot and email', async () => {
  const { authorization, credentials } = setup()
  addOpenAIApiKeyFlow(authorization)
  const bridge = new OAuthBridge({
    authorization,
    credentials,
    loginOpenAIChatGPT: async () => siwcResult({
      access: 'SIWC_ACCESS',
      refresh: 'SIWC_REFRESH',
      clientId: 'CLIENT_SIWC',
      metadata: { accountId: 'acct_siwc', email: 'siwc@example.com', planType: 'plus' },
    }),
  })
  bridge.begin(openaiKey)
  await settle()

  let flow = (await bridge.listFlows())[0]
  assert.equal(flow.accounts.length, 1)
  const slotId = flow.accounts[0].slotId
  const vaultKey = `pi-ai-oauth/openai-${slotId}`
  assert.equal(credentials.records.get(vaultKey).payload.email, 'siwc@example.com')

  // The host pi-ai refresh writes back only the standard grant fields and the
  // refreshed access token carries neither the email nor the account id.
  credentials.records.set(openaiKey, {
    kind: 'grant',
    payload: {
      type: 'oauth',
      access: 'REFRESHED_ACCESS',
      refresh: 'REFRESHED_REFRESH',
      expires: 2200000000000,
      clientId: 'CLIENT_SIWC',
      scopes: ['openid', 'offline_access'],
    },
  })

  // Reading must still resolve the original slot instead of adopting an
  // anonymous 8-hex slot.
  flow = (await bridge.listFlows())[0]
  assert.equal(flow.accounts.length, 1)
  assert.equal(flow.accounts[0].slotId, slotId)
  assert.equal(flow.accounts[0].email, 'siwc@example.com')
  assert.equal(flow.accounts[0].active, true)
  assert.deepEqual(openaiVaultKeys(credentials), [vaultKey])

  // Switching to the already-active slot forces a backup sync while keeping it active.
  await bridge.switchAccount(openaiKey, slotId)

  flow = (await bridge.listFlows())[0]
  assert.equal(flow.accounts.length, 1)
  assert.equal(flow.accounts[0].slotId, slotId)
  assert.equal(flow.accounts[0].email, 'siwc@example.com')
  assert.equal(flow.accounts[0].active, true)
  assert.deepEqual(openaiVaultKeys(credentials), [vaultKey])
  const vault = credentials.records.get(vaultKey).payload
  assert.equal(vault.access, 'REFRESHED_ACCESS')
  assert.equal(vault.refresh, 'REFRESHED_REFRESH')
  assert.equal(vault.expires, 2200000000000)
  assert.equal(vault.clientId, 'CLIENT_SIWC')
  assert.deepEqual(vault.scopes, ['openid', 'offline_access'])
  assert.equal(vault.email, 'siwc@example.com')
  assert.equal(vault.accountId, 'acct_siwc')
  assert.equal(vault.planType, 'plus')
  bridge.dispose()
})

test('an active API key record never reports configured OAuth status', async () => {
  const { authorization, credentials } = setup()
  addOpenAIApiKeyFlow(authorization)
  credentials.records.set(openaiKey, { kind: 'api-key', key: 'sk-only-api-key' })
  const bridge = new OAuthBridge({ authorization, credentials })
  const flow = (await bridge.listFlows())[0]
  assert.equal(flow.key, openaiKey)
  assert.deepEqual(flow.credentialStatus, { configured: false })
  assert.deepEqual(flow.accounts, [])
  assert.equal(JSON.stringify(flow).includes('sk-only-api-key'), false)
  bridge.dispose()
})

test('local OpenAI SIWC failures surface as error snapshots and leave the API key intact', async () => {
  const { authorization, credentials } = setup()
  addOpenAIApiKeyFlow(authorization)
  credentials.records.set(openaiKey, { kind: 'api-key', key: 'sk-safe' })
  const bridge = new OAuthBridge({
    authorization,
    credentials,
    loginOpenAIChatGPT: async () => {
      throw new Error('Port 1455 is in use')
    },
  })
  bridge.begin(openaiKey)
  await settle()
  const flow = (await bridge.listFlows())[0]
  assert.equal(flow.attempt.status, 'error')
  assert.equal(flow.attempt.error, 'Port 1455 is in use')
  assert.deepEqual(credentials.records.get(openaiKey), { kind: 'api-key', key: 'sk-safe' })
  bridge.dispose()
})

test('a client-id match with multiple same-client slots never merges into the first slot', async () => {
  const { credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const slotB = 'b2c3d4e5'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  const keyB = `pi-ai-oauth/openai-codex-${slotB}`
  credentials.records.set(keyA, grantRecord({ accountId: 'acct_a', clientId: 'shared-client', refresh: 'R_A' }))
  credentials.records.set(keyB, grantRecord({ accountId: 'acct_b', clientId: 'shared-client', refresh: 'R_B' }))
  // A refresh dropped accountId/email but kept the shared client id.
  credentials.records.set(flowKey, grantRecord({ clientId: 'shared-client', refresh: 'R_REFRESHED' }))

  const flow = (await bridge.listFlows())[0]
  assert.equal(credentials.records.get(keyA).payload.refresh, 'R_A')
  assert.equal(credentials.records.get(keyB).payload.refresh, 'R_B')
  assert.equal(credentials.records.get(keyA).payload.accountId, 'acct_a')
  assert.equal(credentials.records.get(keyB).payload.accountId, 'acct_b')
  assert.equal(flow.accounts.length, 3)
  const adopted = flow.accounts.find(account => account.slotId !== slotA && account.slotId !== slotB)
  assert.ok(adopted !== undefined)
  assert.equal(credentials.records.get(`pi-ai-oauth/openai-codex-${adopted.slotId}`).payload.refresh, 'R_REFRESHED')
})

test('a client-id match with conflicting emails never overwrites a slot', async () => {
  const { credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const slotB = 'b2c3d4e5'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  const keyB = `pi-ai-oauth/openai-codex-${slotB}`
  credentials.records.set(keyA, grantRecord({ email: 'a@example.com', clientId: 'shared-client', refresh: 'R_A' }))
  credentials.records.set(keyB, grantRecord({ email: 'b@example.com', clientId: 'shared-client', refresh: 'R_B' }))
  credentials.records.set(flowKey, grantRecord({ email: 'c@example.com', clientId: 'shared-client', refresh: 'R_C' }))

  const flow = (await bridge.listFlows())[0]
  assert.equal(credentials.records.get(keyA).payload.refresh, 'R_A')
  assert.equal(credentials.records.get(keyB).payload.refresh, 'R_B')
  assert.equal(flow.accounts.length, 3)
  const adopted = flow.accounts.find(account => account.slotId !== slotA && account.slotId !== slotB)
  assert.ok(adopted !== undefined)
  assert.equal(adopted.email, 'c@example.com')
  assert.equal(credentials.records.get(`pi-ai-oauth/openai-codex-${adopted.slotId}`).payload.refresh, 'R_C')
})

test('anonymous fallback matching skips slots with a different client id', async () => {
  const { credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  credentials.records.set(keyA, grantRecord({ clientId: 'old-client', refresh: 'R_OLD' }))
  credentials.records.set(flowKey, grantRecord({ clientId: 'new-client', refresh: 'R_NEW' }))

  const flow = (await bridge.listFlows())[0]
  assert.equal(credentials.records.get(keyA).payload.refresh, 'R_OLD')
  assert.equal(credentials.records.get(keyA).payload.clientId, 'old-client')
  assert.equal(flow.accounts.length, 2)
  const adopted = flow.accounts.find(account => account.slotId !== slotA)
  assert.ok(adopted !== undefined)
  assert.equal(credentials.records.get(`pi-ai-oauth/openai-codex-${adopted.slotId}`).payload.refresh, 'R_NEW')
})

test('active sync does not resurrect a vault slot deleted before the write', async () => {
  const { authorization, credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  credentials.records.set(keyA, grantRecord({ accountId: 'acct_123', refresh: 'R_OLD' }))
  credentials.records.set(flowKey, grantRecord({ accountId: 'acct_123', refresh: 'R_NEW' }))

  const originalModify = credentials.modifyRecord.bind(credentials)
  let sabotaged = false
  credentials.modifyRecord = async (key, mutate) => {
    if (!sabotaged && key === keyA) {
      sabotaged = true
      credentials.records.delete(key)
    }
    return originalModify(key, mutate)
  }
  authorization.behavior = async () => ({ status: 'cancelled' })

  bridge.begin(flowKey)
  await settle()
  assert.equal(sabotaged, true)
  assert.equal(credentials.records.has(keyA), false)
})

test('active sync does not overwrite a vault slot replaced by a non-grant record', async () => {
  const { authorization, credentials, bridge } = setup()
  const slotA = 'a1b2c3d4'
  const keyA = `pi-ai-oauth/openai-codex-${slotA}`
  credentials.records.set(keyA, grantRecord({ accountId: 'acct_123', refresh: 'R_OLD' }))
  credentials.records.set(flowKey, grantRecord({ accountId: 'acct_123', refresh: 'R_NEW' }))

  const originalModify = credentials.modifyRecord.bind(credentials)
  let sabotaged = false
  credentials.modifyRecord = async (key, mutate) => {
    if (!sabotaged && key === keyA) {
      sabotaged = true
      credentials.records.set(key, { kind: 'api-key', key: 'sk-replacement' })
    }
    return originalModify(key, mutate)
  }
  authorization.behavior = async () => ({ status: 'cancelled' })

  bridge.begin(flowKey)
  await settle()
  assert.equal(sabotaged, true)
  assert.deepEqual(credentials.records.get(keyA), { kind: 'api-key', key: 'sk-replacement' })
})
