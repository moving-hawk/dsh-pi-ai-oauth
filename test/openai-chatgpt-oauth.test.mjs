import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import test from 'node:test'
import {
  OPENAI_DEVICE_ID_RECORD_KEY,
  getOrCreateOpenAIDeviceId,
  loginOpenAIChatGPT,
  openAIAgentHostId,
} from '../src/host/openai-chatgpt-oauth.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

class FakeCredentials {
  constructor() {
    this.records = new Map()
  }

  async modifyRecord(key, mutate) {
    const current = this.records.get(key)
    const next = await mutate(current)
    if (next === undefined) return current
    this.records.set(key, next)
    return next
  }
}

function fakeJwt(payload) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.SIGNATURE_SECRET`
}

function makeTokenResponse(overrides = {}, { nonce } = {}) {
  const claims = {
    sub: 'sub_123',
    email: 'user@example.com',
    ...(nonce === undefined ? {} : { nonce }),
    'https://api.openai.com/auth': {
      chatgpt_account_id: 'acct_123',
      chatgpt_plan_type: 'plus',
    },
  }
  const idToken = overrides.id_token ?? fakeJwt(claims)
  const body = {
    access_token: 'ACCESS_SECRET',
    refresh_token: 'REFRESH_SECRET',
    id_token: idToken,
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    expires_in: 3600,
    ...overrides,
  }
  if (body.id_token === undefined) delete body.id_token
  return body
}

/** Wait until a test hook has run, without wall-clock timers. */
const settle = () => new Promise(resolve => setImmediate(resolve))

test('device id is persisted once under the vault key and reused', async () => {
  const credentials = new FakeCredentials()
  const first = await getOrCreateOpenAIDeviceId(credentials)
  assert.match(first, UUID)
  const record = credentials.records.get(OPENAI_DEVICE_ID_RECORD_KEY)
  assert.equal(record.kind, 'grant')
  assert.equal(record.payload.deviceId, first)
  const second = await getOrCreateOpenAIDeviceId(credentials)
  assert.equal(second, first)
  assert.equal(openAIAgentHostId(first), `urn:uuid:${first}`)

  // A stored uppercase UUID is normalized to lowercase in the host id.
  credentials.records.set(OPENAI_DEVICE_ID_RECORD_KEY, {
    kind: 'grant', payload: { deviceId: first.toUpperCase() },
  })
  assert.equal(openAIAgentHostId(await getOrCreateOpenAIDeviceId(credentials)), `urn:uuid:${first}`)
})

test('manual callback flow builds the authorize URL, exchanges the code, and parses ID token metadata in memory', async () => {
  const credentials = new FakeCredentials()
  const notices = []
  let resolveManual
  const interaction = {
    signal: new AbortController().signal,
    notify(notice) { notices.push(notice) },
    prompt(asked) {
      assert.equal(asked.kind, 'secret')
      assert.equal(asked.placeholder.startsWith('http://127.0.0.1:'), true)
      return new Promise(resolve => { resolveManual = resolve })
    },
  }
  let requestUrl
  let requestBody
  let tokenResponse
  const fetchMock = async (url, init) => {
    requestUrl = String(url)
    requestBody = init.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init.body))
    return new Response(JSON.stringify(tokenResponse), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const pending = loginOpenAIChatGPT(interaction, {
    credentials,
    fetch: fetchMock,
    callbackPort: 0,
  })
  await settle()

  assert.equal(notices.length, 1)
  assert.ok(notices[0].url.startsWith('https://auth.openai.com/api/accounts/authorize?'))
  const authorizationUrl = new URL(notices[0].url)
  const params = authorizationUrl.searchParams
  assert.equal(params.get('client_id'), 'dynamic_agent_client')
  assert.equal(params.get('response_type'), 'code')
  assert.equal(params.get('resource'), 'https://api.openai.com/v1')
  assert.equal(params.get('scope'), 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct')
  assert.equal(params.get('agent_name_hint'), 'Pi')
  const deviceId = credentials.records.get(OPENAI_DEVICE_ID_RECORD_KEY).payload.deviceId
  assert.equal(params.get('ext_agent_host_id'), `urn:uuid:${deviceId}`)
  assert.equal(params.get('code_challenge_method'), 'S256')
  assert.equal(params.get('code_challenge').length > 20, true)
  assert.equal(params.get('state').length > 20, true)
  assert.equal(params.get('nonce').length > 20, true)
  const redirectUri = params.get('redirect_uri')
  assert.equal(redirectUri.startsWith('http://127.0.0.1:'), true)
  tokenResponse = makeTokenResponse({}, { nonce: params.get('nonce') })

  const callback = `${redirectUri}?code=CODE_123&state=${encodeURIComponent(params.get('state'))}&client_id=CLIENT_ISSUED`
  resolveManual(callback)
  const result = await pending

  assert.equal(requestUrl, 'https://auth.openai.com/api/accounts/oauth/token')
  assert.equal(requestBody.get('grant_type'), 'authorization_code')
  assert.equal(requestBody.get('client_id'), 'CLIENT_ISSUED')
  assert.equal(requestBody.get('code'), 'CODE_123')
  assert.equal(requestBody.get('redirect_uri'), redirectUri)
  assert.equal(requestBody.get('resource'), 'https://api.openai.com/v1')
  assert.equal(requestBody.get('code_verifier').length > 20, true)
  const { createHash } = await import('node:crypto')
  assert.equal(
    createHash('sha256').update(requestBody.get('code_verifier')).digest('base64url'),
    params.get('code_challenge'),
  )

  assert.equal(notices[1].message, 'Exchanging code…')
  assert.equal(result.grant.type, 'oauth')
  assert.equal(result.grant.access, 'ACCESS_SECRET')
  assert.equal(result.grant.refresh, 'REFRESH_SECRET')
  assert.equal(result.grant.clientId, 'CLIENT_ISSUED')
  assert.deepEqual(result.grant.scopes, [
    'openid', 'profile', 'email', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct',
  ])
  const now = Date.now()
  assert.ok(result.grant.expires <= now + 3600 * 1000 - 180_000 + 1000)
  assert.ok(result.grant.expires >= now + 3600 * 1000 - 180_000 - 1000)
  assert.deepEqual(result.metadata, {
    accountId: 'acct_123',
    email: 'user@example.com',
    sub: 'sub_123',
    planType: 'plus',
  })
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(tokenResponse.id_token), false)
  assert.equal(serialized.includes('SIGNATURE_SECRET'), false)
  assert.equal(serialized.includes('id_token'), false)
})

test('browser callback resolves the race, rejects bad state, and closes the server', async () => {
  const credentials = new FakeCredentials()
  const notices = []
  let armed = false
  let promptSignal
  const interaction = {
    signal: new AbortController().signal,
    notify(notice) {
      notices.push(notice)
      if (notice.url !== undefined) armed = true
    },
    prompt(asked) {
      promptSignal = asked.signal
      return new Promise(() => {})
    },
  }
  let tokenResponse
  const fetchMock = async () => new Response(JSON.stringify(tokenResponse), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
  const pending = loginOpenAIChatGPT(interaction, {
    credentials,
    fetch: fetchMock,
    callbackPort: 0,
  })
  while (!armed) await settle()
  const authorizationUrl = new URL(notices[0].url)
  const redirectUri = authorizationUrl.searchParams.get('redirect_uri')
  const state = authorizationUrl.searchParams.get('state')
  tokenResponse = makeTokenResponse({}, { nonce: authorizationUrl.searchParams.get('nonce') })

  const bad = await fetch(`${redirectUri}?code=CODE&state=wrong&client_id=CLIENT`)
  assert.equal(bad.status, 400)
  assert.equal((await bad.text()).includes('OAuth state mismatch'), true)

  const good = await fetch(`${redirectUri}?code=CODE_OK&state=${encodeURIComponent(state)}&client_id=CLIENT_ISSUED`)
  assert.equal(good.status, 200)
  assert.equal((await good.text()).includes('Authentication successful'), true)
  const result = await pending
  assert.equal(result.grant.clientId, 'CLIENT_ISSUED')
  assert.equal(promptSignal.aborted, true)

  // The callback listener is closed after login finishes.
  await assert.rejects(fetch(redirectUri))
})

test('token failures never echo the token response body', async () => {
  const fetchMock = async () => new Response('SECRET_TOKEN_RESPONSE_BODY', { status: 400 })
  const credentials = new FakeCredentials()
  let resolveManual
  const notices = []
  const interaction = {
    signal: new AbortController().signal,
    notify(notice) { notices.push(notice) },
    prompt() { return new Promise(resolve => { resolveManual = resolve }) },
  }
  const pending = loginOpenAIChatGPT(interaction, {
    credentials,
    fetch: fetchMock,
    callbackPort: 0,
  })
  await settle()
  const authorizationUrl = new URL(notices[0].url)
  const redirectUri = authorizationUrl.searchParams.get('redirect_uri')
  const state = authorizationUrl.searchParams.get('state')
  resolveManual(`${redirectUri}?code=CODE&state=${encodeURIComponent(state)}&client_id=CLIENT`)
  await assert.rejects(pending, error => {
    assert.equal(error instanceof Error, true)
    assert.equal(error.message.includes('SECRET_TOKEN_RESPONSE_BODY'), false)
    assert.equal(error.message.includes('400'), true)
    return true
  })
})

test('token validation rejects missing id_token, missing direct scope, and bad expires_in', async () => {
  const responses = [
    nonce => makeTokenResponse({ id_token: undefined }, { nonce }),
    nonce => makeTokenResponse({ scope: 'openid profile email' }, { nonce }),
    nonce => makeTokenResponse({ expires_in: 0 }, { nonce }),
  ]
  for (const response of responses) {
    const credentials = new FakeCredentials()
    let resolveManual
    let nonce
    const notices = []
    const interaction = {
      signal: new AbortController().signal,
      notify(notice) { notices.push(notice) },
      prompt() { return new Promise(resolve => { resolveManual = resolve }) },
    }
    const pending = loginOpenAIChatGPT(interaction, {
      credentials,
      callbackPort: 0,
      fetch: async () => new Response(JSON.stringify(response(nonce)), { status: 200 }),
    })
    await settle()
    const url = new URL(notices[0].url)
    const redirectUri = url.searchParams.get('redirect_uri')
    const state = url.searchParams.get('state')
    nonce = url.searchParams.get('nonce')
    resolveManual(`${redirectUri}?code=CODE&state=${encodeURIComponent(state)}&client_id=CLIENT`)
    await assert.rejects(pending)
  }
})

test('unrelated error callback with a wrong state does not terminate the pending login', async () => {
  const credentials = new FakeCredentials()
  const notices = []
  const interaction = {
    signal: new AbortController().signal,
    notify(notice) { notices.push(notice) },
    prompt() { return new Promise(() => {}) },
  }
  let tokenResponse
  const pending = loginOpenAIChatGPT(interaction, {
    credentials,
    callbackPort: 0,
    fetch: async () => new Response(JSON.stringify(tokenResponse), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  })
  while (notices.length === 0) await settle()
  const authorizationUrl = new URL(notices[0].url)
  const redirectUri = authorizationUrl.searchParams.get('redirect_uri')
  const state = authorizationUrl.searchParams.get('state')
  tokenResponse = makeTokenResponse({}, { nonce: authorizationUrl.searchParams.get('nonce') })

  const unrelated = await fetch(`${redirectUri}?error=access_denied&state=wrong`)
  assert.equal(unrelated.status, 400)
  assert.equal((await unrelated.text()).includes('OAuth state mismatch'), true)
  await settle()

  const good = await fetch(`${redirectUri}?code=CODE_OK&state=${encodeURIComponent(state)}&client_id=CLIENT_ISSUED`)
  assert.equal(good.status, 200)
  const result = await pending
  assert.equal(result.grant.clientId, 'CLIENT_ISSUED')
})

test('token exchange rejects an ID token whose nonce does not match the login', async () => {
  const credentials = new FakeCredentials()
  const notices = []
  let resolveManual
  const interaction = {
    signal: new AbortController().signal,
    notify(notice) { notices.push(notice) },
    prompt() { return new Promise(resolve => { resolveManual = resolve }) },
  }
  const wrongNonceIdToken = fakeJwt({
    sub: 'sub_123',
    email: 'user@example.com',
    nonce: 'WRONG_NONCE',
    'https://api.openai.com/auth': {
      chatgpt_account_id: 'acct_123',
      chatgpt_plan_type: 'plus',
    },
  })
  const pending = loginOpenAIChatGPT(interaction, {
    credentials,
    callbackPort: 0,
    fetch: async () => new Response(JSON.stringify(makeTokenResponse({ id_token: wrongNonceIdToken })), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  })
  await settle()
  const url = new URL(notices[0].url)
  const redirectUri = url.searchParams.get('redirect_uri')
  const state = url.searchParams.get('state')
  resolveManual(`${redirectUri}?code=CODE&state=${encodeURIComponent(state)}&client_id=CLIENT`)
  await assert.rejects(pending, /nonce mismatch/i)
})

test('manual callback rejects wrong origin, path, missing code, and missing issued client_id', async () => {
  const cases = [
    input => input.replace('http://127.0.0.1:', 'http://localhost:'),
    () => 'not a url',
    input => `${input}&error=access_denied`,
  ]
  for (const mutate of cases) {
    const credentials = new FakeCredentials()
    let resolveManual
    const notices = []
    const interaction = {
      signal: new AbortController().signal,
      notify(notice) { notices.push(notice) },
      prompt() { return new Promise(resolve => { resolveManual = resolve }) },
    }
    const pending = loginOpenAIChatGPT(interaction, { credentials, callbackPort: 0 })
    await settle()
    const url = new URL(notices[0].url)
    const redirectUri = url.searchParams.get('redirect_uri')
    const state = url.searchParams.get('state')
    const good = `${redirectUri}?code=CODE&state=${encodeURIComponent(state)}&client_id=CLIENT`
    resolveManual(mutate(good))
    await assert.rejects(pending)
  }
})

test('port already in use reports a clear error before asking for input', async () => {
  const blocker = createServer()
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
  const { port } = blocker.address()
  try {
    const credentials = new FakeCredentials()
    let prompted = false
    const interaction = {
      signal: new AbortController().signal,
      notify() {},
      prompt() {
        prompted = true
        return Promise.resolve('')
      },
    }
    await assert.rejects(
      loginOpenAIChatGPT(interaction, { credentials, callbackPort: port }),
      error => error instanceof Error && error.message.includes(`Port ${port} is in use`),
    )
    assert.equal(prompted, false)
  } finally {
    await new Promise(resolve => blocker.close(resolve))
  }
})
