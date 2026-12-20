/**
 * Sign in with ChatGPT (OpenAI ChatGPT subscription) OAuth flow.
 *
 * This public-client flow mirrors pi-ai's `openai-chatgpt` implementation
 * (`@earendil-works/pi-ai/dist/auth/oauth/openai-chatgpt.js`) without taking a
 * runtime dependency on it. It needs only Node built-ins: the user's browser
 * completes authorization against `auth.openai.com`, the callback is received
 * on `http://127.0.0.1:1455/auth/callback`, and the resulting tokens are
 * exchanged for a pi-ai-compatible OAuth grant.
 *
 * The stable device id (a UUID identifying this installation to OpenAI) is
 * persisted through `ctx.credentials` under `pi-ai-oauth/openai-device-id`.
 * The ID token is parsed in memory only for display/slot metadata and is never
 * stored or returned. Token endpoint response bodies are never included in
 * errors or logs.
 *
 * @module dsh-pi-ai-oauth/src/host/openai-chatgpt-oauth
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

/** OAuth authorization endpoint used by Sign in with ChatGPT. */
export const OPENAI_CHATGPT_AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize'
/** OAuth token endpoint used by Sign in with ChatGPT. */
export const OPENAI_CHATGPT_TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
/** Dynamic public client id; OpenAI returns the issued client id in the callback. */
export const OPENAI_CHATGPT_DYNAMIC_CLIENT_ID = 'dynamic_agent_client'
/** Agent name hint sent on the authorization request. */
export const OPENAI_CHATGPT_AGENT_NAME_HINT = 'Pi'
/** API resource the issued token is scoped to. */
export const OPENAI_CHATGPT_RESOURCE = 'https://api.openai.com/v1'
/** Local callback listener host. */
export const OPENAI_CHATGPT_CALLBACK_HOST = '127.0.0.1'
/** Local callback listener port (shared with the Codex CLI, like pi-ai). */
export const OPENAI_CHATGPT_CALLBACK_PORT = 1455
/** Local callback path. */
export const OPENAI_CHATGPT_CALLBACK_PATH = '/auth/callback'
/** Local callback URI. */
export const OPENAI_CHATGPT_REDIRECT_URI = `http://${OPENAI_CHATGPT_CALLBACK_HOST}:${OPENAI_CHATGPT_CALLBACK_PORT}${OPENAI_CHATGPT_CALLBACK_PATH}`
/** Scope without which the subscription token cannot be used by pi-ai. */
export const OPENAI_CHATGPT_DIRECT_TOKEN_SCOPE = 'chatgpt.tokens.use.direct'
/** Full OAuth scope requested by Sign in with ChatGPT. */
export const OPENAI_CHATGPT_SCOPE = `openid profile email offline_access resource.invoke ${OPENAI_CHATGPT_DIRECT_TOKEN_SCOPE}`
/** Refresh this long before the real expiry so requests never start on a dying token. */
export const OPENAI_CHATGPT_EXPIRY_MARGIN_MS = 180_000
/** Credential record key holding this installation's stable OpenAI device id. */
export const OPENAI_DEVICE_ID_RECORD_KEY = 'pi-ai-oauth/openai-device-id'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Structural view of a credential record written through `ctx.credentials`. */
export interface OpenAICredentialRecordLike {
  kind: string
  payload?: unknown
}

/** Minimal `ctx.credentials` surface needed to persist the device id. */
export interface OpenAICredentialsStoreLike {
  modifyRecord(
    key: string,
    mutate: (current: OpenAICredentialRecordLike | undefined) => Promise<OpenAICredentialRecordLike | undefined>,
  ): Promise<OpenAICredentialRecordLike | undefined>
}

/** pi-ai-compatible OAuth grant payload for the `openai` provider. */
export interface OpenAIChatGPTGrant {
  type: 'oauth'
  access: string
  refresh: string
  expires: number
  clientId: string
  scopes: string[]
}

/** Display/slot metadata parsed in memory from the ID token; never stored verbatim. */
export interface OpenAIChatGPTMetadata {
  accountId?: string
  email?: string
  sub?: string
  planType?: string
}

/** Result of a completed Sign in with ChatGPT login. */
export interface OpenAIChatGPTLoginResult {
  grant: OpenAIChatGPTGrant
  metadata: OpenAIChatGPTMetadata
}

/** One notice emitted during a local login. */
export interface OpenAIChatGPTNotice {
  message: string
  url?: string
  code?: string
}

/** One prompt asked during a local login. */
export interface OpenAIChatGPTPrompt {
  kind: 'text' | 'secret'
  message: string
  placeholder?: string
  signal?: AbortSignal
}

