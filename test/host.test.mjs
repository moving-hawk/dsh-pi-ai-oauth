import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { apply, inject } from '../src/host/index.ts'

const flowKey = 'llm-pi-ai/openai-codex'
const settle = () => new Promise(resolve => setImmediate(resolve))

class MockAuthorization {
  constructor() {
    this.flows = [
      { key: flowKey, label: 'OpenAI Codex', methods: [{ id: 'oauth', label: 'OAuth' }] },
      { key: 'llm-pi-ai/anthropic', label: 'Anthropic', methods: [{ id: 'oauth', label: 'OAuth' }] },
    ]
    this.running = new Set()
    this.cancelled = []
    this.records = null
    this.behavior = async ({ interaction, key }) => {
      await interaction.prompt({
        kind: 'select', message: 'Pick',
        options: [{ id: 'browser', label: 'Browser login' }, { id: 'device_code', label: 'Device code' }],
      })
      interaction.notify({ message: 'Enter code', url: 'https://auth.openai.com/codex/device', code: 'CODE-123' })
      this.records.set(key, {
        kind: 'grant',
        payload: { access: 'TOP_SECRET_ACCESS', refresh: 'TOP_SECRET_REFRESH', expires: 2100000000000, accountId: 'acct_9' },
      })
      return { status: 'authorized' }
    }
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

test('Host routes mount, serve sanitized JSON, enforce status codes, and clean up', async () => {
  const authorization = new MockAuthorization()
  const credentials = new MockCredentials()
  authorization.records = credentials.records
  credentials.records.set(flowKey, {
    kind: 'grant',
    payload: { access: 'SECRET_A', refresh: 'SECRET_R', expires: 1735689600000, accountId: 'acct_1' },
  })

  const routes = new Map()
  const cleanups = []
  const ctx = {
    authorization,
    credentials,
    webServer: {
      register(route) {
        assert.equal(route.kind, 'exact')
        assert.equal(route.auth, 'required')
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {
        if (typeof cleanup === 'function') cleanup()
      }
    },
  }

  assert.deepEqual([...inject], ['authorization', 'credentials', 'webServer'])
  apply(ctx)
  assert.deepEqual([...routes.keys()].sort(), [
    '/api/pi-ai-oauth/accounts/remove', '/api/pi-ai-oauth/accounts/switch',
    '/api/pi-ai-oauth/begin', '/api/pi-ai-oauth/cancel', '/api/pi-ai-oauth/flows', '/api/pi-ai-oauth/logout', '/api/pi-ai-oauth/prompt',
  ])

  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    const route = routes.get(pathname)
    if (route === undefined) {
      res.statusCode = 404
      res.end('no route')
      return
    }
    Promise.resolve(route.handler(req, res, { principal: { kind: 'owner' } }))
      .catch((error) => {
        res.statusCode = 500
        res.end(String(error))
      })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))

  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const request = async (path, init) => {
      const response = await fetch(base + path, init)
      const text = await response.text()
      let body
      try {
        body = JSON.parse(text)
      } catch {
        body = text
      }
      return { status: response.status, body, headers: response.headers }
    }
    const post = (path, body) => request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })

