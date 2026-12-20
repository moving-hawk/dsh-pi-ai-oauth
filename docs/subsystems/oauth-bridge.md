# OAuth 桥接子系统（Host ↔ Client）

> **Owns**: Host 侧登录尝试（Attempt）状态机、`/api/pi-ai-oauth/*` HTTP 接口契约、`openai-codex` 与 `openai`（SIWC）交互序列映射及凭据脱敏规则。

## 1. `openai-codex` 交互序列

`dsh-llm-pi-ai` 将 `@earendil-works/pi-ai` 的 `AuthEvent` / `AuthPrompt` 映射为 `ctx.authorization` 的 `notify` / `prompt`。`llm-pi-ai/openai-codex` 一次完整登录依次产生以下交互：

1. **模式选择**：`prompt({ kind: 'select', message, options: [{ id: 'browser', ... }, { id: 'device_code', ... }] })`
2. **分支 A — 浏览器授权（`browser`）**：
   - `notify({ message, url })`：授权链接（`https://auth.openai.com/oauth/authorize?...`）。**Client 侧禁止自动弹窗（不调用 `window.open`）**，直接展示链接文本并提供一键复制按钮，由用户自行复制到浏览器打开。
   - 并发 `prompt({ kind: 'text', message, placeholder, signal })`：手动粘贴回调 URL / `code` 的降级输入框，与本地 `127.0.0.1:1455/auth/callback` 回调服务器竞态。
   - 若浏览器回调先完成，底层会触发该 `prompt.signal` abort；Host 必须监听 `prompt.signal` 并立即清除挂起的 `pendingPrompt`，避免前端残留输入框。
3. **分支 B — 设备码授权（`device_code`）**：
   - `notify({ message, url: 'https://auth.openai.com/codex/device', code })`：展示用户设备码与验证链接，后台自动轮询直至授权完成、超时或取消。

## 1.1 `openai`（OpenAI (SIWC) / Sign in with ChatGPT）交互序列

DSH 当前只为 `llm-pi-ai/openai` 注册了 API-key 登录方式（出站 `oauth` 被 `dsh-llm-pi-ai` 的 `UNSERVED_OAUTH` 排除），本插件在 `bridge.ts` 中为该 key 合成一条仅含 `oauth` 方法的本地条目（标签 `OpenAI (SIWC)`，方法标签 `Sign in with ChatGPT`）。若宿主未来自行注册了 `oauth` 方法，则自动让位给宿主条目（本地流程仍只在宿主缺少 `oauth` 时启用）。

本地流程由 `src/host/openai-chatgpt-oauth.ts` 实现，只依赖 Node 内置 `crypto` / `http` / `fetch`，对齐 `@earendil-works/pi-ai` 的 `openai-chatgpt`：

1. 从 `ctx.credentials` 的 `pi-ai-oauth/openai-device-id` 记录读取或首次生成并持久化稳定 UUID `deviceId`，转小写拼成 `urn:uuid:<uuid>` 作为 `ext_agent_host_id`。
2. 在 `127.0.0.1:1455` 启动 `/auth/callback` 本地回调监听（端口被占用时给出明确错误），生成 32 字节 base64url 的 `state` / `nonce` 与 PKCE `S256`；构造 `https://auth.openai.com/api/accounts/authorize`（`client_id=dynamic_agent_client`、`agent_name_hint=Pi`、`resource=https://api.openai.com/v1`、`scope=openid profile email offline_access resource.invoke chatgpt.tokens.use.direct` 等）。
3. `notify({ message, url })` 展示授权链接；并发以 `prompt({ kind: 'secret', message, placeholder, signal })` 等待手动粘贴完整回调 URL，与浏览器回调竞速。回调与手动输入均校验 `origin`（手动）/`path`/`state`/`code` 及回调中动态签发的 `client_id`；`finally` 中撤销 prompt、`server.close()` 并 `closeAllConnections()`。
4. `notify({ message: 'Exchanging authorization code for tokens...' })` 后向 `https://auth.openai.com/api/accounts/oauth/token` 以表单提交 `grant_type=authorization_code`、签发 `client_id`、`code`、`code_verifier`、`redirect_uri`、`resource`。校验非空 `access_token`/`refresh_token`/`id_token`/`scope`（必须包含 `chatgpt.tokens.use.direct`）与正有限 `expires_in`；`expires = Date.now() + expires_in * 1000 - 180_000`；失败信息绝不包含 token 响应正文。
5. 返回 pi-ai 兼容的 `grant`（`{ type: 'oauth', access, refresh, expires, clientId, scopes }`）与仅在内存中从 `id_token` 解析的展示/分槽元数据（`accountId`/`email`/`sub`/`planType`，不落盘 `id_token`）。桥接层仅将身份元数据（`accountId`、`email`、`planType`）随 `grant` 落盘用于展示与分槽。

