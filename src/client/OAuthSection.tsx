/**
 * Settings section for OAuth sign-in on the built-in `llm-pi-ai/*` flows.
 *
 * The section lists only providers that already have saved accounts, an active
 * authorization attempt, or an error to report; every OAuth provider is equal.
 * Authorization URLs are displayed as read-only text with a copy button; this
 * component never opens a browser window or navigates on the user's behalf.
 *
 * @module dsh-pi-ai-oauth/src/client/OAuthSection
 */
import * as React from 'react'
import type { AttemptSnapshot, FlowSummary, PromptOption } from '../shared/types.ts'
import { beginFlow, cancelFlow, fetchFlows, logoutFlow, removeAccount, submitPrompt, switchAccount } from './api.ts'
import { isAccountMutationBlocked, isLoginBlockedByOtherSession, shouldPollFlows } from './flow-state.ts'

const POLL_INTERVAL_MS = 800
const TRANSIENT_FEEDBACK_MS = 4000
const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

type TextPair = readonly [zh: string, en: string]
const TEXT = {
  sectionTitle: ['OAuth 登录', 'OAuth sign-in'],
  sectionDescription: [
    '管理 llm-pi-ai OAuth 账号。登录后在 Settings → Models 添加对应提供商（openai / openai-codex）即可使用。',
    'Manage llm-pi-ai OAuth accounts. After signing in, add the provider (openai or openai-codex) in Settings → Models to use it.',
  ],
  siwcGuide: [
    '不设 apiKeyEnv；OAuth 登录将覆盖现有 API Key',
    'No apiKeyEnv; OAuth sign-in overwrites the existing API key',
  ],
  loading: ['加载中…', 'Loading…'],
  loadFailed: ['加载失败', 'Failed to load'],
  retry: ['重试', 'Retry'],
  noFlows: ['没有可用的 llm-pi-ai 登录方式。', 'No llm-pi-ai sign-in methods available.'],
  emptyState: [
    '还没有 OAuth 账号。',
    'No OAuth accounts yet.',
  ],
  planType: ['订阅类型', 'Plan'],
  logout: ['退出', 'Sign out'],
  addAccount: ['添加账号', 'Add account'],
  addProvider: ['添加 OAuth 提供商', 'Add OAuth provider'],
  chooseProvider: ['选择提供商', 'Choose a provider'],
  savedAccounts: ['已保存账号', 'Saved accounts'],
  currentAccount: ['当前使用', 'Current'],
  switchAccount: ['切换', 'Switch'],
  removeAccount: ['删除', 'Remove'],
  confirmRemove: ['确认删除', 'Confirm remove'],
  mutationBlocked: [
    '授权或切换进行中，暂不可操作',
    'Unavailable while signing in or switching',
  ],
  cancel: ['取消', 'Cancel'],
  submit: ['提交', 'Submit'],
  running: ['登录中…', 'Signing in…'],
  authorizedFeedback: ['登录成功，凭据已保存。', 'Signed in; credentials saved.'],
  cancelledFeedback: ['已取消登录', 'Sign-in cancelled'],
  waiting: ['等待授权…', 'Waiting for authorization…'],
  authorizationLink: ['授权链接', 'Authorization link'],
  browserGuide: [
    '复制下方链接到浏览器完成授权；本页不会自动打开浏览器。',
    'Copy the link below into your browser to authorize; this page never opens one.',
  ],
  deviceCode: ['设备码', 'Device code'],
  otherSessionInFlight: ['其他会话正在登录', 'Another session is signing in.'],
  copy: ['复制', 'Copy'],
  copied: ['已复制', 'Copied'],
  copyFailed: ['复制失败，请手动复制。', 'Copy failed; copy it manually.'],
  pasteLabel: ['粘贴回调 URL 或授权码', 'Paste the callback URL or authorization code'],
  chooseMethod: ['选择登录方式', 'Choose a sign-in method'],
  submitFailed: ['操作失败', 'Action failed'],
} as const satisfies Record<string, TextPair>
type TextKey = keyof typeof TEXT

