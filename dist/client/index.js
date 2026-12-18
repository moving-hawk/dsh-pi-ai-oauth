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
      var PRIMARY_KEY = "llm-pi-ai/openai-codex";
      var POLL_INTERVAL_MS = 800;
      var TEXT = {
        sectionTitle: ["OAuth \u767B\u5F55", "OAuth sign-in"],
        sectionDescription: [
          "\u7BA1\u7406\u5185\u7F6E llm-pi-ai \u63D0\u4F9B\u5546\u7684 OAuth \u767B\u5F55\u4E0E\u51ED\u636E\u72B6\u6001\u3002",
          "Manage OAuth sign-in and credential status for built-in llm-pi-ai providers."
        ],
        modelsHint: [
          "\u767B\u5F55\u5B8C\u6210\u540E\uFF0C\u524D\u5F80 Settings \u2192 Models \u6DFB\u52A0\u5185\u7F6E openai-codex \u63D0\u4F9B\u5546\uFF0C\u5373\u53EF\u5728\u5BF9\u8BDD\u4E2D\u9009\u7528\u6A21\u578B\u3002",
          "After signing in, go to Settings \u2192 Models and add the built-in openai-codex provider to use its models in chats."
        ],
        loading: ["\u6B63\u5728\u52A0\u8F7D\u767B\u5F55\u72B6\u6001\u2026", "Loading sign-in status\u2026"],
        loadFailed: ["\u52A0\u8F7D\u5931\u8D25", "Failed to load"],
        retry: ["\u91CD\u8BD5", "Retry"],
        noFlows: ["\u672A\u53D1\u73B0\u53EF\u7528\u7684 llm-pi-ai \u767B\u5F55\u6D41\u3002", "No llm-pi-ai sign-in flows are available."],
        otherProviders: ["\u5176\u4ED6\u63D0\u4F9B\u5546", "Other providers"],
        signedIn: ["\u5DF2\u767B\u5F55", "Signed in"],
        signedOut: ["\u672A\u767B\u5F55", "Not signed in"],
        email: ["\u90AE\u7BB1", "Email"],
        planType: ["\u8BA2\u9605\u7C7B\u578B", "Plan"],
        accountId: ["\u8D26\u53F7 ID", "Account ID"],
        expiresAt: ["\u8FC7\u671F\u65F6\u95F4", "Expires at"],
        login: ["\u767B\u5F55", "Sign in"],
        logout: ["\u9000\u51FA\u5F53\u524D", "Sign out current"],
        addAccount: ["\u6DFB\u52A0\u8D26\u53F7", "Add account"],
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
        failed: ["\u767B\u5F55\u5931\u8D25", "Sign-in failed"],
        authorizedFeedback: [
          "\u767B\u5F55\u6210\u529F\uFF0C\u51ED\u636E\u5DF2\u4FDD\u5B58\u3002\u524D\u5F80 Settings \u2192 Models \u6DFB\u52A0\u5185\u7F6E openai-codex \u63D0\u4F9B\u5546\uFF0C\u5373\u53EF\u5728\u5BF9\u8BDD\u4E2D\u9009\u7528\u6A21\u578B\u3002",
          "Signed in \u2014 credentials saved. Go to Settings \u2192 Models and add the built-in openai-codex provider to use its models in chats."
        ],
        cancelledFeedback: ["\u5DF2\u53D6\u6D88\u672C\u6B21\u767B\u5F55", "Sign-in cancelled."],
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
            dateStyle: "medium",
            timeStyle: "short"
          }).format(date);
        } catch {
          return date.toLocaleString();
        }
      }
      var styles = {
        section: {
          display: "flex",
          flexDirection: "column",
          gap: 16,
          padding: "8px 0",
          color: "var(--dsw-alias-label-primary, #1f2328)",
          fontSize: 13,
          lineHeight: "22px"
        },
        header: { display: "flex", flexDirection: "column", gap: 4 },
        title: { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: "26px" },
        description: { margin: 0, color: "var(--dsw-alias-label-tertiary, #6b7280)" },
        card: {
          display: "flex",
          flexDirection: "column",
          gap: 12,
          padding: "14px 16px",
          border: "0.5px solid var(--dsw-alias-settings-card-stroke, rgba(128,128,128,0.35))",
          borderRadius: "var(--dsw-radius-xl, 14px)",
          background: "var(--dsw-alias-settings-card-fill, transparent)"
        },
        cardHeader: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" },
        nameBlock: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 },
        name: { fontSize: 14, fontWeight: 600 },
        key: {
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
          fontSize: 11,
          color: "var(--dsw-alias-label-tertiary, #6b7280)",
          wordBreak: "break-all"
        },
        meta: {
          display: "flex",
          flexDirection: "column",
          gap: 2,
          flexWrap: "wrap",
          color: "var(--dsw-alias-label-secondary, #4b5563)",
          fontSize: 12
        },
        statusRow: { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" },
        statusLabel: { fontWeight: 500 },
        notice: { color: "var(--dsw-alias-label-secondary, #4b5563)" },
        badgeRow: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" },
        planBadge: {
          flex: "none",
          padding: "1px 8px",
          borderRadius: 999,
          fontSize: 12,
          fontWeight: 600,
          letterSpacing: "0.02em",
          whiteSpace: "nowrap",
          border: "0.5px solid currentColor",
          color: "var(--dsw-alias-state-business-primary, #2f6fed)"
        },
        waiting: { color: "var(--dsw-alias-label-tertiary, #6b7280)" },
        feedback: {
          padding: "6px 10px",
          borderRadius: "var(--dsw-radius-md, 8px)",
          fontSize: 12,
          border: "0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25))",
          background: "var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.08))"
        },
        guide: { margin: 0, color: "var(--dsw-alias-label-secondary, #4b5563)", fontSize: 12, lineHeight: "18px" },
        expired: { color: "var(--dsw-alias-state-warning, #b26a00)" },
        field: { display: "flex", flexDirection: "column", gap: 6 },
        label: { fontWeight: 500 },
        inputRow: { display: "flex", gap: 8, alignItems: "stretch" },
        input: {
          boxSizing: "border-box",
          flex: 1,
          minWidth: 0,
          height: 34,
          padding: "0 10px",
          border: "0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.45))",
          borderRadius: "var(--dsw-radius-md, 8px)",
          background: "transparent",
          color: "inherit",
          font: "inherit",
          fontSize: 13
        },
        mono: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
        inlineMono: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", wordBreak: "break-all" },
        button: {
          boxSizing: "border-box",
          height: 34,
          padding: "0 12px",
          flex: "none",
          border: "0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.45))",
          borderRadius: "var(--dsw-radius-md, 8px)",
          background: "transparent",
          color: "inherit",
          font: "inherit",
          fontSize: 13,
          cursor: "pointer"
        },
        primaryButton: {
          boxSizing: "border-box",
          height: 34,
          padding: "0 14px",
          flex: "none",
          fontWeight: 500,
          border: "0.5px solid transparent",
          borderRadius: "var(--dsw-radius-md, 8px)",
          background: "var(--dsw-alias-button-primary-fill, #2f6fed)",
          color: "var(--dsw-alias-label-primary-foreground, #ffffff)",
          font: "inherit",
          fontSize: 13,
          cursor: "pointer"
        },
        cardActions: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" },
        options: { display: "flex", flexDirection: "column", gap: 8 },
        accountSection: { display: "flex", flexDirection: "column", gap: 8 },
        accountHeading: { fontWeight: 500 },
        accountList: { display: "flex", flexDirection: "column", gap: 8 },
        accountRow: {
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          padding: "8px 10px",
          border: "0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25))",
          borderRadius: "var(--dsw-radius-md, 8px)"
        },
        accountInfo: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: "1 1 180px" },
        accountTitle: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
        accountActions: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" },
        optionButton: {
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-start",
          gap: 2,
          padding: "8px 12px",
          textAlign: "left",
          border: "0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.45))",
          borderRadius: "var(--dsw-radius-md, 8px)",
          background: "transparent",
          color: "inherit",
          font: "inherit",
          fontSize: 13,
          cursor: "pointer"
        },
        optionLabel: { fontWeight: 500 },
        optionDescription: { color: "var(--dsw-alias-label-tertiary, #6b7280)", fontSize: 12 },
        error: { color: "var(--dsw-alias-state-danger, #c62828)", fontSize: 12 },
        badge: {
          flex: "none",
          padding: "1px 8px",
          borderRadius: 999,
          fontSize: 12,
          border: "0.5px solid currentColor",
          whiteSpace: "nowrap"
        },
        details: {
          border: "0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25))",
          borderRadius: "var(--dsw-radius-xl, 14px)",
          padding: "10px 14px"
        },
        summary: { cursor: "pointer", fontWeight: 500 },
        otherList: { display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }
      };
      function badgeStyle(configured) {
        return configured ? { ...styles.badge, color: "var(--dsw-alias-state-business-primary, #2f6fed)" } : { ...styles.badge, color: "var(--dsw-alias-label-tertiary, #6b7280)" };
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
        return /* @__PURE__ */ React2.createElement("div", { style: styles.field }, /* @__PURE__ */ React2.createElement("span", { style: styles.label }, label), /* @__PURE__ */ React2.createElement("div", { style: styles.inputRow }, /* @__PURE__ */ React2.createElement(
          "input",
          {
            readOnly: true,
            value,
            "aria-label": label,
            style: mono ? { ...styles.input, ...styles.mono } : styles.input,
            onFocus: (event) => {
              event.currentTarget.select();
            }
          }
        ), /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            style: styles.button,
            onClick: () => {
              void copy();
            }
          },
          copied ? tr("copied") : tr("copy")
        )), failed && /* @__PURE__ */ React2.createElement("span", { role: "alert", style: styles.error }, tr("copyFailed")));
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
        const expired = expiresAt !== void 0 && expiresAt < Date.now();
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
        const primaryButtonStyle = (disabledButton) => ({
          ...styles.primaryButton,
          opacity: disabledButton ? 0.55 : 1
        });
        return /* @__PURE__ */ React2.createElement("div", { style: styles.card, "data-flow-key": flow.key, "data-attempt-status": attempt.status }, /* @__PURE__ */ React2.createElement("div", { style: styles.cardHeader }, /* @__PURE__ */ React2.createElement("div", { style: styles.nameBlock }, /* @__PURE__ */ React2.createElement("span", { style: styles.name }, flow.label), /* @__PURE__ */ React2.createElement("span", { style: styles.key }, flow.key)), /* @__PURE__ */ React2.createElement("div", { style: styles.badgeRow }, configured && planType !== void 0 && /* @__PURE__ */ React2.createElement("span", { style: styles.planBadge, title: `${tr("planType")}: ${planType.toUpperCase()}` }, planType.toUpperCase()), /* @__PURE__ */ React2.createElement("span", { style: badgeStyle(configured), role: "status" }, configured ? tr("signedIn") : tr("signedOut")))), configured && (email !== void 0 || flow.credentialStatus.accountId !== void 0 || flow.credentialStatus.expiresAt !== void 0) && /* @__PURE__ */ React2.createElement("div", { style: styles.meta }, email !== void 0 && /* @__PURE__ */ React2.createElement("span", null, tr("email"), ": ", /* @__PURE__ */ React2.createElement("code", { style: styles.inlineMono }, email)), flow.credentialStatus.accountId !== void 0 && /* @__PURE__ */ React2.createElement("span", null, tr("accountId"), ": ", /* @__PURE__ */ React2.createElement("code", { style: styles.inlineMono }, flow.credentialStatus.accountId)), expiresAt !== void 0 && /* @__PURE__ */ React2.createElement("span", null, tr("expiresAt"), ": ", formatExpires(expiresAt), expired && /* @__PURE__ */ React2.createElement(React2.Fragment, null, " ", /* @__PURE__ */ React2.createElement("span", { style: styles.expired }, tr("expiredRefresh"))))), running && /* @__PURE__ */ React2.createElement("div", { style: styles.statusRow, role: "status" }, /* @__PURE__ */ React2.createElement("span", { style: styles.statusLabel }, tr("running")), attempt.notice?.message !== void 0 && attempt.notice.message !== "" && /* @__PURE__ */ React2.createElement("span", { style: styles.notice }, attempt.notice.message)), attempt.status === "authorized" && /* @__PURE__ */ React2.createElement(
          "div",
          {
            role: "status",
            style: { ...styles.feedback, color: "var(--dsw-alias-state-business-primary, #2f6fed)" }
          },
          tr("authorizedFeedback")
        ), attempt.status === "cancelled" && /* @__PURE__ */ React2.createElement("div", { role: "status", style: styles.feedback }, tr("cancelledFeedback")), attempt.status === "error" && attempt.error !== void 0 && /* @__PURE__ */ React2.createElement("div", { role: "alert", style: styles.error }, attempt.error), localError !== null && /* @__PURE__ */ React2.createElement("div", { role: "alert", style: styles.error }, localError), running && pending?.kind === "select" && /* @__PURE__ */ React2.createElement("div", { style: styles.field, role: "group", "aria-label": pending.message || tr("chooseMethod") }, /* @__PURE__ */ React2.createElement("span", { style: styles.label }, pending.message || tr("chooseMethod")), /* @__PURE__ */ React2.createElement("div", { style: styles.options }, pending.options?.map((option) => /* @__PURE__ */ React2.createElement(
          "button",
          {
            key: option.id,
            type: "button",
            disabled,
            style: { ...styles.optionButton, opacity: disabled ? 0.55 : 1 },
            onClick: () => {
              void run(async () => {
                await submitPrompt(flow.key, pending.id, option.id);
              });
            }
          },
          /* @__PURE__ */ React2.createElement("span", { style: styles.optionLabel }, option.label),
          option.description !== void 0 && /* @__PURE__ */ React2.createElement("span", { style: styles.optionDescription }, option.description)
        )))), running && attempt.notice?.url !== void 0 && attempt.notice.code === void 0 && /* @__PURE__ */ React2.createElement("p", { style: styles.guide }, tr("browserGuide")), running && attempt.notice?.url !== void 0 && /* @__PURE__ */ React2.createElement(Copyable, { value: attempt.notice.url, label: tr("authorizationLink") }), running && attempt.notice?.code !== void 0 && /* @__PURE__ */ React2.createElement(Copyable, { value: attempt.notice.code, label: tr("deviceCode"), mono: true }), running && pending !== void 0 && pending.kind !== "select" && /* @__PURE__ */ React2.createElement(
          "form",
          {
            style: styles.field,
            onSubmit: (event) => {
              event.preventDefault();
              if (busy || input.trim() === "") return;
              const value = input;
              void run(async () => {
                await submitPrompt(flow.key, pending.id, value);
              });
            }
          },
          /* @__PURE__ */ React2.createElement("label", { style: styles.label, htmlFor: inputId }, pending.message || tr("pasteLabel")),
          /* @__PURE__ */ React2.createElement("div", { style: styles.inputRow }, /* @__PURE__ */ React2.createElement(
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
              style: styles.input
            }
          ), /* @__PURE__ */ React2.createElement(
            "button",
            {
              type: "submit",
              disabled: busy || input.trim() === "",
              style: primaryButtonStyle(busy || input.trim() === "")
            },
            tr("submit")
          ))
        ), running && pending === void 0 && /* @__PURE__ */ React2.createElement("span", { style: styles.waiting, role: "status" }, tr("waiting")), otherSession && /* @__PURE__ */ React2.createElement("div", { role: "status", style: styles.feedback }, tr("otherSessionInFlight")), flow.accounts.length > 0 && /* @__PURE__ */ React2.createElement("div", { style: styles.accountSection, role: "group", "aria-label": tr("savedAccounts") }, /* @__PURE__ */ React2.createElement("span", { style: styles.accountHeading }, tr("savedAccounts"), " (", flow.accounts.length, ")"), /* @__PURE__ */ React2.createElement("div", { style: styles.accountList }, flow.accounts.map((account) => {
          const label = account.email ?? account.accountId ?? account.slotId;
          const accountExpired = account.expiresAt !== void 0 && account.expiresAt < Date.now();
          const switchDisabled = accountControlsDisabled || account.active;
          const confirming = confirmingRemove === account.slotId;
          return /* @__PURE__ */ React2.createElement(
            "div",
            {
              key: account.slotId,
              style: styles.accountRow,
              "data-slot-id": account.slotId,
              "data-active": account.active ? "true" : "false"
            },
            /* @__PURE__ */ React2.createElement("div", { style: styles.accountInfo }, /* @__PURE__ */ React2.createElement("div", { style: styles.accountTitle }, /* @__PURE__ */ React2.createElement("code", { style: styles.inlineMono }, label), account.planType !== void 0 && /* @__PURE__ */ React2.createElement("span", { style: styles.planBadge, title: `${tr("planType")}: ${account.planType.toUpperCase()}` }, account.planType.toUpperCase()), account.active && /* @__PURE__ */ React2.createElement("span", { style: { ...styles.badge, color: "var(--dsw-alias-state-business-primary, #2f6fed)" }, role: "status" }, tr("currentAccount"))), /* @__PURE__ */ React2.createElement("div", { style: styles.meta }, account.email !== void 0 && account.accountId !== void 0 && /* @__PURE__ */ React2.createElement("span", null, tr("accountId"), ": ", /* @__PURE__ */ React2.createElement("code", { style: styles.inlineMono }, account.accountId)), account.expiresAt !== void 0 && /* @__PURE__ */ React2.createElement("span", null, tr("expiresAt"), ": ", formatExpires(account.expiresAt), accountExpired && /* @__PURE__ */ React2.createElement(React2.Fragment, null, " ", /* @__PURE__ */ React2.createElement("span", { style: styles.expired }, tr("expiredRefresh")))))),
            /* @__PURE__ */ React2.createElement("div", { style: styles.accountActions }, /* @__PURE__ */ React2.createElement(
              "button",
              {
                type: "button",
                disabled: switchDisabled,
                style: { ...styles.button, height: 30, padding: "0 10px", fontSize: 12, opacity: switchDisabled ? 0.55 : 1 },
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
                disabled: accountControlsDisabled,
                style: {
                  ...styles.button,
                  height: 30,
                  padding: "0 10px",
                  fontSize: 12,
                  color: "var(--dsw-alias-state-danger, #c62828)",
                  opacity: accountControlsDisabled ? 0.55 : 1
                },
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
                disabled: busy,
                style: { ...styles.button, height: 30, padding: "0 10px", fontSize: 12, opacity: busy ? 0.55 : 1 },
                onClick: () => {
                  setConfirmingRemove(null);
                }
              },
              tr("cancel")
            )) : /* @__PURE__ */ React2.createElement(
              "button",
              {
                type: "button",
                disabled: accountControlsDisabled,
                style: { ...styles.button, height: 30, padding: "0 10px", fontSize: 12, opacity: accountControlsDisabled ? 0.55 : 1 },
                onClick: () => {
                  setConfirmingRemove(account.slotId);
                }
              },
              tr("removeAccount")
            ))
          );
        })), mutationBlocked && /* @__PURE__ */ React2.createElement("div", { role: "status", style: styles.feedback }, tr("mutationBlocked"))), /* @__PURE__ */ React2.createElement("div", { style: styles.cardActions }, running ? /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            disabled,
            style: { ...styles.button, opacity: disabled ? 0.55 : 1 },
            onClick: () => {
              void run(async () => {
                await cancelFlow(flow.key);
              });
            }
          },
          tr("cancel")
        ) : configured ? /* @__PURE__ */ React2.createElement(React2.Fragment, null, /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            disabled: loginDisabled,
            style: primaryButtonStyle(loginDisabled),
            onClick: () => {
              void run(async () => {
                await beginFlow(flow.key);
              });
            }
          },
          tr("addAccount")
        ), /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            disabled: logoutDisabled,
            style: { ...styles.button, opacity: logoutDisabled ? 0.55 : 1 },
            onClick: () => {
              void run(async () => {
                await logoutFlow(flow.key);
              });
            }
          },
          tr("logout")
        )) : /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            disabled: loginDisabled,
            style: primaryButtonStyle(loginDisabled),
            onClick: () => {
              void run(async () => {
                await beginFlow(flow.key);
              });
            }
          },
          tr("login")
        )));
      }
      function OAuthSection() {
        const [flows, setFlows] = React2.useState([]);
        const [loading, setLoading] = React2.useState(true);
        const [error, setError] = React2.useState(null);
        const alive = React2.useRef(true);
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
        const primary = flows.find((flow) => flow.key === PRIMARY_KEY);
        const others = flows.filter((flow) => flow.key !== PRIMARY_KEY);
        return /* @__PURE__ */ React2.createElement("section", { style: styles.section, "aria-label": tr("sectionTitle") }, /* @__PURE__ */ React2.createElement("header", { style: styles.header }, /* @__PURE__ */ React2.createElement("h2", { style: styles.title }, tr("sectionTitle")), /* @__PURE__ */ React2.createElement("p", { style: styles.description }, tr("sectionDescription")), /* @__PURE__ */ React2.createElement("p", { style: styles.description }, tr("modelsHint"))), error !== null && /* @__PURE__ */ React2.createElement("div", { role: "alert", style: styles.error }, tr("loadFailed"), ": ", error, " ", /* @__PURE__ */ React2.createElement(
          "button",
          {
            type: "button",
            style: { ...styles.button, height: 28, padding: "0 10px", fontSize: 12 },
            onClick: () => {
              void refresh();
            }
          },
          tr("retry")
        )), loading && flows.length === 0 && error === null && /* @__PURE__ */ React2.createElement("span", { role: "status", style: styles.waiting }, tr("loading")), primary !== void 0 && /* @__PURE__ */ React2.createElement(FlowCard, { flow: primary, onChanged: refresh }), others.length > 0 && /* @__PURE__ */ React2.createElement("details", { style: styles.details }, /* @__PURE__ */ React2.createElement("summary", { style: styles.summary }, tr("otherProviders"), " (", others.length, ")"), /* @__PURE__ */ React2.createElement("div", { style: styles.otherList }, others.map((flow) => /* @__PURE__ */ React2.createElement(FlowCard, { key: flow.key, flow, onChanged: refresh })))), !loading && error === null && flows.length === 0 && /* @__PURE__ */ React2.createElement("span", { style: styles.waiting }, tr("noFlows")));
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
