# 架构设计

> **Owns**: 整体分层架构、关键技术取舍、MVP 范围与非目标、DSH Host + Client 双端插件的最小包结构。

## 1. 整体分层

本插件是一个基于 TypeScript 编写、编译为 ESM / DSH Client Module 的 Host + Client 双端 bundle（包名遵循官方本地插件命名规范 `@moving-hawk/dsh-pi-ai-oauth`，row id `dsh-pi-ai-oauth`），在 DSH 现有 `authorization`、`credentials` 与 `webServer` 服务之上建立极简桥接层：

```text
Web Client (src/client/ -> dist/client/index.js)
  挂载点: settings.section (list 型安全槽位，零覆盖风险)
  依赖:   浏览器内置 require('react') + 同源 fetch（不自动弹窗，提供链接复制）
    │
    │  同源 JSON HTTP API (/api/pi-ai-oauth/*)
    ▼
Host Plugin (src/host/ -> dist/host/index.js)
  inject: ['authorization', 'credentials', 'webServer']
  状态:   内存维护各 key 的进行中 attempt（notice + pending prompt resolver）
    │
    ├──▶ ctx.authorization (list / begin / cancel)
    │         └──▶ @deepseek-ai/dsh-llm-pi-ai ──▶ @earendil-works/pi-ai (openai-codex)
    │
    └──▶ ctx.credentials (readRecord / listRecords / modifyRecord / deleteRecord)
              └──▶ DSH 结构化凭据存储 (GrantRecord，非 .env)
```

## 2. 关键设计取舍

### 2.1 消费 `ctx.authorization` 而非直调 `@earendil-works/pi-ai`
- `@deepseek-ai/dsh-llm-pi-ai` 已在启动时通过 `ctx.authorization.registerFlow` 注册了 40+ 个 `llm-pi-ai/*` 登录流（含 `llm-pi-ai/openai-codex`），并将结果按 `dsh-llm-pi-ai` 期望的格式写入 `ctx.credentials`。
- 直接消费 `ctx.authorization` 可彻底复用官方的 PKCE、本地回调服务器、Device Code 轮询与跨进程加锁刷新，同时避免与 DSH 内部凭据格式产生漂移。

### 2.2 使用 `ctx.webServer` 同源 HTTP API 而非 Typert `@Remote`
- 官方账号插件（`@deepseek-ai/dsh-deepseek-account`）使用的 `@Remote` 依赖构建期代码生成（`typert.host.js` / `typert.remote-client.js`）且需注册到 `@deepseek-ai/dsh-api-remotes`，对外部轻量插件耦合过重。
- 通过 `ctx.webServer` 注册同源 `/api/pi-ai-oauth/*` 路由，Client 侧直接 `fetch` 调用并复用浏览器内置 `require('react')`，运行时无额外依赖、纯 JS 直接运行（源码经 `scripts/build.mjs` 预编译为 `dist/`）。

### 2.3 UI 挂载点选择 `settings.section` 而非 `settings.models.sign-in`
- 经 `cordis_inspect` 核实：`settings.models.sign-in` 是 `kind: single` 槽位，属于 `settings.onboarding` 引导页且已被官方 DeepSeek 账号占用（`replaceRisk: shadows-shipped-ui`），挂载会导致覆盖官方 UI；且 Settings → Models 列表行内未对外暴露扩展 Slot。
- `settings.section` 是列表型安全槽位，可在 Settings 左侧导航独立新增 **OAuth 登录** 分节，零冲突地承载 `openai-codex` 及后续其他 `llm-pi-ai/*` provider 的登录管理。

## 3. MVP 范围与非目标

### MVP 包含
- 枚举 `ctx.authorization.list()` 中的 `llm-pi-ai/*` OAuth 流；`llm-pi-ai/openai`（OpenAI (SIWC)）置顶，其次 `llm-pi-ai/openai-codex`（OpenAI Codex）。宿主未给 `openai` 提供 `oauth` 方法时合成仅含 `oauth` 的本地条目，宿主未来提供时自动让位。
- 完整支持 `openai-codex` 的双登录模式（`browser` 回调 + `manual_code` 降级、`device_code` 设备码），以及 `openai`（SIWC）的浏览器回调 + 手动粘贴回调 URL 流程（不依赖外部包，对齐 pi-ai 的 PKCE/设备 ID/令牌校验）。
- 展示脱敏登录状态（已登录/未登录、`accountId`、过期时间）、支持取消进行中的登录及登出；登录 OAuth 覆盖 `llm-pi-ai/openai` 会在 UI 提示覆盖现有 API Key，登出/删除只操作 `kind === 'grant'`，不误删 API Key。
- 多账号凭据仓库：登录成功后按 `accountId` / `email` 去重保存到 `pi-ai-oauth/<provider>-<slotId>` 槽位，支持已保存账号列表、手动切换与删除；老用户已有活跃凭据自动收纳，切换/登录前回写最新 `GrantRecord` 防止 refresh token 轮换丢失。

### MVP 非目标（后续按需扩展）
- **不修改 `cordis.patch.yml`**：模型路由启用完全交由官方 **Settings → Models** 完成，不引入 `ctx.configEditor` 写操作。
- **不维护自定义模型目录**：模型列表与元数据完全由 `@earendil-works/pi-ai` 内置 catalog 提供。
- **不提供 CLI 子命令**：MVP 聚焦 Web GUI 闭环。

## 4. 最小插件包结构

遵循 DSH 官方插件 bundle 规范（TypeScript 源码 + `dist/` 编译产物）：

```text
dsh-pi-ai-oauth/
├── package.json            # name: @moving-hawk/dsh-pi-ai-oauth, type: module, exports, dsh.bundle.patch, dsh.client
├── tsconfig.json           # TypeScript 编译配置
├── cordis.patch.yml        # 向 Host 插入 id: dsh-pi-ai-oauth, name: @moving-hawk/dsh-pi-ai-oauth
├── src/
│   ├── shared/types.ts     # Host 与 Client 共享的脱敏 DTO 与 API 类型
│   ├── host/
│   │   ├── bridge.ts       # Attempt 状态机、ctx.authorization / ctx.credentials 封装与脱敏、SIWC 条目合成
│   │   ├── openai-chatgpt-oauth.ts # 本地 Sign in with ChatGPT OAuth（PKCE/回调/换票/设备 ID）
│   │   └── index.ts        # Host 入口：inject + ctx.webServer 路由注册与清理
│   └── client/
│       ├── api.ts          # /api/pi-ai-oauth/* 同源 fetch 封装
│       ├── flow-state.ts   # 登录按钮禁用等纯视图状态判定（可单测）
│       ├── OAuthSection.tsx# Settings 分节 UI（不自动弹窗，提供授权链接复制、Device Code、手动粘贴）
│       └── index.ts        # Client 入口：window.__ModuleLoader__.load 注册 settings.section
├── dist/                   # 编译产物（host/index.js, client/index.js）
├── locale/
│   ├── en.json             # Plugin Manager 元信息与英文文案
│   └── zh.json             # 中文文案
├── icon.svg                # Plugin Manager 图标
└── docs/                   # 顶层与子系统文档
```