function isChinese(): boolean {
  if (typeof document === 'undefined') return false
  const language = document.documentElement.lang
    || (typeof navigator === 'undefined' ? '' : navigator.language)
    || ''
  return language.toLowerCase().startsWith('zh')
}

function tr(key: TextKey): string {
  const pair = TEXT[key]
  return isChinese() ? pair[0] : pair[1]
}

/** Sidebar label thunk for the `settings.section` registration. */
export function sectionLabel(): string {
  return tr('sectionTitle')
}

function failureMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  if (typeof error === 'string' && error.trim() !== '') return error
  return tr('submitFailed')
}

/** Providers with saved accounts, an active login, or a failure stay in the main list. */
function isFlowVisible(flow: FlowSummary): boolean {
  return flow.accounts.length > 0
    || flow.attempt.status === 'running'
    || flow.inFlight
    || flow.attempt.status === 'error'
}

/**
 * Provider rows share the official Settings → Models material: an outlined
 * card with a hairline stroke and the shared extra-large corner.
 */
const CSS = `
.dsh-oauth-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 8px 0;
  color: var(--dsw-alias-label-primary, #1f2328);
  font-size: 13px;
  line-height: 22px;
}
.dsh-oauth-header { display: flex; flex-direction: column; gap: 4px; }
.dsh-oauth-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }
.dsh-oauth-intro {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.dsh-oauth-empty {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.dsh-oauth-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 14px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, rgba(128, 128, 128, 0.35));
  border-radius: var(--dsw-radius-xl, 20px);
  background: var(--dsw-alias-settings-card-fill, transparent);
}
.dsh-oauth-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-height: 24px;
}
.dsh-oauth-name {
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dsh-oauth-key {
  font-family: ${MONO_FONT};
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
  overflow-wrap: anywhere;
}
.dsh-oauth-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.dsh-oauth-dot {
  box-sizing: border-box;
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--dsw-alias-label-tertiary, #6b7280);
}
.dsh-oauth-dot[data-state='on'] { background: var(--dsw-alias-state-success-primary, #22c55e); }
.dsh-oauth-dot-slot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 8px;
  height: 8px;
}
.dsh-oauth-tag {
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 1px 8px;
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(0, 0, 0, 0.16));
  border-radius: 999px;
  font-size: 11px;
  line-height: 17px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.dsh-oauth-accounts {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-oauth-account-list { display: flex; flex-direction: column; }
.dsh-oauth-account {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 6px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
}
.dsh-oauth-account:first-child { border-top: none; }
.dsh-oauth-account-info {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
}
.dsh-oauth-account-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dsh-oauth-account-name {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2328);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.dsh-oauth-mono { font-family: ${MONO_FONT}; }
.dsh-oauth-account-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  margin-left: auto;
}
.dsh-oauth-button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 36px;
  padding: 0 14px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  cursor: pointer;
}
.dsh-oauth-button[data-size='sm'] {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  font-size: 12px;
  line-height: 18px;
}
@media (hover: hover) {
  .dsh-oauth-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover-solid, rgba(128, 128, 128, 0.08));
  }
}
.dsh-oauth-danger {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-state-error-primary, #ec1313);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-oauth-danger:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover-danger, rgba(236, 19, 19, 0.05));
  }
}
.dsh-oauth-text-action {
  padding: 0 2px;
  border: none;
  border-radius: var(--dsw-radius-xs, 4px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #4b5563);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  text-decoration: none;
  cursor: pointer;
  transition: color 0.12s ease;
}
@media (hover: hover) {
  .dsh-oauth-text-action:hover:not(:disabled) { color: var(--dsw-alias-label-primary, #1f2328); }
}
.dsh-oauth-add {
  box-sizing: border-box;
  display: inline-flex;
  flex: 1 1 0;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  height: 44px;
  padding: 0 14px;
  border: 1px dashed var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  border-radius: var(--dsw-radius-xl, 20px);
  background: transparent;
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-oauth-add:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
  }
}
.dsh-oauth-login {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.dsh-oauth-login[data-divided='true'] {
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
}
.dsh-oauth-feedback {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.dsh-oauth-feedback[data-tone='success'] {
  color: var(--dsw-alias-state-success-primary, #22c55e);
}
.dsh-oauth-error {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary, #ec1313);
}
.dsh-oauth-error-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dsh-oauth-waiting {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.dsh-oauth-status-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  line-height: 18px;
}
.dsh-oauth-status-label {
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dsh-oauth-notice { color: var(--dsw-alias-label-secondary, #4b5563); }
.dsh-oauth-guide {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, #4b5563);
}
.dsh-oauth-field { display: flex; flex-direction: column; gap: 6px; }
.dsh-oauth-label {
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dsh-oauth-input-row { display: flex; align-items: stretch; gap: 8px; }
.dsh-oauth-input {
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(0, 0, 0, 0.16));
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
}
.dsh-oauth-input::placeholder { color: var(--dsw-alias-label-tertiary, #6b7280); }
.dsh-oauth-input:focus {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary, #2f6fed);
}
.dsh-oauth-input-row .dsh-oauth-button { height: 32px; }
.dsh-oauth-options { display: flex; flex-direction: column; gap: 8px; }
.dsh-oauth-option {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-oauth-option:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
  }
}
.dsh-oauth-option-label { font-weight: 500; }
.dsh-oauth-option-description {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, #6b7280);
}
.dsh-oauth-add-block { display: flex; width: 100%; }
.dsh-oauth-picker {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-xl, 20px);
  background: var(--dsw-alias-bg-module-platform, rgba(128, 128, 128, 0.08));
}
.dsh-oauth-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dsh-oauth-picker-title {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dsh-oauth-picker-list { display: flex; flex-direction: column; gap: 8px; }
.dsh-oauth-picker-item {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  width: 100%;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-oauth-picker-item:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
  }
}
.dsh-oauth-picker-name {
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dsh-oauth-section button:disabled { opacity: 0.4; cursor: default; }
.dsh-oauth-section button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2f6fed));
}
`