    // flows: order, sanitization, response headers
    let result = await request('/api/pi-ai-oauth/flows')
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('content-type'), 'application/json; charset=utf-8')
    assert.equal(result.headers.get('cache-control'), 'no-store')
    assert.deepEqual(result.body.flows.map(flow => flow.key), [flowKey, 'llm-pi-ai/anthropic'])
    assert.deepEqual(result.body.flows.map(flow => flow.inFlight), [false, false])
    assert.deepEqual(result.body.flows[0].credentialStatus, { configured: true, accountId: 'acct_1', expiresAt: 1735689600000 })
    assert.ok(!JSON.stringify(result.body).includes('SECRET'))

    result = await post('/api/pi-ai-oauth/flows', {})
    assert.equal(result.status, 405)
    assert.equal(result.headers.get('allow'), 'GET')

    // begin returns the immediate running snapshot and is single-flight
    result = await post('/api/pi-ai-oauth/begin', { key: flowKey })
    assert.equal(result.status, 200)
    assert.equal(result.body.status, 'running')
    // The bridge backs up the active grant before starting the flow, so the
    // prompt arrives shortly after the immediate running snapshot.
    await settle()
    result = await request('/api/pi-ai-oauth/flows')
    assert.equal(result.body.flows[0].attempt.pendingPrompt.kind, 'select')
    const promptId = result.body.flows[0].attempt.pendingPrompt.id
    result = await post('/api/pi-ai-oauth/begin', { key: flowKey })
    assert.equal(result.status, 409)
    assert.equal(result.body.code, 'ALREADY_IN_FLIGHT')

    // request validation and error mapping
    assert.equal((await post('/api/pi-ai-oauth/begin', { key: 'other/x' })).status, 400)
    assert.equal((await post('/api/pi-ai-oauth/begin', { key: 'llm-pi-ai/missing' })).status, 404)
    assert.equal((await post('/api/pi-ai-oauth/begin', { key: flowKey, method: 'nope' })).status, 400)
    assert.equal((await post('/api/pi-ai-oauth/begin', 'not json')).status, 400)
    assert.equal((await post('/api/pi-ai-oauth/begin', { key: 123 })).status, 400)
    assert.equal((await post('/api/pi-ai-oauth/prompt', { key: flowKey, promptId: 'wrong', value: 'x' })).status, 409)
    assert.equal((await post('/api/pi-ai-oauth/prompt', { key: flowKey, promptId, value: 42 })).status, 400)

    // answer the prompt, let the flow commit, read sanitized status
    result = await post('/api/pi-ai-oauth/prompt', { key: flowKey, promptId, value: 'device_code' })
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { ok: true })
    await settle()
    result = await request('/api/pi-ai-oauth/flows')
    const codex = result.body.flows[0]
    assert.equal(codex.attempt.status, 'authorized')
    assert.equal(codex.attempt.notice.code, 'CODE-123')
    assert.deepEqual(codex.credentialStatus, { configured: true, accountId: 'acct_9', expiresAt: 2100000000000 })
    assert.ok(!JSON.stringify(result.body).includes('TOP_SECRET'))

    // logout deletes the record and leaves an idle attempt
    result = await post('/api/pi-ai-oauth/logout', { key: flowKey })
    assert.equal(result.status, 200)
    assert.ok(credentials.deletes.includes(flowKey))
    result = await request('/api/pi-ai-oauth/flows')
    assert.deepEqual(result.body.flows[0].credentialStatus, { configured: false })
    assert.equal(result.body.flows[0].attempt.status, 'idle')

    // cancelling an idle key is a successful no-op that still forwards to authorization.cancel
    result = await post('/api/pi-ai-oauth/cancel', { key: 'llm-pi-ai/anthropic' })
    assert.equal(result.status, 200)
    assert.ok(authorization.cancelled.includes('llm-pi-ai/anthropic'))

    // saved accounts: switch/remove over HTTP without ever exposing tokens
    result = await request('/api/pi-ai-oauth/flows')
    let accounts = result.body.flows[0].accounts
    assert.equal(accounts.length, 2)
    for (const account of accounts) {
      assert.match(account.slotId, /^[a-z0-9]{8}$/)
      assert.equal(account.active, false)
      assert.ok(!('access' in account))
      assert.ok(!('refresh' in account))
    }
    const slot1 = accounts.find(account => account.accountId === 'acct_1').slotId
    const slot9 = accounts.find(account => account.accountId === 'acct_9').slotId
    result = await post('/api/pi-ai-oauth/accounts/switch', { key: flowKey, slotId: slot1 })
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { ok: true })
    result = await request('/api/pi-ai-oauth/flows')
    assert.deepEqual(result.body.flows[0].credentialStatus, {
      configured: true, accountId: 'acct_1', expiresAt: 1735689600000,
    })
    assert.equal(result.body.flows[0].accounts[0].slotId, slot1)
    assert.equal(result.body.flows[0].accounts[0].active, true)
    assert.equal(result.body.flows[0].accounts[1].active, false)
    assert.ok(!JSON.stringify(result.body).includes('SECRET'))

    // account route validation and missing slots
    assert.equal((await post('/api/pi-ai-oauth/accounts/switch', { key: flowKey, slotId: 'BAD' })).status, 400)
    assert.equal((await post('/api/pi-ai-oauth/accounts/switch', { key: flowKey, slotId: 'ffffffff' })).status, 404)
    assert.equal((await post('/api/pi-ai-oauth/accounts/switch', { key: 'other/x', slotId: slot1 })).status, 400)
    assert.equal((await post('/api/pi-ai-oauth/accounts/remove', { key: flowKey, slotId: 'ffffffff' })).status, 404)
    assert.equal((await request('/api/pi-ai-oauth/accounts/switch', { method: 'GET' })).status, 405)
    assert.equal((await request('/api/pi-ai-oauth/accounts/remove', { method: 'GET' })).status, 405)

    // in-flight authorization refuses switching/removing with 409
    authorization.running.add(flowKey)
    assert.equal((await post('/api/pi-ai-oauth/accounts/switch', { key: flowKey, slotId: slot9 })).status, 409)
    assert.equal((await post('/api/pi-ai-oauth/accounts/remove', { key: flowKey, slotId: slot9 })).status, 409)
    authorization.running.delete(flowKey)

    // remove a non-active saved account first, then the active one
    result = await post('/api/pi-ai-oauth/accounts/remove', { key: flowKey, slotId: slot9 })
    assert.equal(result.status, 200)
    result = await request('/api/pi-ai-oauth/flows')
    accounts = result.body.flows[0].accounts
    assert.equal(accounts.length, 1)
    assert.equal(accounts[0].slotId, slot1)
    assert.equal(accounts[0].active, true)
    result = await post('/api/pi-ai-oauth/accounts/remove', { key: flowKey, slotId: slot1 })
    assert.equal(result.status, 200)
    result = await request('/api/pi-ai-oauth/flows')
    assert.deepEqual(result.body.flows[0].credentialStatus, { configured: false })
    assert.deepEqual(result.body.flows[0].accounts, [])
    assert.ok(!JSON.stringify(result.body).includes('SECRET'))

    // non-owner peers are refused
    for (const path of ['/api/pi-ai-oauth/flows', '/api/pi-ai-oauth/accounts/switch', '/api/pi-ai-oauth/accounts/remove']) {
      const route = routes.get(path)
      let body = ''
      const fakeRes = {
        writableEnded: false,
        headersSent: false,
        statusCode: 0,
        setHeader() {},
        end(chunk) {
          body = String(chunk ?? '')
          this.writableEnded = true
        },
        destroy() {},
      }
      await route.handler(
        { method: path.endsWith('/flows') ? 'GET' : 'POST', url: path, headers: {} },
        fakeRes,
        { principal: { kind: 'guest' } },
      )
      assert.equal(fakeRes.statusCode, 403)
      assert.equal(JSON.parse(body).code, 'FORBIDDEN')
    }
  } finally {
    for (const cleanup of cleanups) cleanup()
    assert.equal(routes.size, 0)
    await new Promise(resolve => server.close(resolve))
  }
})
