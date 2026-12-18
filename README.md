# dsh-pi-ai-oauth

面向 DeepSeek Harness（DSH）的轻量 OAuth 登录入口插件，为 DSH 内置的 `llm-pi-ai/*` 模型提供商（首发 `openai-codex`）补齐 Web UI 登录、状态查看、取消与登出能力。

## 定位与边界

DSH 内置的 `@deepseek-ai/dsh-llm-pi-ai`（基于 `@earendil-works/pi-ai`）已在后端注册了 `llm-pi-ai/*` 的 OAuth 登录流与跨进程加锁刷新，但尚未提供面向用户的 UI 触发入口。本插件仅补齐这一层交互胶水，不重复实现底层协议或凭据存储：

| 职责 | 归属 | 说明 |
|---|---|---|
| OAuth PKCE / Device Code / Token 刷新 | DSH 内置 `@earendil-works/pi-ai` + `dsh-llm-pi-ai` | 已自动注册到 `ctx.authorization`（如 `llm-pi-ai/openai-codex`） |
| 凭据落盘与跨进程并发锁 | DSH 内置 `ctx.credentials` | 以结构化 `GrantRecord` 托管，不走 `.env` |
| 模型目录与路由启用 | DSH 官方 **Settings → Models** | 添加内置 `openai-codex` 即自动继承完整 Codex 模型目录 |
| **OAuth 触发与交互 UI** | **本插件（`dsh-pi-ai-oauth`）** | 消费 `ctx.authorization` 与 `ctx.credentials`，挂载到 `settings.section` |

## 最小使用闭环（MVP）

1. **启用模型路由**：在 DSH 官方 **Settings → Models** 点击 `+ 添加模型提供商`，选择内置 `openai-codex`。
2. **完成 OAuth 登录**：在 Settings 左侧导航进入本插件新增的 **OAuth 登录** 分节，点击页面底部的 **+ 添加 OAuth 提供商** 并选择 **OpenAI Codex**，再选择浏览器授权（支持本地 `1455` 回调与手动粘贴降级）或无头设备码（`device_code`）。
3. **多账号管理**：登录成功后的账号会去重保存到 Vault 槽位；主列表按需展示已保存账号、正在授权或报错的提供商。已有卡片时可点击卡片底部的 **+ 添加账号** 登录其他账号，在 **已保存账号** 列表中 **切换**（仅非当前账号显示）/ **删除**（点击后内联确认），**退出当前** 仅清空活跃凭据。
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
