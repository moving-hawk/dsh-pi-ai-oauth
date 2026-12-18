/**
 * Settings section for OAuth sign-in on the built-in `llm-pi-ai/*` flows.
 *
 * The section lists flows, shows sanitized credential state, drives the
 * prompt/notice protocol, and polls `/flows` while an attempt is running.
 * Authorization URLs are displayed as read-only text with a copy button; this
 * component never opens a browser window or navigates on the user's behalf.
 *
 * @module dsh-pi-ai-oauth/src/client/OAuthSection
 */
import * as React from 'react'
import type { AttemptSnapshot, FlowSummary, PromptOption } from '../shared/types.ts'
import { beginFlow, cancelFlow, fetchFlows, logoutFlow, removeAccount, submitPrompt, switchAccount } from './api.ts'
import { isAccountMutationBlocked, isLoginBlockedByOtherSession, shouldPollFlows } from './flow-state.ts'

const PRIMARY_KEY = 'llm-pi-ai/openai-codex'
const POLL_INTERVAL_MS = 800

type TextPair = readonly [zh: string, en: string]
const TEXT = {
  sectionTitle: ['OAuth 登录', 'OAuth sign-in'],
  sectionDescription: [
    '管理内置 llm-pi-ai 提供商的 OAuth 登录与凭据状态。',
    'Manage OAuth sign-in and credential status for built-in llm-pi-ai providers.',
  ],
  modelsHint: [
    '登录完成后，前往 Settings → Models 添加内置 openai-codex 提供商，即可在对话中选用模型。',
    'After signing in, go to Settings → Models and add the built-in openai-codex provider to use its models in chats.',
  ],
  loading: ['正在加载登录状态…', 'Loading sign-in status…'],
  loadFailed: ['加载失败', 'Failed to load'],
  retry: ['重试', 'Retry'],
  noFlows: ['未发现可用的 llm-pi-ai 登录流。', 'No llm-pi-ai sign-in flows are available.'],
  otherProviders: ['其他提供商', 'Other providers'],
  signedIn: ['已登录', 'Signed in'],
  signedOut: ['未登录', 'Not signed in'],
  email: ['邮箱', 'Email'],
  planType: ['订阅类型', 'Plan'],
  accountId: ['账号 ID', 'Account ID'],
  expiresAt: ['过期时间', 'Expires at'],
  login: ['登录', 'Sign in'],
  logout: ['退出当前', 'Sign out current'],
  addAccount: ['添加账号', 'Add account'],
  savedAccounts: ['已保存账号', 'Saved accounts'],
  currentAccount: ['当前使用', 'Current'],
  switchAccount: ['切换', 'Switch'],
  removeAccount: ['删除', 'Remove'],
  confirmRemove: ['确认删除', 'Confirm remove'],
  mutationBlocked: [
    '授权或切换进行中，暂时禁止操作',
    'Authorization or switching is in progress — account actions are temporarily disabled.',
  ],
  cancel: ['取消', 'Cancel'],
  submit: ['提交', 'Submit'],
  running: ['登录中…', 'Signing in…'],
  failed: ['登录失败', 'Sign-in failed'],
  authorizedFeedback: [
    '登录成功，凭据已保存。前往 Settings → Models 添加内置 openai-codex 提供商，即可在对话中选用模型。',
    'Signed in — credentials saved. Go to Settings → Models and add the built-in openai-codex provider to use its models in chats.',
  ],
  cancelledFeedback: ['已取消本次登录', 'Sign-in cancelled.'],
  waiting: ['等待授权完成…', 'Waiting for authorization…'],
  authorizationLink: ['授权链接', 'Authorization link'],
  browserGuide: [
    '本页面不会自动打开浏览器，请复制下方链接到浏览器完成授权；若未自动回调，请将跳转后的回调 URL 粘贴到下方输入框。',
    'This page will not open a browser automatically. Copy the link below into your browser to complete authorization; if the callback does not complete automatically, paste the redirected callback URL into the input below.',
  ],
  deviceCode: ['设备码', 'Device code'],
  expiredRefresh: [
    '（已过期，使用时将自动刷新）',
    '(expired — it will refresh automatically when used)',
  ],
  otherSessionInFlight: ['其他会话正在进行授权', 'Another session is authorizing.'],
  copy: ['复制', 'Copy'],
  copied: ['已复制', 'Copied'],
  copyFailed: ['复制失败，请手动选择文本并复制。', 'Copy failed — select the text and copy it manually.'],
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

function formatExpires(ms: number): string {
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return String(ms)
  try {
    return new Intl.DateTimeFormat(isChinese() ? 'zh-CN' : 'en', {
      dateStyle: 'medium', timeStyle: 'short',
    }).format(date)
  } catch {
    return date.toLocaleString()
  }
}

const styles = {
  section: {
    display: 'flex', flexDirection: 'column', gap: 16, padding: '8px 0',
    color: 'var(--dsw-alias-label-primary, #1f2328)', fontSize: 13, lineHeight: '22px',
  },
  header: { display: 'flex', flexDirection: 'column', gap: 4 },
  title: { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: '26px' },
  description: { margin: 0, color: 'var(--dsw-alias-label-tertiary, #6b7280)' },
  card: {
    display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 16px',
    border: '0.5px solid var(--dsw-alias-settings-card-stroke, rgba(128,128,128,0.35))',
    borderRadius: 'var(--dsw-radius-xl, 14px)',
    background: 'var(--dsw-alias-settings-card-fill, transparent)',
  },
  cardHeader: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
  nameBlock: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
  name: { fontSize: 14, fontWeight: 600 },
  key: {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11,
    color: 'var(--dsw-alias-label-tertiary, #6b7280)', wordBreak: 'break-all',
  },
  meta: {
    display: 'flex', flexDirection: 'column', gap: 2, flexWrap: 'wrap',
    color: 'var(--dsw-alias-label-secondary, #4b5563)', fontSize: 12,
  },
  statusRow: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
  statusLabel: { fontWeight: 500 },
  notice: { color: 'var(--dsw-alias-label-secondary, #4b5563)' },
  badgeRow: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' },
  planBadge: {
    flex: 'none', padding: '1px 8px', borderRadius: 999, fontSize: 12, fontWeight: 600,
    letterSpacing: '0.02em', whiteSpace: 'nowrap',
    border: '0.5px solid currentColor',
    color: 'var(--dsw-alias-state-business-primary, #2f6fed)',
  },
  waiting: { color: 'var(--dsw-alias-label-tertiary, #6b7280)' },
  feedback: {
    padding: '6px 10px', borderRadius: 'var(--dsw-radius-md, 8px)', fontSize: 12,
    border: '0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25))',
    background: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08))',
  },
  guide: { margin: 0, color: 'var(--dsw-alias-label-secondary, #4b5563)', fontSize: 12, lineHeight: '18px' },
  expired: { color: 'var(--dsw-alias-state-warning, #b26a00)' },
  field: { display: 'flex', flexDirection: 'column', gap: 6 },
  label: { fontWeight: 500 },
  inputRow: { display: 'flex', gap: 8, alignItems: 'stretch' },
  input: {
    boxSizing: 'border-box', flex: 1, minWidth: 0, height: 34, padding: '0 10px',
    border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.45))',
    borderRadius: 'var(--dsw-radius-md, 8px)', background: 'transparent',
    color: 'inherit', font: 'inherit', fontSize: 13,
  },
  mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
  inlineMono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', wordBreak: 'break-all' },
  button: {
    boxSizing: 'border-box', height: 34, padding: '0 12px', flex: 'none',
    border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.45))',
    borderRadius: 'var(--dsw-radius-md, 8px)', background: 'transparent',
    color: 'inherit', font: 'inherit', fontSize: 13, cursor: 'pointer',
  },
  primaryButton: {
    boxSizing: 'border-box', height: 34, padding: '0 14px', flex: 'none', fontWeight: 500,
    border: '0.5px solid transparent', borderRadius: 'var(--dsw-radius-md, 8px)',
    background: 'var(--dsw-alias-button-primary-fill, #2f6fed)',
    color: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
    font: 'inherit', fontSize: 13, cursor: 'pointer',
  },
  cardActions: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
  options: { display: 'flex', flexDirection: 'column', gap: 8 },
  accountSection: { display: 'flex', flexDirection: 'column', gap: 8 },
  accountHeading: { fontWeight: 500 },
  accountList: { display: 'flex', flexDirection: 'column', gap: 8 },
  accountRow: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap',
    padding: '8px 10px',
    border: '0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25))',
    borderRadius: 'var(--dsw-radius-md, 8px)',
  },
  accountInfo: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: '1 1 180px' },
  accountTitle: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  accountActions: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' },
  optionButton: {
    boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2,
    padding: '8px 12px', textAlign: 'left',
    border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.45))',
    borderRadius: 'var(--dsw-radius-md, 8px)', background: 'transparent',
    color: 'inherit', font: 'inherit', fontSize: 13, cursor: 'pointer',
  },
  optionLabel: { fontWeight: 500 },
  optionDescription: { color: 'var(--dsw-alias-label-tertiary, #6b7280)', fontSize: 12 },
  error: { color: 'var(--dsw-alias-state-danger, #c62828)', fontSize: 12 },
  badge: {
    flex: 'none', padding: '1px 8px', borderRadius: 999, fontSize: 12,
    border: '0.5px solid currentColor', whiteSpace: 'nowrap',
  },
  details: {
    border: '0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25))',
    borderRadius: 'var(--dsw-radius-xl, 14px)', padding: '10px 14px',
  },
  summary: { cursor: 'pointer', fontWeight: 500 },
  otherList: { display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 },
} satisfies Record<string, React.CSSProperties>

