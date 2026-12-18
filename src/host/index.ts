/**
 * Host entry for `@moving-hawk/dsh-pi-ai-oauth`.
 *
 * Injects the real DSH services (`authorization`, `credentials`, `webServer`),
 * mounts the same-origin `/api/pi-ai-oauth/*` JSON routes, and tears both the
 * routes and in-flight attempts down through `ctx.effect`.
 *
 * @module dsh-pi-ai-oauth/src/host
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BridgeError, OAuthBridge } from './bridge.ts'
import type { AuthorizationServiceLike, CredentialsServiceLike } from './bridge.ts'
import type {
  CancelRequest, ErrorResponse, FlowsResponse, LogoutRequest, OkResponse, PromptRequest, RemoveAccountRequest,
  SwitchAccountRequest,
} from '../shared/types.ts'

/** Required DSH services; the property name is the real `ctx.webServer` service, not `webserver`. */
export const inject = ['authorization', 'credentials', 'webServer'] as const

const API_BASE = '/api/pi-ai-oauth'
const MAX_BODY_BYTES = 64 * 1024

/** Structural view of the authenticated Peer passed to a route handler. */
interface PeerLike {
  readonly principal: { readonly kind: string }
}
/** Handler a WebServer route owns. */
type RouteHandler = (req: IncomingMessage, res: ServerResponse, peer?: PeerLike) => void | Promise<void>
/** Structural view of `ctx.webServer`. */
export interface WebServerLike {
  register(route: {
    kind: 'exact'
    path: string
    auth: 'required'
    handler: RouteHandler
  }): () => void
}
/** The Cordis Host context this plugin uses. */
export interface HostContext {
  authorization: AuthorizationServiceLike
  credentials: CredentialsServiceLike
  webServer: WebServerLike
  effect(callback: () => void | (() => void), label?: string): () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function badRequest(message: string): BridgeError {
  return new BridgeError('BAD_REQUEST', message, 400)
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    size += buffer.byteLength
    if (size > MAX_BODY_BYTES) {
      throw new BridgeError('PAYLOAD_TOO_LARGE', 'Request body is too large.', 413)
    }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') throw badRequest('Request body must be a JSON object.')
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw badRequest('Request body must be valid JSON.')
  }
}

async function readObjectBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readJsonBody(req)
  if (!isRecord(body)) throw badRequest('Request body must be a JSON object.')
  return body
}

function readString(body: Record<string, unknown>, field: string, allowEmpty = false): string {
  const value = body[field]
  if (typeof value !== 'string') throw badRequest(`"${field}" must be a string.`)
  if (!allowEmpty && value.trim() === '') throw badRequest(`"${field}" must not be empty.`)
  return value
}

function readOptionalString(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw badRequest(`"${field}" must be a string.`)
  return value
}

function requireMethod(req: IncomingMessage, res: ServerResponse, expected: 'GET' | 'POST'): boolean {
  if (req.method === expected) return true
  res.setHeader('allow', expected)
  sendJson(res, 405, { error: `Method ${req.method ?? 'UNKNOWN'} is not allowed.`, code: 'METHOD_NOT_ALLOWED' } satisfies ErrorResponse)
  return false
}

function guard(handler: RouteHandler): RouteHandler {
  return async (req, res, peer) => {
    try {
      // Managing host credentials is an owner-only operation, matching the
      // other credential/settings-adjacent host routes.
      if (peer?.principal.kind !== 'owner') {
        sendJson(res, 403, { error: 'Owner access is required.', code: 'FORBIDDEN' } satisfies ErrorResponse)
        return
      }
      await handler(req, res, peer)
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) res.destroy()
        return
      }
      if (error instanceof BridgeError) {
        sendJson(res, error.status, { error: error.message, code: error.code } satisfies ErrorResponse)
        return
      }
      sendJson(res, 500, { error: 'Internal server error.', code: 'INTERNAL' } satisfies ErrorResponse)
    }
  }
}

/**
 * Mount the OAuth bridge routes and own their lifecycle.
 * @param ctx - Host plugin context with the three required services.
 */
export function apply(ctx: HostContext): void {
  const bridge = new OAuthBridge({ authorization: ctx.authorization, credentials: ctx.credentials })

  ctx.effect(() => {
    const disposers: Array<() => void> = []
    const register = (path: string, handler: RouteHandler): void => {
      disposers.push(ctx.webServer.register({
        kind: 'exact',
        path: `${API_BASE}${path}`,
        auth: 'required',
        handler: guard(handler),
      }))
    }
    try {
      register('/flows', async (req, res) => {
        if (!requireMethod(req, res, 'GET')) return
        const flows = await bridge.listFlows()
        sendJson(res, 200, { flows } satisfies FlowsResponse)
      })

      register('/begin', async (req, res) => {
        if (!requireMethod(req, res, 'POST')) return
        const body = await readObjectBody(req)
        const key = readString(body, 'key')
        const method = readOptionalString(body, 'method')
        const attempt = bridge.begin(key, method)
        // Immediate snapshot; the flow itself keeps running in the background.
        sendJson(res, 200, attempt)
      })

      register('/prompt', async (req, res) => {
        if (!requireMethod(req, res, 'POST')) return
        const body = await readObjectBody(req)
        const request: PromptRequest = {
          key: readString(body, 'key'),
          promptId: readString(body, 'promptId'),
          value: readString(body, 'value', true),
        }
        bridge.answerPrompt(request.key, request.promptId, request.value)
        sendJson(res, 200, { ok: true } satisfies OkResponse)
      })

      register('/cancel', async (req, res) => {
        if (!requireMethod(req, res, 'POST')) return
        const body = await readObjectBody(req)
        const request: CancelRequest = { key: readString(body, 'key') }
        bridge.cancel(request.key)
        sendJson(res, 200, { ok: true } satisfies OkResponse)
      })

      register('/logout', async (req, res) => {
        if (!requireMethod(req, res, 'POST')) return
        const body = await readObjectBody(req)
        const request: LogoutRequest = { key: readString(body, 'key') }
        await bridge.logout(request.key)
        sendJson(res, 200, { ok: true } satisfies OkResponse)
      })

      register('/accounts/switch', async (req, res) => {
        if (!requireMethod(req, res, 'POST')) return
        const body = await readObjectBody(req)
        const request: SwitchAccountRequest = {
          key: readString(body, 'key'),
          slotId: readString(body, 'slotId'),
        }
        await bridge.switchAccount(request.key, request.slotId)
        sendJson(res, 200, { ok: true } satisfies OkResponse)
      })

      register('/accounts/remove', async (req, res) => {
        if (!requireMethod(req, res, 'POST')) return
        const body = await readObjectBody(req)
        const request: RemoveAccountRequest = {
          key: readString(body, 'key'),
          slotId: readString(body, 'slotId'),
        }
        await bridge.removeAccount(request.key, request.slotId)
        sendJson(res, 200, { ok: true } satisfies OkResponse)
      })
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose()
      bridge.dispose()
      throw error
    }

    return () => {
      for (const dispose of disposers.reverse()) dispose()
      disposers.length = 0
      bridge.dispose()
    }
  }, 'dsh-pi-ai-oauth: routes')
}
