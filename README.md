# dsh-pi-ai-oauth

在 DeepSeek Harness（DSH）设置页登录、保存和切换多个 OAuth 账号。支持的提供商取决于当前 DSH 内置的 `llm-pi-ai` 登录流。

## 安装

需要 DSH `^0.3.0-rc.4` 和 Node.js `>=22.19.0`。以下两种方式任选其一。若已从本地目录安装过本插件，请先移除旧安装，避免重复注册。

### 通过 CLI 安装

将 [npm 包](https://www.npmjs.com/package/@moving-hawk/dsh-pi-ai-oauth) 安装到 DSH 的 `web` 配置中：

```bash
dsh plugin --profile web add @moving-hawk/dsh-pi-ai-oauth
```

如果 DSH Web 正在运行，请重启后刷新页面。

### 在 Web 插件页安装

1. 打开 DSH Web 的 **插件** 页，点击 **添加插件 → 安装第三方插件**。
2. 在 **包名或地址** 中输入 `@moving-hawk/dsh-pi-ai-oauth`，无需粘贴整条命令。
3. 选择 **npm 官方源**，确认安装并按页面提示操作。

### 验证安装

在 **插件 → 已安装插件** 中确认插件已启用。刷新页面后，打开 **设置 → OAuth 登录** 即可添加账号。

**账号与隐私**：插件会将已有和新登录的 OAuth 凭据保存到 DSH 本地凭据库。切换账号会影响共享该凭据库的后续模型请求，不限于当前对话。要移除保存的凭据，请在卸载前逐个删除账号。删除本地凭据不等于撤销提供商端的授权。

## 定位与边界

DSH 内置的 `@deepseek-ai/dsh-llm-pi-ai`（基于 `@earendil-works/pi-ai`）已在后端注册了 `llm-pi-ai/*` 的 OAuth 登录流与跨进程加锁刷新，但尚未提供面向用户的 UI 触发入口。本插件仅补齐这一层交互胶水，不重复实现底层协议或凭据存储：

| 职责 | 归属 | 说明 |
|---|---|---|
| OAuth PKCE / Device Code / Token 刷新（Codex 等） | DSH 内置 `@earendil-works/pi-ai` + `dsh-llm-pi-ai` | 已自动注册到 `ctx.authorization`（如 `llm-pi-ai/openai-codex`） |
| OpenAI (SIWC) Sign in with ChatGPT 协议 | 本插件 `src/host/openai-chatgpt-oauth.ts` | 仅当宿主未给 `llm-pi-ai/openai` 提供 `oauth` 方法时启用，对齐 pi-ai 的 PKCE/回调/设备 ID 协议，零外部依赖 |
| 凭据落盘与跨进程并发锁 | DSH 内置 `ctx.credentials` | 以结构化 `GrantRecord` 托管，不走 `.env`；退出/删除只操作 `kind === 'grant'`，不删除用户 API Key |
| 模型目录与路由启用 | DSH 官方 **Settings → Models** | 添加内置 `openai-codex`（OpenAI Codex）或 `openai`（OpenAI (SIWC)）即可继承对应模型目录 |
| **OAuth 触发与交互 UI** | **本插件（`dsh-pi-ai-oauth`）** | 消费 `ctx.authorization` 与 `ctx.credentials`，挂载到 `settings.section` |

## 使用示例：OpenAI (SIWC) 与 OpenAI Codex

本插件在设置页将两个 OpenAI 入口明确区分：**OpenAI (SIWC)** 对应 `llm-pi-ai/openai`（Sign in with ChatGPT，使用 `openai` 路由，请勿设置 `apiKeyEnv`；登录 OAuth 会覆盖同一 provider 的现有 API Key）；**OpenAI Codex** 对应 `llm-pi-ai/openai-codex`（使用 `openai-codex` 路由）。

### OpenAI (SIWC)

1. **完成 OAuth 登录**：在 Settings 左侧导航进入 **OAuth 登录**，选择 **OpenAI (SIWC)**，在浏览器完成 ChatGPT 授权（本地 `127.0.0.1:1455/auth/callback` 回调，或粘贴完整回调 URL）。
2. **启用模型路由**：在 **Settings → Models** 添加内置 **`openai`** 提供商即可在对话中选用模型，无需设置 `apiKeyEnv`。若 `openai` 已有 API Key，本次登录会直接覆盖它。

### OpenAI Codex

1. **启用模型路由**：在 DSH 官方 **Settings → Models** 点击 `+ 添加模型提供商`，选择内置 `openai-codex`。
2. **完成 OAuth 登录**：在 Settings 左侧导航进入本插件新增的 **OAuth 登录** 分节，点击页面底部的 **+ 添加 OAuth 提供商** 并选择 **OpenAI Codex**，再选择浏览器授权（支持本地 `1455` 回调与手动粘贴降级）或无头设备码（`device_code`）。
3. **多账号管理**：点击提供商卡片右上角的 **+ 添加账号** 登录其他账号。绿点标记当前账号。点击其他账号旁的 **切换** 即可启用；点击 **删除** 并确认可移除该账号。
4. **直接使用**：无需重启，回到聊天框模型选择器即可直接选用 `openai-codex` 下的模型发起对话。

## 文档导航

遵循 `deepseek-harness` 的单一事实源（Single Source of Truth）规范，每篇文档明确声明其拥有的契约范围：

| 文档 | 职责（Owns） |
|---|---|
| [docs/architecture.md](<./docs/architecture.md>) | 整体分层、核心设计取舍、MVP 边界与插件包目录结构 |
| [docs/subsystems/oauth-bridge.md](<./docs/subsystems/oauth-bridge.md>) | Host ↔ Client 桥接状态机、HTTP API 契约、交互序列与安全脱敏规则 |
| [docs/user/usage.md](<./docs/user/usage.md>) | 安装启用步骤、浏览器/设备码登录操作指南与常见排障 |

## 许可证与声明

本项目基于 [MIT License](<./LICENSE>) 开源。本插件为社区独立项目，与 OpenAI 及 DeepSeek 无官方隶属关系；OAuth 认证流程与凭据存储均由用户本地运行的 DeepSeek Harness 及其内置模块托管。