/** Surface that renders notices and answers prompts for a local login. */
export interface OpenAIChatGPTInteraction {
  signal?: AbortSignal
  notify(notice: OpenAIChatGPTNotice): void
  prompt(prompt: OpenAIChatGPTPrompt): Promise<string>
}

/** Optional overrides, primarily for tests. */
export interface OpenAIChatGPTLoginOptions {
  credentials: OpenAICredentialsStoreLike
  fetch?: typeof fetch
  callbackHost?: string
  callbackPort?: number
  redirectUri?: string
  authorizeUrl?: string
  tokenUrl?: string
  resource?: string
  agentName?: string
  expiryMarginMs?: number
}

interface AuthorizationResult {
  code: string
  clientId: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function abortError(reason?: unknown): Error {
  const message = typeof reason === 'string' && reason.trim() !== ''
    ? reason
    : 'Login cancelled'
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal.reason)
}

function requireTokenString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`OpenAI OAuth token response has invalid ${field}`)
  }
  return value
}

function readDeviceId(record: OpenAICredentialRecordLike | undefined): string | undefined {
  if (record === undefined || record.kind !== 'grant' || !isPlainRecord(record.payload)) return undefined
  const value = record.payload.deviceId
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) return undefined
  return value.toLowerCase()
}

/**
 * Return the installation's stable OpenAI device id, generating and persisting
 * a UUID on first use. Subsequent calls reuse the persisted UUID.
 * @param credentials - credential store used for `pi-ai-oauth/openai-device-id`.
 * @returns lowercase UUID.
 */
export async function getOrCreateOpenAIDeviceId(credentials: OpenAICredentialsStoreLike): Promise<string> {
  let generated: string | undefined
  const stored = await credentials.modifyRecord(OPENAI_DEVICE_ID_RECORD_KEY, async (current) => {
    if (readDeviceId(current) !== undefined) return current
    generated = randomUUID()
    return { kind: 'grant', payload: { deviceId: generated } }
  })
  const resolved = readDeviceId(stored) ?? generated
  if (resolved === undefined) {
    throw new Error('Sign in with ChatGPT requires a device ID (UUID) for this installation')
  }
  return resolved
}

/** Build the `ext_agent_host_id` value from a stored device UUID. */
export function openAIAgentHostId(deviceId: string): string {
  if (!UUID_PATTERN.test(deviceId)) {
    throw new Error('Sign in with ChatGPT requires a device ID (UUID) for this installation')
  }
  return `urn:uuid:${deviceId.toLowerCase()}`
}