function badgeStyle(configured: boolean): React.CSSProperties {
  return configured
    ? { ...styles.badge, color: 'var(--dsw-alias-state-business-primary, #2f6fed)' }
    : { ...styles.badge, color: 'var(--dsw-alias-label-tertiary, #6b7280)' }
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
    <div style={styles.field}>
      <span style={styles.label}>{label}</span>
      <div style={styles.inputRow}>
        <input
          readOnly
          value={value}
          aria-label={label}
          style={mono ? { ...styles.input, ...styles.mono } : styles.input}
          onFocus={(event) => { event.currentTarget.select() }}
        />
        <button
          type="button"
          style={styles.button}
          onClick={() => { void copy() }}
        >
          {copied ? tr('copied') : tr('copy')}
        </button>
      </div>
      {failed && <span role="alert" style={styles.error}>{tr('copyFailed')}</span>}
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
  const expiresAt = flow.credentialStatus.expiresAt
  const expired = expiresAt !== undefined && expiresAt < Date.now()

  React.useEffect(() => {
    setInput('')
    setLocalError(null)
  }, [promptId])

  React.useEffect(() => {
    if (confirmingRemove !== null && !flow.accounts.some(account => account.slotId === confirmingRemove)) {
      setConfirmingRemove(null)
    }
  }, [confirmingRemove, flow.accounts])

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

  const primaryButtonStyle = (disabledButton: boolean): React.CSSProperties => ({
    ...styles.primaryButton, opacity: disabledButton ? 0.55 : 1,
  })

  return (
    <div style={styles.card} data-flow-key={flow.key} data-attempt-status={attempt.status}>
      <div style={styles.cardHeader}>
        <div style={styles.nameBlock}>
          <span style={styles.name}>{flow.label}</span>
          <span style={styles.key}>{flow.key}</span>
        </div>
        <div style={styles.badgeRow}>
          {configured && planType !== undefined && (
            <span style={styles.planBadge} title={`${tr('planType')}: ${planType.toUpperCase()}`}>
              {planType.toUpperCase()}
            </span>
          )}
          <span style={badgeStyle(configured)} role="status">
            {configured ? tr('signedIn') : tr('signedOut')}
          </span>
        </div>
      </div>

      {configured && (email !== undefined || flow.credentialStatus.accountId !== undefined
        || flow.credentialStatus.expiresAt !== undefined) && (
        <div style={styles.meta}>
          {email !== undefined && (
            <span>
              {tr('email')}: <code style={styles.inlineMono}>{email}</code>
            </span>
          )}
          {flow.credentialStatus.accountId !== undefined && (
            <span>
              {tr('accountId')}: <code style={styles.inlineMono}>{flow.credentialStatus.accountId}</code>
            </span>
          )}
          {expiresAt !== undefined && (
            <span>
              {tr('expiresAt')}: {formatExpires(expiresAt)}
              {expired && <> <span style={styles.expired}>{tr('expiredRefresh')}</span></>}
            </span>
          )}
        </div>
      )}

      {running && (
        <div style={styles.statusRow} role="status">
          <span style={styles.statusLabel}>{tr('running')}</span>
          {attempt.notice?.message !== undefined && attempt.notice.message !== '' && (
            <span style={styles.notice}>{attempt.notice.message}</span>
          )}
        </div>
      )}

      {attempt.status === 'authorized' && (
        <div
          role="status"
          style={{ ...styles.feedback, color: 'var(--dsw-alias-state-business-primary, #2f6fed)' }}
        >
          {tr('authorizedFeedback')}
        </div>
      )}
      {attempt.status === 'cancelled' && (
        <div role="status" style={styles.feedback}>{tr('cancelledFeedback')}</div>
      )}

      {attempt.status === 'error' && attempt.error !== undefined && (
        <div role="alert" style={styles.error}>{attempt.error}</div>
      )}
      {localError !== null && <div role="alert" style={styles.error}>{localError}</div>}

      {running && pending?.kind === 'select' && (
        <div style={styles.field} role="group" aria-label={pending.message || tr('chooseMethod')}>
          <span style={styles.label}>{pending.message || tr('chooseMethod')}</span>
          <div style={styles.options}>
            {pending.options?.map((option: PromptOption) => (
              <button
                key={option.id}
                type="button"
                disabled={disabled}
                style={{ ...styles.optionButton, opacity: disabled ? 0.55 : 1 }}
                onClick={() => {
                  void run(async () => {
                    await submitPrompt(flow.key, pending.id, option.id)
                  })
                }}
              >
                <span style={styles.optionLabel}>{option.label}</span>
                {option.description !== undefined && (
                  <span style={styles.optionDescription}>{option.description}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {running && attempt.notice?.url !== undefined && attempt.notice.code === undefined && (
        <p style={styles.guide}>{tr('browserGuide')}</p>
      )}
      {running && attempt.notice?.url !== undefined && (
        <Copyable value={attempt.notice.url} label={tr('authorizationLink')} />
      )}
      {running && attempt.notice?.code !== undefined && (
        <Copyable value={attempt.notice.code} label={tr('deviceCode')} mono />
      )}

      {running && pending !== undefined && pending.kind !== 'select' && (
        <form
          style={styles.field}
          onSubmit={(event) => {
            event.preventDefault()
            if (busy || input.trim() === '') return
            const value = input
            void run(async () => {
              await submitPrompt(flow.key, pending.id, value)
            })
          }}
        >
          <label style={styles.label} htmlFor={inputId}>
            {pending.message || tr('pasteLabel')}
          </label>
          <div style={styles.inputRow}>
            <input
              id={inputId}
              type={pending.kind === 'secret' ? 'password' : 'text'}
              value={input}
              placeholder={pending.placeholder ?? ''}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => { setInput(event.target.value) }}
              style={styles.input}
            />
            <button
              type="submit"
              disabled={busy || input.trim() === ''}
              style={primaryButtonStyle(busy || input.trim() === '')}
            >
              {tr('submit')}
            </button>
          </div>
        </form>
      )}

      {running && pending === undefined && (
        <span style={styles.waiting} role="status">{tr('waiting')}</span>
      )}

      {otherSession && (
        <div role="status" style={styles.feedback}>{tr('otherSessionInFlight')}</div>
      )}

      {flow.accounts.length > 0 && (
        <div style={styles.accountSection} role="group" aria-label={tr('savedAccounts')}>
          <span style={styles.accountHeading}>{tr('savedAccounts')} ({flow.accounts.length})</span>
          <div style={styles.accountList}>
            {flow.accounts.map((account) => {
              const label = account.email ?? account.accountId ?? account.slotId
              const accountExpired = account.expiresAt !== undefined && account.expiresAt < Date.now()
              const switchDisabled = accountControlsDisabled || account.active
              const confirming = confirmingRemove === account.slotId
              return (
                <div
                  key={account.slotId}
                  style={styles.accountRow}
                  data-slot-id={account.slotId}
                  data-active={account.active ? 'true' : 'false'}
                >
                  <div style={styles.accountInfo}>
                    <div style={styles.accountTitle}>
                      <code style={styles.inlineMono}>{label}</code>
                      {account.planType !== undefined && (
                        <span style={styles.planBadge} title={`${tr('planType')}: ${account.planType.toUpperCase()}`}>
                          {account.planType.toUpperCase()}
                        </span>
                      )}
                      {account.active && (
                        <span style={{ ...styles.badge, color: 'var(--dsw-alias-state-business-primary, #2f6fed)' }} role="status">
                          {tr('currentAccount')}
                        </span>
                      )}
                    </div>
                    <div style={styles.meta}>
                      {account.email !== undefined && account.accountId !== undefined && (
                        <span>
                          {tr('accountId')}: <code style={styles.inlineMono}>{account.accountId}</code>
                        </span>
                      )}
                      {account.expiresAt !== undefined && (
                        <span>
                          {tr('expiresAt')}: {formatExpires(account.expiresAt)}
                          {accountExpired && <> <span style={styles.expired}>{tr('expiredRefresh')}</span></>}
                        </span>
                      )}
                    </div>
                  </div>
                  <div style={styles.accountActions}>
                    <button
                      type="button"
                      disabled={switchDisabled}
                      style={{ ...styles.button, height: 30, padding: '0 10px', fontSize: 12, opacity: switchDisabled ? 0.55 : 1 }}
                      onClick={() => {
                        void run(async () => { await switchAccount(flow.key, account.slotId) })
                      }}
                    >
                      {tr('switchAccount')}
                    </button>
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          disabled={accountControlsDisabled}
                          style={{
                            ...styles.button, height: 30, padding: '0 10px', fontSize: 12,
                            color: 'var(--dsw-alias-state-danger, #c62828)',
                            opacity: accountControlsDisabled ? 0.55 : 1,
                          }}
                          onClick={() => {
                            void run(async () => { await removeAccount(flow.key, account.slotId) })
                          }}
                        >
                          {tr('confirmRemove')}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          style={{ ...styles.button, height: 30, padding: '0 10px', fontSize: 12, opacity: busy ? 0.55 : 1 }}
                          onClick={() => { setConfirmingRemove(null) }}
                        >
                          {tr('cancel')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={accountControlsDisabled}
                        style={{ ...styles.button, height: 30, padding: '0 10px', fontSize: 12, opacity: accountControlsDisabled ? 0.55 : 1 }}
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
            <div role="status" style={styles.feedback}>{tr('mutationBlocked')}</div>
          )}
        </div>
      )}

      <div style={styles.cardActions}>
        {running ? (
          <button
            type="button"
            disabled={disabled}
            style={{ ...styles.button, opacity: disabled ? 0.55 : 1 }}
            onClick={() => {
              void run(async () => { await cancelFlow(flow.key) })
            }}
          >
            {tr('cancel')}
          </button>
        ) : configured ? (
          <>
            <button
              type="button"
              disabled={loginDisabled}
              style={primaryButtonStyle(loginDisabled)}
              onClick={() => {
                void run(async () => { await beginFlow(flow.key) })
              }}
            >
              {tr('addAccount')}
            </button>
            <button
              type="button"
              disabled={logoutDisabled}
              style={{ ...styles.button, opacity: logoutDisabled ? 0.55 : 1 }}
              onClick={() => {
                void run(async () => { await logoutFlow(flow.key) })
              }}
            >
              {tr('logout')}
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={loginDisabled}
            style={primaryButtonStyle(loginDisabled)}
            onClick={() => {
              void run(async () => { await beginFlow(flow.key) })
            }}
          >
            {tr('login')}
          </button>
        )}
      </div>
    </div>
  )
}

/** The `settings.section` page component. */
export function OAuthSection(): React.ReactElement {
  const [flows, setFlows] = React.useState<FlowSummary[]>([])
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const alive = React.useRef(true)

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

  const primary = flows.find(flow => flow.key === PRIMARY_KEY)
  const others = flows.filter(flow => flow.key !== PRIMARY_KEY)

  return (
    <section style={styles.section} aria-label={tr('sectionTitle')}>
      <header style={styles.header}>
        <h2 style={styles.title}>{tr('sectionTitle')}</h2>
        <p style={styles.description}>{tr('sectionDescription')}</p>
        <p style={styles.description}>{tr('modelsHint')}</p>
      </header>

      {error !== null && (
        <div role="alert" style={styles.error}>
          {tr('loadFailed')}: {error}{' '}
          <button
            type="button"
            style={{ ...styles.button, height: 28, padding: '0 10px', fontSize: 12 }}
            onClick={() => { void refresh() }}
          >
            {tr('retry')}
          </button>
        </div>
      )}

      {loading && flows.length === 0 && error === null && (
        <span role="status" style={styles.waiting}>{tr('loading')}</span>
      )}

      {primary !== undefined && <FlowCard flow={primary} onChanged={refresh} />}

      {others.length > 0 && (
        <details style={styles.details}>
          <summary style={styles.summary}>
            {tr('otherProviders')} ({others.length})
          </summary>
          <div style={styles.otherList}>
            {others.map(flow => <FlowCard key={flow.key} flow={flow} onChanged={refresh} />)}
          </div>
        </details>
      )}

      {!loading && error === null && flows.length === 0 && (
        <span style={styles.waiting}>{tr('noFlows')}</span>
      )}
    </section>
  )
}