interface PlanTagProps {
  readonly planType: string
}

/** Read-only capsule tag matching the official Tag outline tone. */
function PlanTag({ planType }: PlanTagProps): React.ReactElement {
  const upper = planType.toUpperCase()
  return (
    <span className="dsh-oauth-tag" title={`${tr('planType')}: ${upper}`}>{upper}</span>
  )
}

interface AccountLineProps {
  readonly label: string
  readonly mono?: boolean
  readonly planType?: string | undefined
  readonly active?: boolean
}

/** Single-row account identity: optional current dot, email/id, and plan tag. */
function AccountLine({
  label, mono = false, planType, active = false,
}: AccountLineProps): React.ReactElement {
  return (
    <div className="dsh-oauth-account-info">
      <div className="dsh-oauth-account-main">
        <span className="dsh-oauth-dot-slot">
          {active && (
            <span
              className="dsh-oauth-dot"
              data-state="on"
              role="img"
              aria-label={tr('currentAccount')}
              title={tr('currentAccount')}
            />
          )}
        </span>
        <span className={mono ? 'dsh-oauth-account-name dsh-oauth-mono' : 'dsh-oauth-account-name'}>
          {label}
        </span>
        {planType !== undefined && <PlanTag planType={planType} />}
      </div>
    </div>
  )
}

interface CopyableProps {
  readonly value: string
  readonly label: string
  readonly mono?: boolean
}

/**
 * Read-only value with a clipboard copy button and an inline failure hint.
 * Deliberately not a link: the user decides when to open the URL.
 */
