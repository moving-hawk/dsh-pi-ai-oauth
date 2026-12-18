# OAuth 桥接子系统（Host ↔ Client）

> **Owns**: Host 侧登录尝试（Attempt）状态机、`/api/pi-ai-oauth/*` HTTP 接口契约、`openai-codex` 交互序列映射及凭据脱敏规则。

## 1. `openai-codex` 交互序列

`dsh-llm-pi-ai` 将 `@earendil-works/pi-ai` 的 `AuthEvent` / `AuthPrompt` 映射为 `ctx.authorization` 的 `notify` / `prompt`。`llm-pi-ai/openai-codex` 一次完整登录依次产生以下交互：

1. **模式选择**：`prompt({ kind: 'select', message, options: [{ id: 'browser', ... }, { id: 'device_code', ... }] })`
2. **分支 A — 浏览器授权（`browser`）**：
   - `notify({ message, url })`：授权链接（`https://auth.openai.com/oauth/authorize?...`）。**Client 侧禁止自动弹窗（不调用 `window.open`）**，直接展示链接文本并提供一键复制按钮，由用户自行复制到浏览器打开。
   - 并发 `prompt({ kind: 'text', message, placeholder, signal })`：手动粘贴回调 URL / `code` 的降级输入框，与本地 `127.0.0.1:1455/auth/callback` 回调服务器竞态。
   - 若浏览器回调先完成，底层会触发该 `prompt.signal` abort；Host 必须监听 `prompt.signal` 并立即清除挂起的 `pendingPrompt`，避免前端残留输入框。
3. **分支 B — 设备码授权（`device_code`）**：
   - `notify({ message, url: 'https://auth.openai.com/codex/device', code })`：展示用户设备码与验证链接，后台自动轮询直至授权完成、超时或取消。

## 2. Host 侧 Attempt 状态机

Host 内存中按 `key`（如 `llm-pi-ai/openai-codex`）维护最多一个活跃 `Attempt`（与 `ctx.authorization` 的单 key 单并发语义一致）：

```text
idle ──(POST /begin)──▶ running
                          ├── on notify(notice) ──▶ 更新 attempt.notice
                          ├── on prompt(p)      ──▶ 设置 attempt.pendingPrompt，挂起 Promise
                          │     ├── (POST /prompt)    ──▶ resolve(answer)，清空 pendingPrompt
                          │     └── (p.signal abort)  ──▶ reject(AbortError)，清空 pendingPrompt
                          ├── (POST /cancel)    ──▶ controller.abort() + authorization.cancel(key)
                          └── begin() 结束      ──▶ status: 'authorized' | 'cancelled' | 'error'
```

## 3. HTTP API 契约

所有接口挂载在 `ctx.webServer` 同源路径 `/api/pi-ai-oauth` 下，以 `auth: 'required'` 注册且处理器仅允许 `peer.principal.kind === 'owner'`（非 owner 返回 `403`），请求/响应均为 JSON；HTTP 方法不匹配返回 `405`，其余错误码为 `400`（请求校验）、`404`（未注册 flow）、`409`（重复登录 / prompt 不匹配）与 `500`：