## 2. Host 侧 Attempt 状态机

Host 内存中按 `key`（如 `llm-pi-ai/openai-codex` 或本地合成的 `llm-pi-ai/openai`）维护最多一个活跃 `Attempt`（与 `ctx.authorization` 的单 key 单并发语义一致），并标记来源 `source: 'host' | 'local'`：`host` 交给 `ctx.authorization.begin()`，`local` 运行内置 Sign in with ChatGPT 流程。取消/卸载时 `local` 仅 abort 自己的 `AbortController`，绝不调用 `ctx.authorization.cancel(key)` 而误伤同 key 上宿主的 API-key 登录流；`host` 才转发取消。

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
| `GET /api/pi-ai-oauth/flows` | 无 | 返回 `llm-pi-ai/*` 列表，排序固定为 `llm-pi-ai/openai`（OpenAI (SIWC)）第一、`llm-pi-ai/openai-codex` 第二；宿主存在 `llm-pi-ai/openai` 但无 `oauth` 方法时合成仅含 `oauth` 方法的条目，宿主已有 `oauth` 方法时自动让位。每项含 `{ key, label, methods, inFlight, credentialStatus, attempt, accounts, switching }`；`accounts` 为脱敏的已保存账号（当前激活排第一），`switching` 表示该 key 是否有切换/删除/登出正在执行；`inFlight` 取自 `ctx.authorization.list()`。当 `inFlight` 为真且本页 `attempt.status !== 'running'`（其他会话正在授权）时，UI 禁用登录/重新登录按钮并提示“其他会话正在授权”。Client 在存在 `running` attempt 时按短间隔（如 800ms）轮询此接口驱动 UI 更新。 |
| `POST /api/pi-ai-oauth/begin` | `{ key, method?: 'oauth' }` | 显式匹配 `oauth` 方法（不盲取 `methods[0]`），异步启动宿主流或本地 Sign in with ChatGPT 流，不阻塞等待完成，立即返回当前 `attempt` 快照。本地流写入 `llm-pi-ai/openai` 前后复查取消状态（取消竞态时回滚），随后同步备份到 `pi-ai-oauth/openai-<slotId>` Vault。若该 `key` 已在运行，返回 `409`。 |
| `POST /api/pi-ai-oauth/prompt` | `{ key, promptId, value }` | 校验 `promptId` 匹配当前 `pendingPrompt` 后 `resolve(value)`，返回 `{ ok: true }`。 |
| `POST /api/pi-ai-oauth/cancel` | `{ key }` | 触发本次 `attempt.controller.abort()`；`host` 来源时再调用 `ctx.authorization.cancel(key)`，本地合成流仅 abort 本地控制器，绝不误调宿主 cancel，返回 `{ ok: true }`。 |
| `POST /api/pi-ai-oauth/logout` | `{ key }` | 语义为“退出当前激活状态”：先执行 `cancel(key)`，再将活跃槽位最新的 `GrantRecord` 回写到对应 Vault 槽位（保留已保存账号）；仅当活跃记录 `kind === 'grant'` 时调用 `ctx.credentials.deleteRecord(key)`，绝不删除非 grant 的用户 API Key，返回 `{ ok: true }`。同 key 互斥锁占用时返回 409。 |
| `POST /api/pi-ai-oauth/accounts/switch` | `{ key, slotId }` | 禁止在 `inFlight === true` 或同 key 互斥锁占用时调用（返回 409）。在 per-key 互斥锁内：先将当前活跃槽位最新 `GrantRecord` 回写到对应 Vault 槽位，再将目标 `slotId` 的 `GrantRecord` 写入活跃槽位 `key`，返回 `{ ok: true }`。 |
| `POST /api/pi-ai-oauth/accounts/remove` | `{ key, slotId }` | 禁止在 `inFlight === true` 或同 key 互斥锁占用时调用（返回 409）。删除指定 Vault 槽位；若被删槽位正是当前活跃账号，同步调用 `deleteRecord(key)` 清空活跃槽位，返回 `{ ok: true }`。 |