function Copyable({ value, label, mono = false }: CopyableProps): React.ReactElement {
  const [copied, setCopied] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const timer = React.useRef<number | undefined>(undefined)

  React.useEffect(() => {
    setCopied(false)
    setFailed(false)
    return () => {
      if (timer.current !== undefined) {
        window.clearTimeout(timer.current)
        timer.current = undefined
      }
    }
  }, [value])

  const copy = async (): Promise<void> => {
    try {
      if (typeof navigator === 'undefined'
        || navigator.clipboard === undefined
        || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('clipboard unavailable')
      }
      await navigator.clipboard.writeText(value)
      setFailed(false)
      setCopied(true)
      if (timer.current !== undefined) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        setCopied(false)
        timer.current = undefined
      }, 2000)
    } catch {
      setCopied(false)
      setFailed(true)
    }
  }

  return (
    <div className="dsh-oauth-field">
      <span className="dsh-oauth-label">{label}</span>
      <div className="dsh-oauth-input-row">
        <input
          readOnly
          value={value}
          aria-label={label}
          className={mono ? 'dsh-oauth-input dsh-oauth-mono' : 'dsh-oauth-input'}
          onFocus={(event) => { event.currentTarget.select() }}
        />
        <button
          type="button"
          className="dsh-oauth-button"
          onClick={() => { void copy() }}
        >
          {copied ? tr('copied') : tr('copy')}
        </button>
      </div>
      {failed && <span role="alert" className="dsh-oauth-error">{tr('copyFailed')}</span>}
    </div>
  )
}

interface FlowCardProps {
  readonly flow: FlowSummary
  readonly onChanged: () => Promise<void>
}