function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
  const parts = token.split('.')
  const encoded = parts[1]
  if (encoded === undefined || encoded === '') return undefined
  try {
    const parsed: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    return isPlainRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Parse only display/slot metadata out of the ID token, in memory, rejecting
 * an ID token whose `nonce` does not match the one sent in the authorize URL.
 */
function metadataFromIdToken(idToken: string, expectedNonce: string): OpenAIChatGPTMetadata {
  const payload = decodeJwtPayload(idToken)
  if (payload === undefined) throw new Error('Invalid OpenAI ID token')
  if (payload.nonce !== expectedNonce) throw new Error('OpenAI ID token nonce mismatch')
  const metadata: OpenAIChatGPTMetadata = {}
  const auth = payload['https://api.openai.com/auth']
  if (isPlainRecord(auth)) {
    if (typeof auth.chatgpt_account_id === 'string' && auth.chatgpt_account_id !== '') {
      metadata.accountId = auth.chatgpt_account_id
    }
    if (typeof auth.chatgpt_plan_type === 'string' && auth.chatgpt_plan_type !== '') {
      metadata.planType = auth.chatgpt_plan_type
    }
  }
  const profile = payload['https://api.openai.com/profile']
  const email = isPlainRecord(profile) && typeof profile.email === 'string'
    ? profile.email
    : typeof payload.email === 'string'
      ? payload.email
      : undefined
  if (email !== undefined && email !== '') metadata.email = email
  if (typeof payload.sub === 'string' && payload.sub !== '') metadata.sub = payload.sub
  return metadata
}

function authorizationResultFromCallback(url: URL, expectedState: string): AuthorizationResult {
  const state = url.searchParams.get('state')
  if (state === null || state === '') throw new Error('Missing OAuth state')
  if (state !== expectedState) throw new Error('OAuth state mismatch')
  const code = url.searchParams.get('code')
  if (code === null || code === '') throw new Error('Missing authorization code')
  const clientId = url.searchParams.get('client_id')?.trim()
  if (clientId === undefined || clientId === '') {
    throw new Error('Callback missing client ID')
  }
  return { code, clientId }
}

function authorizationResultFromManualInput(input: string, expectedState: string, redirectUri: string): AuthorizationResult {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error('Paste the full callback URL')
  }
  const expected = new URL(redirectUri)
  if (url.origin !== expected.origin || url.pathname !== expected.pathname) {
    throw new Error(`Callback URL must start with ${redirectUri}`)
  }
  const error = url.searchParams.get('error')
  if (error !== null && error !== '') {
    throw new Error(`ChatGPT authorization failed: ${error}`)
  }
  return authorizationResultFromCallback(url, expectedState)
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function pageHtml(title: string, message: string, details?: string): string {
  const detailBlock = details === undefined ? '' : `<p>${escapeHtml(details)}</p>`
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    ${detailBlock}
  </main>
</body>
</html>`
}

function sendHtml(response: ServerResponse, status: number, body: string): void {
  if (response.writableEnded) return
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  response.end(body)
}

interface CallbackServerHandle {
  server: Server
  port: number
  result: Promise<AuthorizationResult>
}

function startCallbackServer(
  expectedState: string,
  callbackPath: string,
  host: string,
  port: number,
): Promise<CallbackServerHandle> {
  return new Promise<CallbackServerHandle>((resolve, reject) => {
    let resolveResult: (result: AuthorizationResult) => void = () => {}
    let rejectResult: (error: Error) => void = () => {}
    const result = new Promise<AuthorizationResult>((resolvePromise, rejectPromise) => {
      resolveResult = resolvePromise
      rejectResult = rejectPromise
    })

    const handleRequest = (request: IncomingMessage, response: ServerResponse): void => {
      try {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (url.pathname !== callbackPath) {
          sendHtml(response, 404, pageHtml('Authentication failed', 'Callback route not found.'))
          return
        }
        // Validate `state` before looking at any other parameter. An unrelated
        // callback (wrong state) must not terminate the login in progress,
        // even when it carries an `error` parameter.
        const state = url.searchParams.get('state')
        if (state === null || state === '') {
          sendHtml(response, 400, pageHtml('Authentication failed', 'Missing OAuth state'))
          return
        }
        if (state !== expectedState) {
          sendHtml(response, 400, pageHtml('Authentication failed', 'OAuth state mismatch'))
          return
        }
        const error = url.searchParams.get('error')
        if (error !== null && error !== '') {
          sendHtml(response, 400, pageHtml(
            'Authentication failed',
            'ChatGPT was not connected.',
            `Error: ${error}`,
          ))
          rejectResult(new Error(`ChatGPT authorization failed: ${error}`))
          return
        }
        let authorizationResult: AuthorizationResult
        try {
          authorizationResult = authorizationResultFromCallback(url, expectedState)
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : 'Invalid callback'
          sendHtml(response, 400, pageHtml('Authentication failed', message))
          return
        }
        sendHtml(response, 200, pageHtml(
          'Authentication successful',
          'Signed in. You can close this window.',
        ))
        resolveResult(authorizationResult)
      } catch {
        sendHtml(response, 500, pageHtml('Authentication failed', 'Internal error while processing the callback.'))
      }
    }

    const server = createServer(handleRequest)
    const onListening = (): void => {
      server.removeListener('error', onError)
      server.on('error', (error) => {
        rejectResult(error instanceof Error ? error : new Error(String(error)))
      })
      const address = server.address()
      const boundPort = typeof address === 'object' && address !== null ? address.port : port
      resolve({ server, port: boundPort, result })
    }
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening)
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EADDRINUSE') {
        reject(new Error(
          `Port ${port} is in use. Cancel the other login and try again.`,
        ))
        return
      }
      reject(error)
    }
    server.once('listening', onListening)
    server.once('error', onError)
    server.listen(port, host)
  })
}

async function requestToken(
  body: URLSearchParams,
  signal: AbortSignal,
  tokenUrl: string,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body,
      signal,
    })
  } catch (error) {
    if (signal.aborted) throw abortError(signal.reason)
    throw error
  }
  if (!response.ok) {
    // Never read or echo the failing response body: it can contain token material.
    throw new Error(`OpenAI OAuth token request failed with status ${response.status}`)
  }
  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new Error('OpenAI OAuth token response must be a JSON object')
  }
  if (!isPlainRecord(data)) throw new Error('OpenAI OAuth token response must be a JSON object')
  return data
}

function credentialFromTokenResponse(
  token: Record<string, unknown>,
  clientId: string,
  expiryMarginMs: number,
  expectedNonce: string,
): { grant: OpenAIChatGPTGrant; metadata: OpenAIChatGPTMetadata } {
  const access = requireTokenString(token.access_token, 'access_token')
  const refresh = requireTokenString(token.refresh_token, 'refresh_token')
  const idToken = requireTokenString(token.id_token, 'id_token')
  const scope = requireTokenString(token.scope, 'scope')
  const expiresIn = token.expires_in
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error('OpenAI OAuth token response has invalid expires_in')
  }
  const scopes = scope.trim().split(/\s+/).filter(Boolean)
  if (!scopes.includes(OPENAI_CHATGPT_DIRECT_TOKEN_SCOPE)) {
    throw new Error(`OpenAI OAuth grant did not include ${OPENAI_CHATGPT_DIRECT_TOKEN_SCOPE}`)
  }
  const grant: OpenAIChatGPTGrant = {
    type: 'oauth',
    access,
    refresh,
    expires: Date.now() + expiresIn * 1000 - expiryMarginMs,
    clientId,
    scopes,
  }
  return { grant, metadata: metadataFromIdToken(idToken, expectedNonce) }
}

/**
 * Run the Sign in with ChatGPT browser login end-to-end.
 *
 * The callback listener is bound before the authorization URL is emitted. A
 * manual "paste the callback URL" prompt is raced against the listener and
 * withdrawn when either side settles. Both the manual URL and the browser
 * callback are validated for path, origin (manual), state, code, and the
 * server-issued client id.
 * @param interaction - notice/prompt surface for the flow.
 * @param options - credential store plus optional endpoint overrides.
 * @returns the pi-ai-compatible grant and in-memory display metadata.
 */
export async function loginOpenAIChatGPT(
  interaction: OpenAIChatGPTInteraction,
  options: OpenAIChatGPTLoginOptions,
): Promise<OpenAIChatGPTLoginResult> {
  const flowSignal = interaction.signal ?? new AbortController().signal
  throwIfAborted(flowSignal)

  const deviceId = await getOrCreateOpenAIDeviceId(options.credentials)
  throwIfAborted(flowSignal)
  const hostId = openAIAgentHostId(deviceId)

  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(32).toString('base64url')
  const nonce = randomBytes(32).toString('base64url')

  const callbackHost = options.callbackHost ?? OPENAI_CHATGPT_CALLBACK_HOST
  const callbackPort = options.callbackPort ?? OPENAI_CHATGPT_CALLBACK_PORT
  const requestedRedirectUri = options.redirectUri
  const callbackPath = requestedRedirectUri !== undefined
    ? new URL(requestedRedirectUri).pathname
    : OPENAI_CHATGPT_CALLBACK_PATH

  const manualAbort = new AbortController()
  let callback: CallbackServerHandle | undefined
  try {
    callback = await startCallbackServer(state, callbackPath, callbackHost, callbackPort)
    const redirectUri = requestedRedirectUri ?? `http://${callbackHost}:${callback.port}${callbackPath}`

    const authorizationUrl = new URL(options.authorizeUrl ?? OPENAI_CHATGPT_AUTHORIZE_URL)
    authorizationUrl.search = new URLSearchParams({
      client_id: OPENAI_CHATGPT_DYNAMIC_CLIENT_ID,
      agent_name_hint: options.agentName ?? OPENAI_CHATGPT_AGENT_NAME_HINT,
      ext_agent_host_id: hostId,
      response_type: 'code',
      redirect_uri: redirectUri,
      resource: options.resource ?? OPENAI_CHATGPT_RESOURCE,
      scope: OPENAI_CHATGPT_SCOPE,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      nonce,
    }).toString()

    interaction.notify({
      message: 'Open the link below to sign in.',
      url: authorizationUrl.toString(),
    })

    const promptSignal = AbortSignal.any([manualAbort.signal, flowSignal])
    const manualCode = interaction.prompt({
      kind: 'secret',
      message: 'Paste redirect URL',
      placeholder: redirectUri,
      signal: promptSignal,
    }).then((input) => authorizationResultFromManualInput(input, state, redirectUri))

    const authorization = await Promise.race([callback.result, manualCode])
    throwIfAborted(flowSignal)
    interaction.notify({ message: 'Exchanging code…' })

    const token = await requestToken(new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: authorization.clientId,
      code: authorization.code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: options.resource ?? OPENAI_CHATGPT_RESOURCE,
    }), flowSignal, options.tokenUrl ?? OPENAI_CHATGPT_TOKEN_URL, options.fetch ?? fetch)

    throwIfAborted(flowSignal)
    return credentialFromTokenResponse(
      token,
      authorization.clientId,
      options.expiryMarginMs ?? OPENAI_CHATGPT_EXPIRY_MARGIN_MS,
      nonce,
    )
  } catch (error) {
    if (flowSignal.aborted) throw abortError(flowSignal.reason)
    throw error
  } finally {
    manualAbort.abort()
    if (callback !== undefined) {
      callback.server.close()
      // close() only stops accepting new connections; an idle browser
      // preconnect would otherwise remain attached to port 1455 and break the
      // next login's callback with a state mismatch.
      callback.server.closeAllConnections()
    }
  }
}