## 4. 多账号 Vault 与切换规则

- **Vault 键名格式**：严格遵循 `dsh-credentials` 的两段式正则 `/^[a-z][a-z0-9-]*$/`（不允许三段路径、大写、下划线或点），格式为 `pi-ai-oauth/<provider>-<slotId>`（例如 `pi-ai-oauth/openai-codex-a1b2c3d4`，其中 `slotId` 为 8 位小写十六进制）。
- **防 Token 轮换丢失**：切换账号或发起新登录前，必须先将活跃槽位 `llm-pi-ai/<provider>` 当前最新的 `GrantRecord` 回写到其对应的 Vault 槽位（按 `accountId` 优先、其次 `email`、再其次 `clientId` 匹配，后两者的匹配不得跨过双方均存在且不同的 `accountId`），避免丢失 DSH 自动刷新轮换出的新 `refresh_token`。宿主 `pi-ai` 刷新 token 回写 `llm-pi-ai/openai` 时只保留标准 grant 字段、会丢弃 `email` / `accountId` / `planType`；同步回写匹配到原槽位时，若新活跃记录缺失这些元数据，必须保留原槽位已有的对应值，同时用新的 `access` / `refresh` / `expires` / `scopes` / `clientId` 更新槽位，避免刷新后分裂出显示 8 位 hex `slotId` 的匿名槽。
- **去重与平滑迁移**：登录成功后按 `accountId` / `email` 匹配已有 Vault 槽位覆写更新，不产生重复条目；`listFlows()` 发现活跃槽位已有凭据但 Vault 中无对应记录时，自动将其收纳为一个 Vault 槽位。`openai` 的槽位身份优先级为 `accountId` → `email` → `sub`，三者皆缺失时用回调签发的 `clientId` 兜底，避免多个匿名账号合并到同一槽位。稳定设备 UUID 保存在 `pi-ai-oauth/openai-device-id`（不属于 `<provider>-<slotId>` 槽位，不参与账号列表）。
- **硬禁止切换场景**：当 `ctx.authorization.describe(key)?.inFlight === true`、本插件同一 key 的本地登录正在运行，或同 key 正在执行切换/删除/登出时，拒绝切换/删除并返回 `409`。
- **OAuth 覆盖现有 API Key**：登录成功按 pi-ai 期望的 `grant` 记录直接覆盖 `llm-pi-ai/openai`，因此会在 UI 提示该操作覆盖同 provider 已有 API Key；退出/删除 OAuth 槽位只操作 `kind === 'grant'`，不会误删 API Key。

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
- `openai`（SIWC）的 `email` / `planType` / `accountId` 可优先来自内存中解析的 `id_token` 元数据并在 grant 负载中随身份字段保存；`id_token` 本体绝不落盘或回传。`accountId` 或 `email` 缺失时可按 `accountId` 声明或 `sub` 兜底解析。
- **严禁**将 `payload.access`、`payload.refresh`、`id_token` 或完整 `payload` 对象序列化返回给前端或打印到日志；token 端点错误信息也绝不包含响应正文。