function FlowCard({ flow, onChanged }: FlowCardProps): React.ReactElement {
  const [input, setInput] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [localError, setLocalError] = React.useState<string | null>(null)
  const [confirmingRemove, setConfirmingRemove] = React.useState<string | null>(null)
  const [dismissedTransientKey, setDismissedTransientKey] = React.useState<string | null>(null)
  const inputId = React.useId()
  const attempt: AttemptSnapshot = flow.attempt
  const pending = attempt.pendingPrompt
  const promptId = pending?.id
  const running = attempt.status === 'running'
  const configured = flow.credentialStatus.configured
  const disabled = busy
  const otherSession = isLoginBlockedByOtherSession(flow)
  const mutationBlocked = isAccountMutationBlocked(flow)
  const loginDisabled = disabled || otherSession || flow.switching
  const logoutDisabled = disabled || flow.switching
  const accountControlsDisabled = busy || mutationBlocked
  const email = flow.credentialStatus.email
  const planType = flow.credentialStatus.planType
  const accountId = flow.credentialStatus.accountId
  const showCredentialLine = configured
    && flow.accounts.length === 0
    && (email !== undefined || accountId !== undefined)
  const hasAccountSection = flow.accounts.length > 0 || showCredentialLine
  const transientKey = attempt.status === 'authorized' || attempt.status === 'cancelled'
    ? `${attempt.status}:${attempt.updatedAt}`
    : null
  const transientExpired = transientKey !== null
    && Date.now() - attempt.updatedAt >= TRANSIENT_FEEDBACK_MS
  const transientVisible = transientKey !== null
    && dismissedTransientKey !== transientKey
    && !transientExpired
  const hasLoginArea = running
    || transientVisible
    || (attempt.status === 'error' && attempt.error !== undefined)
    || localError !== null
    || otherSession

  React.useEffect(() => {
    setInput('')
    setLocalError(null)
  }, [promptId])

  React.useEffect(() => {
    if (confirmingRemove !== null && !flow.accounts.some(account => account.slotId === confirmingRemove)) {
      setConfirmingRemove(null)
    }
  }, [confirmingRemove, flow.accounts])

  React.useEffect(() => {
    if (transientKey === null) return
    const remaining = TRANSIENT_FEEDBACK_MS - (Date.now() - attempt.updatedAt)
    if (remaining <= 0) return
    const timer = window.setTimeout(() => {
      setDismissedTransientKey(transientKey)
    }, remaining)
    return () => { window.clearTimeout(timer) }
  }, [transientKey, attempt.updatedAt])

  const run = async (action: () => Promise<void>): Promise<void> => {
    setConfirmingRemove(null)
    setBusy(true)
    setLocalError(null)
    try {
      await action()
    } catch (error) {
      setLocalError(failureMessage(error))
    } finally {
      setBusy(false)
      await onChanged()
    }
  }

  return (
    <div className="dsh-oauth-card" data-flow-key={flow.key} data-attempt-status={attempt.status}>
      <div className="dsh-oauth-card-header">
        <span className="dsh-oauth-name">{flow.label}</span>
        <div className="dsh-oauth-header-actions">
          {running ? (
            <button
              type="button"
              className="dsh-oauth-button"
              data-size="sm"
              disabled={disabled}
              onClick={() => {
                void run(async () => { await cancelFlow(flow.key) })
              }}
            >
              {tr('cancel')}
            </button>
          ) : (
            <>
              <button
                type="button"
                className="dsh-oauth-text-action"
                disabled={loginDisabled}
                onClick={() => {
                  void run(async () => { await beginFlow(flow.key) })
                }}
              >
                + {tr('addAccount')}
              </button>
              {configured && flow.accounts.length === 0 && (
                <button
                  type="button"
                  className="dsh-oauth-text-action"
                  disabled={logoutDisabled}
                  onClick={() => {
                    void run(async () => { await logoutFlow(flow.key) })
                  }}
                >
                  {tr('logout')}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {flow.key === 'llm-pi-ai/openai' && (
        <p className="dsh-oauth-guide">{tr('siwcGuide')}</p>
      )}

      {showCredentialLine && (
        <AccountLine
          label={email ?? accountId ?? ''}
          mono={email === undefined}
          planType={planType}
          active
        />
      )}

      {flow.accounts.length > 0 && (
        <div className="dsh-oauth-accounts" role="group" aria-label={tr('savedAccounts')}>
          <div className="dsh-oauth-account-list">
            {flow.accounts.map((account) => {
              const label = account.email ?? account.accountId ?? account.slotId
              const confirming = confirmingRemove === account.slotId
              return (
                <div
                  key={account.slotId}
                  className="dsh-oauth-account"
                  data-slot-id={account.slotId}
                  data-active={account.active ? 'true' : 'false'}
                >
                  <AccountLine
                    label={label}
                    mono={account.email === undefined}
                    planType={account.planType}
                    active={account.active}
                  />
                  <div className="dsh-oauth-account-actions">
                    {!account.active && (
                      <button
                        type="button"
                        className="dsh-oauth-button"
                        data-size="sm"
                        disabled={accountControlsDisabled}
                        onClick={() => {
                          void run(async () => { await switchAccount(flow.key, account.slotId) })
                        }}
                      >
                        {tr('switchAccount')}
                      </button>
                    )}
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          className="dsh-oauth-danger"
                          disabled={accountControlsDisabled}
                          onClick={() => {
                            void run(async () => { await removeAccount(flow.key, account.slotId) })
                          }}
                        >
                          {tr('confirmRemove')}
                        </button>
                        <button
                          type="button"
                          className="dsh-oauth-text-action"
                          disabled={busy}
                          onClick={() => { setConfirmingRemove(null) }}
                        >
                          {tr('cancel')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="dsh-oauth-danger"
                        disabled={accountControlsDisabled}
                        onClick={() => { setConfirmingRemove(account.slotId) }}
                      >
                        {tr('removeAccount')}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          {mutationBlocked && (
            <div role="status" className="dsh-oauth-feedback">{tr('mutationBlocked')}</div>
          )}
        </div>
      )}

      {hasLoginArea && (
        <div className="dsh-oauth-login" data-divided={hasAccountSection ? 'true' : undefined}>
          {running && (
            <div className="dsh-oauth-status-row" role="status">
              <span className="dsh-oauth-status-label">{tr('running')}</span>
              {attempt.notice?.message !== undefined && attempt.notice.message !== '' && (
                <span className="dsh-oauth-notice">{attempt.notice.message}</span>
              )}
            </div>
          )}

          {transientVisible && attempt.status === 'authorized' && (
            <div role="status" className="dsh-oauth-feedback" data-tone="success">
              {tr('authorizedFeedback')}
            </div>
          )}
          {transientVisible && attempt.status === 'cancelled' && (
            <div role="status" className="dsh-oauth-feedback">{tr('cancelledFeedback')}</div>
          )}

          {attempt.status === 'error' && attempt.error !== undefined && (
            <div role="alert" className="dsh-oauth-error">{attempt.error}</div>
          )}
          {localError !== null && <div role="alert" className="dsh-oauth-error">{localError}</div>}

          {running && pending?.kind === 'select' && (
            <div
              className="dsh-oauth-field"
              role="group"
              aria-label={pending.message || tr('chooseMethod')}
            >
              <span className="dsh-oauth-label">{pending.message || tr('chooseMethod')}</span>
              <div className="dsh-oauth-options">
                {pending.options?.map((option: PromptOption) => (
                  <button
                    key={option.id}
                    type="button"
                    disabled={disabled}
                    className="dsh-oauth-option"
                    onClick={() => {
                      void run(async () => {
                        await submitPrompt(flow.key, pending.id, option.id)
                      })
                    }}
                  >
                    <span className="dsh-oauth-option-label">{option.label}</span>
                    {option.description !== undefined && (
                      <span className="dsh-oauth-option-description">{option.description}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          {running && attempt.notice?.url !== undefined && attempt.notice.code === undefined && (
            <p className="dsh-oauth-guide">{tr('browserGuide')}</p>
          )}
          {running && attempt.notice?.url !== undefined && (
            <Copyable value={attempt.notice.url} label={tr('authorizationLink')} />
          )}
          {running && attempt.notice?.code !== undefined && (
            <Copyable value={attempt.notice.code} label={tr('deviceCode')} mono />
          )}

          {running && pending !== undefined && pending.kind !== 'select' && (
            <form
              className="dsh-oauth-field"
              onSubmit={(event) => {
                event.preventDefault()
                if (busy || input.trim() === '') return
                const value = input
                void run(async () => {
                  await submitPrompt(flow.key, pending.id, value)
                })
              }}
            >
              <label className="dsh-oauth-label" htmlFor={inputId}>
                {pending.message || tr('pasteLabel')}
              </label>
              <div className="dsh-oauth-input-row">
                <input
                  id={inputId}
                  type={pending.kind === 'secret' ? 'password' : 'text'}
                  value={input}
                  placeholder={pending.placeholder ?? ''}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => { setInput(event.target.value) }}
                  className="dsh-oauth-input"
                />
                <button
                  type="submit"
                  disabled={busy || input.trim() === ''}
                  className="dsh-oauth-button"
                >
                  {tr('submit')}
                </button>
              </div>
            </form>
          )}

          {running && pending === undefined && (
            <span className="dsh-oauth-waiting" role="status">{tr('waiting')}</span>
          )}

          {otherSession && (
            <div role="status" className="dsh-oauth-feedback">{tr('otherSessionInFlight')}</div>
          )}
        </div>
      )}
    </div>
  )
}

/** The `settings.section` page component. */
export function OAuthSection(): React.ReactElement {
  const [flows, setFlows] = React.useState<FlowSummary[]>([])
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = React.useState(false)
  const [addingKey, setAddingKey] = React.useState<string | null>(null)
  const [addError, setAddError] = React.useState<string | null>(null)
  const [revealKey, setRevealKey] = React.useState<string | null>(null)
  const alive = React.useRef(true)
  const sectionRef = React.useRef<HTMLElement | null>(null)

  React.useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const refresh = React.useCallback(async (): Promise<void> => {
    try {
      const next = await fetchFlows()
      if (!alive.current) return
      setFlows(next)
      setError(null)
    } catch (reason) {
      if (!alive.current) return
      setError(failureMessage(reason))
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void refresh()
  }, [refresh])

  const polling = shouldPollFlows(flows)
  React.useEffect(() => {
    if (!polling) return
    const timer = window.setInterval(() => { void refresh() }, POLL_INTERVAL_MS)
    return () => { window.clearInterval(timer) }
  }, [polling, refresh])

  const visibleFlows = flows.filter(isFlowVisible)

  React.useEffect(() => {
    if (revealKey === null) return
    if (!visibleFlows.some(flow => flow.key === revealKey)) return
    setRevealKey(null)
    const card = sectionRef.current?.querySelector<HTMLElement>(`[data-flow-key="${revealKey}"]`)
    card?.scrollIntoView?.({ block: 'nearest' })
  }, [revealKey, visibleFlows])

  const addProvider = async (key: string): Promise<void> => {
    setAddingKey(key)
    setAddError(null)
    try {
      await beginFlow(key)
      setPickerOpen(false)
      setRevealKey(key)
    } catch (reason) {
      setAddError(failureMessage(reason))
    } finally {
      setAddingKey(null)
      await refresh()
    }
  }

  return (
    <section ref={sectionRef} className="dsh-oauth-section" aria-label={tr('sectionTitle')}>
      <style>{CSS}</style>
      <header className="dsh-oauth-header">
        <h2 className="dsh-oauth-title">{tr('sectionTitle')}</h2>
        <p className="dsh-oauth-intro">{tr('sectionDescription')}</p>
      </header>

      {error !== null && (
        <div role="alert" className="dsh-oauth-error-row">
          <span className="dsh-oauth-error">{tr('loadFailed')}: {error}</span>
          <button
            type="button"
            className="dsh-oauth-button"
            data-size="sm"
            onClick={() => { void refresh() }}
          >
            {tr('retry')}
          </button>
        </div>
      )}

      {loading && flows.length === 0 && error === null && (
        <span role="status" className="dsh-oauth-waiting">{tr('loading')}</span>
      )}

      {visibleFlows.map(flow => <FlowCard key={flow.key} flow={flow} onChanged={refresh} />)}

      {!loading && error === null && flows.length > 0 && visibleFlows.length === 0 && (
        <p className="dsh-oauth-empty">{tr('emptyState')}</p>
      )}

      {!loading && error === null && flows.length === 0 && (
        <span className="dsh-oauth-waiting">{tr('noFlows')}</span>
      )}

      {flows.length > 0 && (
        <div className="dsh-oauth-add-block">
          {pickerOpen ? (
            <div className="dsh-oauth-picker" role="group" aria-label={tr('chooseProvider')}>
              <div className="dsh-oauth-picker-head">
                <span className="dsh-oauth-picker-title">{tr('chooseProvider')}</span>
                <button
                  type="button"
                  className="dsh-oauth-text-action"
                  disabled={addingKey !== null}
                  onClick={() => {
                    setPickerOpen(false)
                    setAddError(null)
                  }}
                >
                  {tr('cancel')}
                </button>
              </div>
              <div className="dsh-oauth-picker-list">
                {flows.map((flow) => {
                  const itemDisabled = addingKey !== null
                    || flow.inFlight
                    || flow.attempt.status === 'running'
                    || flow.switching
                  return (
                    <button
                      key={flow.key}
                      type="button"
                      className="dsh-oauth-picker-item"
                      disabled={itemDisabled}
                      onClick={() => { void addProvider(flow.key) }}
                    >
                      <span className="dsh-oauth-picker-name">{flow.label}</span>
                      <span className="dsh-oauth-key">{flow.key}</span>
                      {flow.key === 'llm-pi-ai/openai' && (
                        <span className="dsh-oauth-option-description">{tr('siwcGuide')}</span>
                      )}
                    </button>
                  )
                })}
              </div>
              {addError !== null && (
                <div role="alert" className="dsh-oauth-error">{addError}</div>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="dsh-oauth-add"
              onClick={() => {
                setAddError(null)
                setPickerOpen(true)
              }}
            >
              + {tr('addProvider')}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
