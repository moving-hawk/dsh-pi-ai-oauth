window.__ModuleLoader__.load({
  id: '@moving-hawk/dsh-pi-ai-oauth',
  factory(require) {
    "use strict";
    var __dshPiAiOAuth = (() => {
      var __create = Object.create;
      var __defProp = Object.defineProperty;
      var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
      var __getOwnPropNames = Object.getOwnPropertyNames;
      var __getProtoOf = Object.getPrototypeOf;
      var __hasOwnProp = Object.prototype.hasOwnProperty;
      var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
        get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
      }) : x)(function(x) {
        if (typeof require !== "undefined") return require.apply(this, arguments);
        throw Error('Dynamic require of "' + x + '" is not supported');
      });
      var __export = (target, all) => {
        for (var name in all)
          __defProp(target, name, { get: all[name], enumerable: true });
      };
      var __copyProps = (to, from, except, desc) => {
        if (from && typeof from === "object" || typeof from === "function") {
          for (let key of __getOwnPropNames(from))
            if (!__hasOwnProp.call(to, key) && key !== except)
              __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
        }
        return to;
      };
      var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
        // If the importer is in node compatibility mode or this is not an ESM
        // file that has been converted to a CommonJS file using a Babel-
        // compatible transform (i.e. "__esModule" has not been set), then set
        // "default" to the CommonJS "module.exports" for node compatibility.
        isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
        mod
      ));
      var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

      // src/client/index.ts
      var index_exports = {};
      __export(index_exports, {
        apply: () => apply,
        inject: () => inject
      });

      // src/client/OAuthIcon.tsx
      var React = __toESM(__require("react"), 1);
      function OAuthIcon({ size }) {
        return /* @__PURE__ */ React.createElement(
          "svg",
          {
            width: size,
            height: size,
            viewBox: "0 0 16 16",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 1.3,
            strokeLinecap: "round",
            strokeLinejoin: "round",
            "aria-hidden": "true"
          },
          /* @__PURE__ */ React.createElement("circle", { cx: "11.25", cy: "4.75", r: "2.75" }),
          /* @__PURE__ */ React.createElement("path", { d: "M9.25 6.75 2.75 13.25" }),
          /* @__PURE__ */ React.createElement("path", { d: "M5.75 10.25 4.25 8.75" }),
          /* @__PURE__ */ React.createElement("path", { d: "M3.75 12.25 2.25 10.75" })
        );
      }

      // src/client/OAuthSection.tsx
      var React2 = __toESM(__require("react"), 1);

      // src/client/api.ts
      var API_BASE = "/api/pi-ai-oauth";
      function isRecord(value) {
        return typeof value === "object" && value !== null && !Array.isArray(value);
      }
      function apiError(message, status, code) {
        const error = new Error(message);
        error.name = "OAuthApiError";
        error.status = status;
        if (code !== void 0) error.code = code;
        return error;
      }
      async function requestJson(path, init) {
        const headers = new Headers(init.headers);
        headers.set("accept", "application/json");
        const response = await fetch(`${API_BASE}${path}`, {
          credentials: "same-origin",
          cache: "no-store",
          ...init,
          headers
        });
        const text = await response.text();
        let payload;
        if (text !== "") {
          try {
            payload = JSON.parse(text);
          } catch {
            payload = void 0;
          }
        }
        if (!response.ok) {
          const message = isRecord(payload) && typeof payload.error === "string" && payload.error !== "" ? payload.error : `Request failed with status ${response.status}`;
          const code = isRecord(payload) && typeof payload.code === "string" ? payload.code : void 0;
          throw apiError(message, response.status, code);
        }
        return payload;
      }
      function postJson(path, body) {
        return requestJson(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        });
      }
      async function fetchFlows() {
        const response = await requestJson("/flows", { method: "GET" });
        return response.flows;
      }
      function beginFlow(key, method) {
        const body = method === void 0 ? { key } : { key, method };
        return postJson("/begin", body);
      }
      async function submitPrompt(key, promptId, value) {
        const body = { key, promptId, value };
        await postJson("/prompt", body);
      }
      async function cancelFlow(key) {
        const body = { key };
        await postJson("/cancel", body);
      }
      async function logoutFlow(key) {
        const body = { key };
        await postJson("/logout", body);
      }
      async function switchAccount(key, slotId) {
        const body = { key, slotId };
        await postJson("/accounts/switch", body);
      }
      async function removeAccount(key, slotId) {
        const body = { key, slotId };
        await postJson("/accounts/remove", body);
      }

      // src/client/flow-state.ts
      function isLoginBlockedByOtherSession(flow) {
        return flow.inFlight && flow.attempt.status !== "running";
      }
      function isAccountMutationBlocked(flow) {
        return flow.inFlight || flow.attempt.status === "running" || flow.switching;
      }
      function shouldPollFlows(flows) {
        return flows.some((flow) => flow.attempt.status === "running" || flow.inFlight || flow.switching);
      }

      // src/client/OAuthSection.tsx
      var POLL_INTERVAL_MS = 800;
      var MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      var TEXT = {
        sectionTitle: ["OAuth \u767B\u5F55", "OAuth sign-in"],
        sectionDescription: [
          "\u7BA1\u7406\u5185\u7F6E llm-pi-ai \u63D0\u4F9B\u5546\u7684 OAuth \u767B\u5F55\u4E0E\u5DF2\u4FDD\u5B58\u8D26\u53F7\uFF1B\u767B\u5F55\u540E\u524D\u5F80 Settings \u2192 Models \u6DFB\u52A0 openai-codex \u63D0\u4F9B\u5546\u5373\u53EF\u5728\u5BF9\u8BDD\u4E2D\u9009\u7528\u6A21\u578B\u3002",
          "Manage OAuth sign-in and saved accounts for built-in llm-pi-ai providers. After signing in, add the openai-codex provider in Settings \u2192 Models to use its models in chats."
        ],
        loading: ["\u6B63\u5728\u52A0\u8F7D\u767B\u5F55\u72B6\u6001\u2026", "Loading sign-in status\u2026"],
        loadFailed: ["\u52A0\u8F7D\u5931\u8D25", "Failed to load"],
        retry: ["\u91CD\u8BD5", "Retry"],
        noFlows: ["\u672A\u53D1\u73B0\u53EF\u7528\u7684 llm-pi-ai \u767B\u5F55\u6D41\u3002", "No llm-pi-ai sign-in flows are available."],
        emptyState: [
          "\u8FD8\u6CA1\u6709\u5DF2\u6DFB\u52A0\u7684 OAuth \u8D26\u53F7\u3002\u70B9\u51FB\u4E0B\u65B9\u300C\u6DFB\u52A0 OAuth \u63D0\u4F9B\u5546\u300D\u5F00\u59CB\u767B\u5F55\u3002",
          "No OAuth accounts added yet. Use \u201CAdd OAuth provider\u201D below to sign in."
        ],
        signedIn: ["\u5DF2\u767B\u5F55", "Signed in"],
        signedOut: ["\u672A\u767B\u5F55", "Not signed in"],
        planType: ["\u8BA2\u9605\u7C7B\u578B", "Plan"],
        validUntil: ["\u6709\u6548\u81F3", "Valid until"],
        login: ["\u767B\u5F55", "Sign in"],
        logout: ["\u9000\u51FA\u5F53\u524D", "Sign out current"],
        addAccount: ["\u6DFB\u52A0\u8D26\u53F7", "Add account"],
        addProvider: ["\u6DFB\u52A0 OAuth \u63D0\u4F9B\u5546", "Add OAuth provider"],
        chooseProvider: ["\u9009\u62E9\u8981\u767B\u5F55\u7684\u63D0\u4F9B\u5546", "Choose a provider to sign in"],
        savedAccounts: ["\u5DF2\u4FDD\u5B58\u8D26\u53F7", "Saved accounts"],
        currentAccount: ["\u5F53\u524D\u4F7F\u7528", "Current"],
        switchAccount: ["\u5207\u6362", "Switch"],
        removeAccount: ["\u5220\u9664", "Remove"],
        confirmRemove: ["\u786E\u8BA4\u5220\u9664", "Confirm remove"],
        mutationBlocked: [
          "\u6388\u6743\u6216\u5207\u6362\u8FDB\u884C\u4E2D\uFF0C\u6682\u65F6\u7981\u6B62\u64CD\u4F5C",
          "Authorization or switching is in progress \u2014 account actions are temporarily disabled."
        ],
        cancel: ["\u53D6\u6D88", "Cancel"],
        submit: ["\u63D0\u4EA4", "Submit"],
        running: ["\u767B\u5F55\u4E2D\u2026", "Signing in\u2026"],
        authorizedFeedback: ["\u767B\u5F55\u6210\u529F\uFF0C\u51ED\u636E\u5DF2\u4FDD\u5B58\u3002", "Signed in \u2014 credentials saved."],
        cancelledFeedback: ["\u5DF2\u53D6\u6D88\u672C\u6B21\u767B\u5F55", "Sign in cancelled."],
        waiting: ["\u7B49\u5F85\u6388\u6743\u5B8C\u6210\u2026", "Waiting for authorization\u2026"],
        authorizationLink: ["\u6388\u6743\u94FE\u63A5", "Authorization link"],
        browserGuide: [
          "\u672C\u9875\u9762\u4E0D\u4F1A\u81EA\u52A8\u6253\u5F00\u6D4F\u89C8\u5668\uFF0C\u8BF7\u590D\u5236\u4E0B\u65B9\u94FE\u63A5\u5230\u6D4F\u89C8\u5668\u5B8C\u6210\u6388\u6743\uFF1B\u82E5\u672A\u81EA\u52A8\u56DE\u8C03\uFF0C\u8BF7\u5C06\u8DF3\u8F6C\u540E\u7684\u56DE\u8C03 URL \u7C98\u8D34\u5230\u4E0B\u65B9\u8F93\u5165\u6846\u3002",
          "This page will not open a browser automatically. Copy the link below into your browser to complete authorization; if the callback does not complete automatically, paste the redirected callback URL into the input below."
        ],
        deviceCode: ["\u8BBE\u5907\u7801", "Device code"],
        expiredRefresh: [
          "\uFF08\u5DF2\u8FC7\u671F\uFF0C\u4F7F\u7528\u65F6\u5C06\u81EA\u52A8\u5237\u65B0\uFF09",
          "(expired \u2014 it will refresh automatically when used)"
        ],
        otherSessionInFlight: ["\u5176\u4ED6\u4F1A\u8BDD\u6B63\u5728\u8FDB\u884C\u6388\u6743", "Another session is authorizing."],
        copy: ["\u590D\u5236", "Copy"],
        copied: ["\u5DF2\u590D\u5236", "Copied"],
        copyFailed: ["\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u624B\u52A8\u9009\u62E9\u6587\u672C\u5E76\u590D\u5236\u3002", "Copy failed \u2014 select the text and copy it manually."],
        pasteLabel: ["\u7C98\u8D34\u56DE\u8C03 URL \u6216\u6388\u6743\u7801", "Paste the callback URL or authorization code"],
        chooseMethod: ["\u9009\u62E9\u767B\u5F55\u65B9\u5F0F", "Choose a sign-in method"],
        submitFailed: ["\u64CD\u4F5C\u5931\u8D25", "Action failed"]
      };
      function isChinese() {
        if (typeof document === "undefined") return false;
        const language = document.documentElement.lang || (typeof navigator === "undefined" ? "" : navigator.language) || "";
        return language.toLowerCase().startsWith("zh");
      }
      function tr(key) {
        const pair = TEXT[key];
        return isChinese() ? pair[0] : pair[1];
      }
      function sectionLabel() {
        return tr("sectionTitle");
      }
      function failureMessage(error) {
        if (error instanceof Error && error.message.trim() !== "") return error.message;
        if (typeof error === "string" && error.trim() !== "") return error;
        return tr("submitFailed");
      }
      function formatExpires(ms) {
        const date = new Date(ms);
        if (Number.isNaN(date.getTime())) return String(ms);
        try {
          return new Intl.DateTimeFormat(isChinese() ? "zh-CN" : "en", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false
          }).format(date);
        } catch {
          return date.toLocaleString();
        }
      }
      function shortId(value) {
        return value.length > 8 ? `${value.slice(0, 8)}\u2026` : value;
      }
      function isFlowVisible(flow) {
        return flow.accounts.length > 0 || flow.attempt.status === "running" || flow.inFlight || flow.attempt.status === "error";
      }
      var CSS = `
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
      flex-wrap: wrap;
      min-height: 28px;
    }
    .dsh-oauth-identity {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 2px 8px;
      min-width: 0;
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
    .dsh-oauth-status-group {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .dsh-oauth-status {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      line-height: 18px;
      color: var(--dsw-alias-label-tertiary, #6b7280);
    }
    .dsh-oauth-status[data-state='on'] { color: var(--dsw-alias-state-success-primary, #22c55e); }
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
    .dsh-oauth-accounts { display: flex; flex-direction: column; gap: 4px; }
    .dsh-oauth-accounts-heading {
      font-size: 12px;
      line-height: 18px;
      font-weight: 500;
      color: var(--dsw-alias-label-tertiary, #6b7280);
    }
    .dsh-oauth-account-list { display: flex; flex-direction: column; }
    .dsh-oauth-account {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      flex-wrap: wrap;
      padding: 8px 0;
      border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
    }
    .dsh-oauth-account:first-child { border-top: none; }
    .dsh-oauth-account-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 1 1 180px;
      min-width: 0;
    }
    .dsh-oauth-account-main {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .dsh-oauth-account-name {
      font-size: 13px;
      line-height: 20px;
      font-weight: 500;
      color: var(--dsw-alias-label-primary, #1f2328);
      overflow-wrap: anywhere;
    }
    .dsh-oauth-account-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 2px 6px;
      font-size: 12px;
      line-height: 18px;
      color: var(--dsw-alias-label-tertiary, #6b7280);
    }
    .dsh-oauth-expired { color: var(--dsw-alias-state-warn-label, #b26a00); }
    .dsh-oauth-sep { color: var(--dsw-alias-label-tertiary, #6b7280); }
    .dsh-oauth-tail {
      font-family: ${MONO_FONT};
      font-size: 11px;
      line-height: 16px;
      color: var(--dsw-alias-label-tertiary, #6b7280);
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
      text-decoration: underline;
      text-underline-offset: 2px;
      cursor: pointer;
    }
    @media (hover: hover) {
      .dsh-oauth-text-action:hover:not(:disabled) { color: var(--dsw-alias-label-primary, #1f2328); }
    }
    .dsh-oauth-add {
      box-sizing: border-box;
      display: inline-flex;
      flex: 1 1 0;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-width: 180px;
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
    .dsh-oauth-actions { display: flex; justify-content: flex-end; }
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
    .dsh-oauth-add-block { display: flex; }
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
    `;
      function PlanTag({ planType }) {
        const upper = planType.toUpperCase();
        return /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-tag", title: `${tr("planType")}: ${upper}` }, upper);
      }
      function AccountMeta({ expiresAt, accountId, showAccountId }) {
        const showId = showAccountId && accountId !== void 0 && accountId !== "";
        if (expiresAt === void 0 && !showId) return null;
        const expired = expiresAt !== void 0 && expiresAt < Date.now();
        return /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-account-meta" }, expiresAt !== void 0 && /* @__PURE__ */ React2.createElement("span", null, tr("validUntil"), " ", formatExpires(expiresAt), expired && /* @__PURE__ */ React2.createElement(React2.Fragment, null, " ", /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-expired" }, tr("expiredRefresh")))), expiresAt !== void 0 && showId && /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-sep", "aria-hidden": "true" }, "\xB7"), showId && accountId !== void 0 && /* @__PURE__ */ React2.createElement("code", { className: "dsh-oauth-tail", title: accountId }, shortId(accountId)));
      }
      function AccountLine({
        label,
        mono = false,
        planType,
        active = false,
        expiresAt,
        accountId,
        showAccountId
      }) {
        return /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-account-info" }, /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-account-main" }, /* @__PURE__ */ React2.createElement("span", { className: mono ? "dsh-oauth-account-name dsh-oauth-mono" : "dsh-oauth-account-name" }, label), planType !== void 0 && /* @__PURE__ */ React2.createElement(PlanTag, { planType }), active && /* @__PURE__ */ React2.createElement(
          "span",
          {
            className: "dsh-oauth-dot",
            "data-state": "on",
            role: "img",
            "aria-label": tr("currentAccount"),
            title: tr("currentAccount")
          }
        )), /* @__PURE__ */ React2.createElement(AccountMeta, { expiresAt, accountId, showAccountId }));
      }
      function Copyable({ value, label, mono = false }) {
        const [copied, setCopied] = React2.useState(false);
        const [failed, setFailed] = React2.useState(false);
        const timer = React2.useRef(void 0);
        React2.useEffect(() => {
          setCopied(false);
          setFailed(false);
          return () => {
            if (timer.current !== void 0) {
              window.clearTimeout(timer.current);
              timer.current = void 0;
            }
          };
        }, [value]);
        const copy = async () => {
          try {
            if (typeof navigator === "undefined" || navigator.clipboard === void 0 || typeof navigator.clipboard.writeText !== "function") {
              throw new Error("clipboard unavailable");
            }
            await navigator.clipboard.writeText(value);
            setFailed(false);
            setCopied(true);
            if (timer.current !== void 0) window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => {
              setCopied(false);
              timer.current = void 0;
            }, 2e3);
          } catch {
            setCopied(false);
            setFailed(true);
          }
        };
        return /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-field" }, /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-label" }, label), /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-input-row" }, /* @__PURE__ */ React2.createElement(
          "input",
          {
            readOnly: true,
            value,
            "aria-label": label,
            className: mono ? "dsh-oauth-input dsh-oauth-mono" : "dsh-oauth-input",
            onFocus: (event) => {
              event.currentTarget.select();
            }
          }
        ), /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            className: "dsh-oauth-button",
            onClick: () => {
              void copy();
            }
          },
          copied ? tr("copied") : tr("copy")
        )), failed && /* @__PURE__ */ React2.createElement("span", { role: "alert", className: "dsh-oauth-error" }, tr("copyFailed")));
      }
      function FlowCard({ flow, onChanged }) {
        const [input, setInput] = React2.useState("");
        const [busy, setBusy] = React2.useState(false);
        const [localError, setLocalError] = React2.useState(null);
        const [confirmingRemove, setConfirmingRemove] = React2.useState(null);
        const inputId = React2.useId();
        const attempt = flow.attempt;
        const pending = attempt.pendingPrompt;
        const promptId = pending?.id;
        const running = attempt.status === "running";
        const configured = flow.credentialStatus.configured;
        const disabled = busy;
        const otherSession = isLoginBlockedByOtherSession(flow);
        const mutationBlocked = isAccountMutationBlocked(flow);
        const loginDisabled = disabled || otherSession || flow.switching;
        const logoutDisabled = disabled || flow.switching;
        const accountControlsDisabled = busy || mutationBlocked;
        const email = flow.credentialStatus.email;
        const planType = flow.credentialStatus.planType;
        const expiresAt = flow.credentialStatus.expiresAt;
        const accountId = flow.credentialStatus.accountId;
        React2.useEffect(() => {
          setInput("");
          setLocalError(null);
        }, [promptId]);
        React2.useEffect(() => {
          if (confirmingRemove !== null && !flow.accounts.some((account) => account.slotId === confirmingRemove)) {
            setConfirmingRemove(null);
          }
        }, [confirmingRemove, flow.accounts]);
        const run = async (action) => {
          setConfirmingRemove(null);
          setBusy(true);
          setLocalError(null);
          try {
            await action();
          } catch (error) {
            setLocalError(failureMessage(error));
          } finally {
            setBusy(false);
            await onChanged();
          }
        };
        return /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-card", "data-flow-key": flow.key, "data-attempt-status": attempt.status }, /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-card-header" }, /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-identity" }, /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-name" }, flow.label), /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-key", title: flow.key }, flow.key)), /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-status-group" }, /* @__PURE__ */ React2.createElement(
          "span",
          {
            className: "dsh-oauth-status",
            "data-state": configured ? "on" : "off",
            role: "status"
          },
          /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-dot", "data-state": configured ? "on" : "off", "aria-hidden": "true" }),
          configured ? tr("signedIn") : tr("signedOut")
        ), configured && !running && /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            className: "dsh-oauth-text-action",
            disabled: logoutDisabled,
            onClick: () => {
              void run(async () => {
                await logoutFlow(flow.key);
              });
            }
          },
          tr("logout")
        ))), configured && flow.accounts.length === 0 && (email !== void 0 || accountId !== void 0 || expiresAt !== void 0) && (email !== void 0 || accountId !== void 0 ? /* @__PURE__ */ React2.createElement(
          AccountLine,
          {
            label: email ?? accountId ?? "",
            mono: email === void 0,
            planType,
            expiresAt,
            accountId,
            showAccountId: email !== void 0
          }
        ) : /* @__PURE__ */ React2.createElement(AccountMeta, { expiresAt, showAccountId: false })), running && /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-status-row", role: "status" }, /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-status-label" }, tr("running")), attempt.notice?.message !== void 0 && attempt.notice.message !== "" && /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-notice" }, attempt.notice.message)), attempt.status === "authorized" && /* @__PURE__ */ React2.createElement("div", { role: "status", className: "dsh-oauth-feedback", "data-tone": "success" }, tr("authorizedFeedback")), attempt.status === "cancelled" && /* @__PURE__ */ React2.createElement("div", { role: "status", className: "dsh-oauth-feedback" }, tr("cancelledFeedback")), attempt.status === "error" && attempt.error !== void 0 && /* @__PURE__ */ React2.createElement("div", { role: "alert", className: "dsh-oauth-error" }, attempt.error), localError !== null && /* @__PURE__ */ React2.createElement("div", { role: "alert", className: "dsh-oauth-error" }, localError), running && pending?.kind === "select" && /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-field", role: "group", "aria-label": pending.message || tr("chooseMethod") }, /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-label" }, pending.message || tr("chooseMethod")), /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-options" }, pending.options?.map((option) => /* @__PURE__ */ React2.createElement(
          "button",
          {
            key: option.id,
            type: "button",
            disabled,
            className: "dsh-oauth-option",
            onClick: () => {
              void run(async () => {
                await submitPrompt(flow.key, pending.id, option.id);
              });
            }
          },
          /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-option-label" }, option.label),
          option.description !== void 0 && /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-option-description" }, option.description)
        )))), running && attempt.notice?.url !== void 0 && attempt.notice.code === void 0 && /* @__PURE__ */ React2.createElement("p", { className: "dsh-oauth-guide" }, tr("browserGuide")), running && attempt.notice?.url !== void 0 && /* @__PURE__ */ React2.createElement(Copyable, { value: attempt.notice.url, label: tr("authorizationLink") }), running && attempt.notice?.code !== void 0 && /* @__PURE__ */ React2.createElement(Copyable, { value: attempt.notice.code, label: tr("deviceCode"), mono: true }), running && pending !== void 0 && pending.kind !== "select" && /* @__PURE__ */ React2.createElement(
          "form",
          {
            className: "dsh-oauth-field",
            onSubmit: (event) => {
              event.preventDefault();
              if (busy || input.trim() === "") return;
              const value = input;
              void run(async () => {
                await submitPrompt(flow.key, pending.id, value);
              });
            }
          },
          /* @__PURE__ */ React2.createElement("label", { className: "dsh-oauth-label", htmlFor: inputId }, pending.message || tr("pasteLabel")),
          /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-input-row" }, /* @__PURE__ */ React2.createElement(
            "input",
            {
              id: inputId,
              type: pending.kind === "secret" ? "password" : "text",
              value: input,
              placeholder: pending.placeholder ?? "",
              autoComplete: "off",
              spellCheck: false,
              onChange: (event) => {
                setInput(event.target.value);
              },
              className: "dsh-oauth-input"
            }
          ), /* @__PURE__ */ React2.createElement(
            "button",
            {
              type: "submit",
              disabled: busy || input.trim() === "",
              className: "dsh-oauth-button"
            },
            tr("submit")
          ))
        ), running && pending === void 0 && /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-waiting", role: "status" }, tr("waiting")), otherSession && /* @__PURE__ */ React2.createElement("div", { role: "status", className: "dsh-oauth-feedback" }, tr("otherSessionInFlight")), flow.accounts.length > 0 && /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-accounts", role: "group", "aria-label": tr("savedAccounts") }, /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-accounts-heading" }, tr("savedAccounts"), " (", flow.accounts.length, ")"), /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-account-list" }, flow.accounts.map((account) => {
          const label = account.email ?? account.accountId ?? account.slotId;
          const confirming = confirmingRemove === account.slotId;
          return /* @__PURE__ */ React2.createElement(
            "div",
            {
              key: account.slotId,
              className: "dsh-oauth-account",
              "data-slot-id": account.slotId,
              "data-active": account.active ? "true" : "false"
            },
            /* @__PURE__ */ React2.createElement(
              AccountLine,
              {
                label,
                mono: account.email === void 0,
                planType: account.planType,
                active: account.active,
                expiresAt: account.expiresAt,
                accountId: account.accountId,
                showAccountId: account.email !== void 0
              }
            ),
            /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-account-actions" }, !account.active && /* @__PURE__ */ React2.createElement(
              "button",
              {
                type: "button",
                className: "dsh-oauth-button",
                "data-size": "sm",
                disabled: accountControlsDisabled,
                onClick: () => {
                  void run(async () => {
                    await switchAccount(flow.key, account.slotId);
                  });
                }
              },
              tr("switchAccount")
            ), confirming ? /* @__PURE__ */ React2.createElement(React2.Fragment, null, /* @__PURE__ */ React2.createElement(
              "button",
              {
                type: "button",
                className: "dsh-oauth-danger",
                disabled: accountControlsDisabled,
                onClick: () => {
                  void run(async () => {
                    await removeAccount(flow.key, account.slotId);
                  });
                }
              },
              tr("confirmRemove")
            ), /* @__PURE__ */ React2.createElement(
              "button",
              {
                type: "button",
                className: "dsh-oauth-text-action",
                disabled: busy,
                onClick: () => {
                  setConfirmingRemove(null);
                }
              },
              tr("cancel")
            )) : /* @__PURE__ */ React2.createElement(
              "button",
              {
                type: "button",
                className: "dsh-oauth-danger",
                disabled: accountControlsDisabled,
                onClick: () => {
                  setConfirmingRemove(account.slotId);
                }
              },
              tr("removeAccount")
            ))
          );
        })), mutationBlocked && /* @__PURE__ */ React2.createElement("div", { role: "status", className: "dsh-oauth-feedback" }, tr("mutationBlocked"))), /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-actions" }, running ? /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            className: "dsh-oauth-button",
            disabled,
            onClick: () => {
              void run(async () => {
                await cancelFlow(flow.key);
              });
            }
          },
          tr("cancel")
        ) : /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            className: "dsh-oauth-add",
            disabled: loginDisabled,
            onClick: () => {
              void run(async () => {
                await beginFlow(flow.key);
              });
            }
          },
          "+ ",
          configured ? tr("addAccount") : tr("login")
        )));
      }
      function OAuthSection() {
        const [flows, setFlows] = React2.useState([]);
        const [loading, setLoading] = React2.useState(true);
        const [error, setError] = React2.useState(null);
        const [pickerOpen, setPickerOpen] = React2.useState(false);
        const [addingKey, setAddingKey] = React2.useState(null);
        const [addError, setAddError] = React2.useState(null);
        const [revealKey, setRevealKey] = React2.useState(null);
        const alive = React2.useRef(true);
        const sectionRef = React2.useRef(null);
        React2.useEffect(() => {
          alive.current = true;
          return () => {
            alive.current = false;
          };
        }, []);
        const refresh = React2.useCallback(async () => {
          try {
            const next = await fetchFlows();
            if (!alive.current) return;
            setFlows(next);
            setError(null);
          } catch (reason) {
            if (!alive.current) return;
            setError(failureMessage(reason));
          } finally {
            if (alive.current) setLoading(false);
          }
        }, []);
        React2.useEffect(() => {
          void refresh();
        }, [refresh]);
        const polling = shouldPollFlows(flows);
        React2.useEffect(() => {
          if (!polling) return;
          const timer = window.setInterval(() => {
            void refresh();
          }, POLL_INTERVAL_MS);
          return () => {
            window.clearInterval(timer);
          };
        }, [polling, refresh]);
        const visibleFlows = flows.filter(isFlowVisible);
        React2.useEffect(() => {
          if (revealKey === null) return;
          if (!visibleFlows.some((flow) => flow.key === revealKey)) return;
          setRevealKey(null);
          const card = sectionRef.current?.querySelector(`[data-flow-key="${revealKey}"]`);
          card?.scrollIntoView?.({ block: "nearest" });
        }, [revealKey, visibleFlows]);
        const addProvider = async (key) => {
          setAddingKey(key);
          setAddError(null);
          try {
            await beginFlow(key);
            setPickerOpen(false);
            setRevealKey(key);
          } catch (reason) {
            setAddError(failureMessage(reason));
          } finally {
            setAddingKey(null);
            await refresh();
          }
        };
        return /* @__PURE__ */ React2.createElement("section", { ref: sectionRef, className: "dsh-oauth-section", "aria-label": tr("sectionTitle") }, /* @__PURE__ */ React2.createElement("style", null, CSS), /* @__PURE__ */ React2.createElement("header", { className: "dsh-oauth-header" }, /* @__PURE__ */ React2.createElement("h2", { className: "dsh-oauth-title" }, tr("sectionTitle")), /* @__PURE__ */ React2.createElement("p", { className: "dsh-oauth-intro" }, tr("sectionDescription"))), error !== null && /* @__PURE__ */ React2.createElement("div", { role: "alert", className: "dsh-oauth-error-row" }, /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-error" }, tr("loadFailed"), ": ", error), /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            className: "dsh-oauth-button",
            "data-size": "sm",
            onClick: () => {
              void refresh();
            }
          },
          tr("retry")
        )), loading && flows.length === 0 && error === null && /* @__PURE__ */ React2.createElement("span", { role: "status", className: "dsh-oauth-waiting" }, tr("loading")), visibleFlows.map((flow) => /* @__PURE__ */ React2.createElement(FlowCard, { key: flow.key, flow, onChanged: refresh })), !loading && error === null && flows.length > 0 && visibleFlows.length === 0 && /* @__PURE__ */ React2.createElement("p", { className: "dsh-oauth-empty" }, tr("emptyState")), !loading && error === null && flows.length === 0 && /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-waiting" }, tr("noFlows")), flows.length > 0 && /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-add-block" }, pickerOpen ? /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-picker", role: "group", "aria-label": tr("chooseProvider") }, /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-picker-head" }, /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-picker-title" }, tr("chooseProvider")), /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            className: "dsh-oauth-text-action",
            disabled: addingKey !== null,
            onClick: () => {
              setPickerOpen(false);
              setAddError(null);
            }
          },
          tr("cancel")
        )), /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-picker-list" }, flows.map((flow) => {
          const itemDisabled = addingKey !== null || flow.inFlight || flow.attempt.status === "running" || flow.switching;
          return /* @__PURE__ */ React2.createElement(
            "button",
            {
              key: flow.key,
              type: "button",
              className: "dsh-oauth-picker-item",
              disabled: itemDisabled,
              onClick: () => {
                void addProvider(flow.key);
              }
            },
            /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-picker-name" }, flow.label),
            /* @__PURE__ */ React2.createElement("span", { className: "dsh-oauth-key" }, flow.key)
          );
        })), addError !== null && /* @__PURE__ */ React2.createElement("div", { role: "alert", className: "dsh-oauth-error" }, addError)) : /* @__PURE__ */ React2.createElement("div", { className: "dsh-oauth-actions" }, /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            className: "dsh-oauth-add",
            onClick: () => {
              setAddError(null);
              setPickerOpen(true);
            }
          },
          "+ ",
          tr("addProvider")
        ))));
      }

      // src/client/index.ts
      var inject = ["slots"];
      function apply(ctx) {
        ctx.slots.inject("settings.section", () => ctx.slots.register({
          name: "settings.section",
          id: "dsh-pi-ai-oauth",
          order: 30,
          label: sectionLabel
        }, OAuthSection));
        ctx.slots.inject("settings.section.icon", () => ctx.slots.register({
          name: "settings.section.icon",
          id: "dsh-pi-ai-oauth",
          order: 30
        }, OAuthIcon));
      }
      return __toCommonJS(index_exports);
    })();
    return __dshPiAiOAuth;
  },
});
