# 使用指南

> **Owns**: 插件安装启用步骤、OpenAI Codex 两步登录流程、浏览器/无头设备码操作说明及常见排障。

## 1. 前置条件

- 已安装并运行 DeepSeek Harness（内置 `@deepseek-ai/dsh-llm-pi-ai` 与 `@earendil-works/pi-ai`）。
- Node.js `>= 22.19.0`。

## 2. 安装与启用（开发/本地安装）

在 DSH Plugin Manager 中将本仓库目录作为本地 bundle 安装并启用（或通过 `plugin_manager` 工具安装；修改源码后先运行 `npm run check` 重建 `dist/`）。启用后刷新 Web GUI，Settings 左侧导航将出现 **OAuth 登录** 分节。

## 3. 登录并使用 OpenAI Codex（两步闭环）

### 第一步：在官方页面启用 `openai-codex` 模型路由
1. 打开 **Settings → Models（模型）**。
2. 点击 `+ 添加模型提供商`，选择内置的 **`openai-codex`** 并保存。
   - 无需手动填写 API Key、Base URL 或模型列表，DSH 会自动继承 `@earendil-works/pi-ai` 内置的 Codex 模型目录。

### 第二步：在 OAuth 登录分节完成授权
1. 在 Settings 左侧导航进入 **OAuth 登录**。
2. 找到 **OpenAI Codex**（`llm-pi-ai/openai-codex`），点击 **登录**（已登录时为 **添加账号**）。
3. 选择授权方式：
   - **浏览器登录（推荐）**：复制界面展示的授权链接到浏览器完成登录，本地 `127.0.0.1:1455/auth/callback` 会自动接收回调；若在远程服务器或 `1455` 端口被占用，将浏览器跳转后的完整回调 URL（或 `code`）粘贴到下方降级输入框提交即可。
   - **设备码登录（无头环境推荐）**：打开界面提示的 `https://auth.openai.com/codex/device`，输入页面显示的设备码并确认，界面会自动轮询直至显示“已登录”。
4. 无需重启 DSH，回到聊天界面即可在模型选择器中直接选用 `openai-codex` 下的模型。

### 多账号保存与切换
- 每次登录成功都会按 `accountId` / `email` 去重保存到插件的 Vault 槽位（`pi-ai-oauth/<provider>-<slotId>`），卡片内 **已保存账号** 列表展示 `email` / `accountId`、`planType` 徽章与过期时间，并标记 **当前使用**。
- 点击 **切换** 可把活跃凭据切换到目标账号并立即生效，无需重启；切换前会自动回写当前账号最新的 `GrantRecord`，避免刷新轮换后的 refresh token 丢失。
- 点击 **删除** 会移除对应 Vault 槽位；若删除的是当前活跃账号，同时清空活跃凭据。
- **退出当前** 只清空活跃凭据，已保存账号仍保留在列表中，可随时切换或重新添加账号。

## 4. 常见排障

| 现象 | 原因 | 处理方式 |
|---|---|---|
| 登录成功，但聊天框模型选择器里看不到 Codex 模型 | 仅写入了 OAuth 凭证，尚未在 `cordis.patch.yml` 启用 `openai-codex` 路由 | 前往 **Settings → Models** 点击 `+ 添加模型提供商` 添加 `openai-codex` |
| 浏览器授权后跳转 `localhost:1455` 提示连接失败 | 本地 `1455` 端口被官方 Codex CLI 占用，或运行在远程机器上 | 直接复制浏览器地址栏的完整回调 URL，粘贴到插件页面的手动输入框提交，或改用 `device_code` 模式 |
| 需要切换账号或清除凭证 | 活跃凭据只保存在单一 `llm-pi-ai/<provider>` 槽位 | 在 **OAuth 登录** 分节的已保存账号列表中点击 **切换**；点击 **删除** 移除指定账号；点击 **退出当前** 仅清空活跃凭据 |