| 方法与路径 | 请求体 | 响应与行为 |
|---|---|---|
| `GET /api/pi-ai-oauth/flows` | 无 | 返回 `llm-pi-ai/*` 列表，每项含 `{ key, label, methods, inFlight, credentialStatus, attempt, accounts, switching }`；`accounts` 为脱敏的已保存账号（当前激活排第一），`switching` 表示该 key 是否有切换/删除/登出正在执行；`inFlight` 取自 `ctx.authorization.list()`。当 `inFlight` 为真且本页 `attempt.status !== 'running'`（其他会话正在授权）时，UI 禁用登录/重新登录按钮并提示“其他会话正在进行授权”。Client 在存在 `running` attempt 时按短间隔（如 800ms）轮询此接口驱动 UI 更新。 |
| `POST /api/pi-ai-oauth/begin` | `{ key, method?: 'oauth' }` | 异步启动 `ctx.authorization.begin()`，不阻塞等待完成，立即返回当前 `attempt` 快照。若该 `key` 已在运行，返回 `409`。 |
| `POST /api/pi-ai-oauth/prompt` | `{ key, promptId, value }` | 校验 `promptId` 匹配当前 `pendingPrompt` 后 `resolve(value)`，返回 `{ ok: true }`。 |
| `POST /api/pi-ai-oauth/cancel` | `{ key }` | 触发 `attempt.controller.abort()` 并调用 `ctx.authorization.cancel(key)`，返回 `{ ok: true }`。 |
| `POST /api/pi-ai-oauth/logout` | `{ key }` | 语义为“退出当前激活状态”：先执行 `cancel(key)`，再将活跃槽位最新的 `GrantRecord` 回写到对应 Vault 槽位（保留已保存账号），最后调用 `ctx.credentials.deleteRecord(key)` 清空活跃槽位，返回 `{ ok: true }`。同 key 互斥锁占用时返回 409。 |
| `POST /api/pi-ai-oauth/accounts/switch` | `{ key, slotId }` | 禁止在 `inFlight === true` 或同 key 互斥锁占用时调用（返回 409）。在 per-key 互斥锁内：先将当前活跃槽位最新 `GrantRecord` 回写到对应 Vault 槽位，再将目标 `slotId` 的 `GrantRecord` 写入活跃槽位 `key`，返回 `{ ok: true }`。 |
| `POST /api/pi-ai-oauth/accounts/remove` | `{ key, slotId }` | 禁止在 `inFlight === true` 或同 key 互斥锁占用时调用（返回 409）。删除指定 Vault 槽位；若被删槽位正是当前活跃账号，同步调用 `deleteRecord(key)` 清空活跃槽位，返回 `{ ok: true }`。 |

## 4. 多账号 Vault 与切换规则

- **Vault 键名格式**：严格遵循 `dsh-credentials` 的两段式正则 `/^[a-z][a-z0-9-]*$/`（不允许三段路径、大写、下划线或点），格式为 `pi-ai-oauth/<provider>-<slotId>`（例如 `pi-ai-oauth/openai-codex-a1b2c3d4`，其中 `slotId` 为 8 位小写十六进制）。
- **防 Token 轮换丢失**：切换账号或发起新登录前，必须先将活跃槽位 `llm-pi-ai/<provider>` 当前最新的 `GrantRecord` 回写到其对应的 Vault 槽位（按 `accountId` 优先、其次 `email` 匹配），避免丢失 DSH 自动刷新轮换出的新 `refresh_token`。
- **去重与平滑迁移**：登录成功后按 `accountId` / `email` 匹配已有 Vault 槽位覆写更新，不产生重复条目；`listFlows()` 发现活跃槽位已有凭据但 Vault 中无对应记录时，自动将其收纳为一个 Vault 槽位。
- **硬禁止切换场景**：当 `ctx.authorization.describe(key)?.inFlight === true` 或同 key 正在执行切换/删除/登出时，拒绝切换/删除并返回 `409`。

## 5. 凭据安全与脱敏规则

- Host 通过 `ctx.credentials.readRecord(key)` 读取 `{ kind: 'grant', payload }`。
- Host 在 `sanitizeCredential()` 中仅于本地对 `payload.access` 做 JWT 载荷解码（`Buffer.from(parts[1], 'base64url').toString('utf8')`，不校验签名、**零网络请求**，解析异常静默忽略），用于展示：
  - `email`：`jwt["https://api.openai.com/profile"]?.email ?? jwt.email`
  - `planType`：`jwt["https://api.openai.com/auth"]?.chatgpt_plan_type`
- 不调用任何非公开远程额度/探测接口，也不做外部登录有效性探测。
- 返回给 Client 的 `credentialStatus` **仅允许包含以下脱敏字段**：
  ```json
  {
    "configured": true,
    "accountId": "org_or_account_id_if_present",
    "expiresAt": 1735689600000,
    "email": "user@example.com",
    "planType": "plus"
  }
  ```
- `email` / `planType` 可选：仅在访问令牌可解码且对应字段为非空字符串时出现。
- `accounts` 中的每个 `SavedAccount` **仅允许包含** `{ slotId, accountId?, email?, planType?, expiresAt?, active }`；其中 `slotId` 为 Vault 键名中的槽位 id。
- **严禁**将 `payload.access`、`payload.refresh` 或完整 `payload` 对象序列化返回给前端或打印到日志。
