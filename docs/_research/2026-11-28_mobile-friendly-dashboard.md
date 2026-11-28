---
title: 'Mobile-Friendly Dashboard: Driving Claude Code Sessions from a Phone'
date: 2026-11-28
tags: [dashboard, mobile, pwa, web-push, xterm, vuetify, ux, approvals, notifications, inbox]
status: complete
related:
  [
    remote-console-patterns,
    approval-request-handling,
    docker-agent-spawning-github-ux-improvements,
    devbox-management-web-and-laptop,
  ]
packages: [dashboard, hub, shared, agent]
---

# Mobile-Friendly Dashboard: Driving Claude Code Sessions from a Phone

## Summary

Today the dashboard is a desktop app that happens to load on a phone. Five problems make it unusable there.

1. **The nav drawer takes most of the screen.** It is `permanent` and open by default, so on a 390px phone it covers about two thirds of the width.
2. **Every list is a wide `VDataTable`.** The sessions list has 9 columns and the approvals list has 7.
3. **The terminal has fixed sizes that don't match the phone.** The box is a fixed 500px tall. The PTY is 120x30, but xterm fits itself to about 45 columns, and no resize message exists, so Claude Code's TUI wraps into garbage.
4. **The WebSocket loses subscriptions.** It drops `subscribe` messages sent before it connects and never re-subscribes after a reconnect. A phone waking from sleep, or a cold start from a notification, therefore shows a blank terminal.
5. **There is no PWA or background push.** The service worker only shows notifications while a tab is open, and its "open the app with `?action=`" fallback goes to a page that ignores the parameter.

**Recommendation.** Treat the phone as an **inbox and conversation client** first and a terminal second, the way Anthropic's own Remote Control does. Anthropic describes its web and mobile UI as "a window into that local session" that shows the conversation, not a terminal.

- **Shell:** bottom navigation, card lists and full-screen sheets on screens narrower than `md`.
- **Inbox:** pending approvals, sessions waiting for input, and recently finished sessions.
- **Conversation view:** built from the hook events the hub already stores, plus `UserPromptSubmit` and the `Stop` hook's `last_assistant_message`.
- **Terminal as fallback:** sized to the phone, with a keyboard-avoiding layout through `visualViewport` and a special-key bar (Esc, Shift+Tab, Tab, arrows, Ctrl+C, Enter).
- **Push:** turn the app into an installable PWA with `@vite-pwa/nuxt` (injectManifest). Add VAPID Web Push from Fastify with the `web-push` library.
  - On Android/Chrome, notifications carry Approve/Deny action buttons.
  - On iOS, push works only after "Add to Home Screen" (16.4+), and action buttons are not supported. iOS needs tap-through to a full-screen approval card.

The first four items in the plan are small fixes, about a day of work in total, and they make the current app usable on a phone. The inbox, conversation view and push are each medium-sized.

## Research Questions

1. **Current state:** what in `packages/dashboard` breaks on a phone (layouts, nav drawer, VDataTable, fixed widths, terminal sizing, touch)?
2. **Terminal on mobile:**
   - How does xterm.js behave with touch, scrolling, selection and the virtual keyboard?
   - How do apps handle resize when the soft keyboard opens, and how do they offer special keys?
   - Does WebGL work on mobile Safari?
   - Should mobile default to a chat-style view?
   - How does Claude's own app present sessions?
3. **PWA:** installability, Web Push on iOS and Android, a service worker in Nuxt, VAPID from Fastify, behavior behind Tailscale Serve, and an offline shell.
4. **Agent inbox UX:** quick replies, approve/deny from notifications, swipe actions, bottom nav, and Vuetify's responsive APIs.
5. **Plan:** a prioritized implementation plan with effort and affected files.

Prior work not repeated here:

- `approval-request-handling`: the approval data model, policy engine, ntfy channel and urgency model. Its mobile guidance (cards, 44px targets, hide "Approve & Remember") is adopted as-is.
- `remote-console-patterns`: desktop layout patterns.
- `docker-agent-spawning-github-ux-improvements`: spawn UX.
- The homelab devbox doc: Remote Control as the zero-build phone UI; avoid parsing transcript JSONL and `stream-json`.

## Findings

### 1. Current state: mobile audit of `packages/dashboard`

Installed versions are **Nuxt 4.4.2, Vuetify 4.0.2, @xterm/xterm 6.0.0, @xterm/addon-webgl 0.19.0** (from `node_modules/*/package.json`). `.claude/rules/nuxt-patterns.md` still says "Nuxt 3 / Vuetify 3", but the APIs below exist in both.

Vuetify 4's default breakpoints are xs 0, sm 600, md 840, lg 1145, xl 1545 and xxl 2138. `useDisplay().mobile` is true below **lg (1145px)** unless you set `mobileBreakpoint`.

#### Shell and layout

| #   | Issue                                                                                                        | Location                                           | Impact on phone                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Drawer is `permanent` and starts open (`drawer = ref(true)`)                                                 | `app/layouts/default.vue:10`, `:117`               | `permanent` turns off Vuetify's automatic temporary mode on mobile. The 256px drawer pushes content into about 130px on a 390px screen. |
| L2  | `v-container fluid class="pa-6"`                                                                             | `app/layouts/default.vue:139`                      | Loses 48px of width on every page.                                                                                                      |
| L3  | 13 flat nav items, no bottom nav                                                                             | `app/layouts/default.vue:43-57`                    | The primary actions (approvals, sessions) are two taps away behind the hamburger.                                                       |
| L4  | Viewport meta has no `viewport-fit=cover`, no `interactive-widget`, no theme-color/manifest/apple-touch-icon | `nuxt.config.ts:9-11`                              | No safe-area handling on notched phones, and the app can't be installed.                                                                |
| L5  | No `display` config in `createVuetify`                                                                       | `app/plugins/vuetify.ts:55-99`                     | `mobile` flips at 1145px, which also catches tablets in portrait. Nothing on the pages uses `useDisplay` (a grep finds no matches).     |
| L6  | Notification menu `min-width="350"`                                                                          | `components/notifications/NotificationFeed.vue:17` | Overflows on 320 to 360px phones.                                                                                                       |

#### Data views

| #   | Issue                                                                                                                                                                                      | Location                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Sessions table has 9 columns with fixed widths of 100 to 160px, plus `max-width: 400px` and `240px` truncation spans                                                                       | `pages/sessions/index.vue:203-249` (`:235`, `:238`)                                                                                                |
| D2  | Header row holds 2 buttons with no `flex-wrap` ("New background session", "Grid View")                                                                                                     | `pages/sessions/index.vue:116-124`                                                                                                                 |
| D3  | Approvals table has 7 columns. Approve/Deny are `size="x-small"` buttons, below the 44px touch target.                                                                                     | `pages/approvals/index.vue:135-189` (`:169-185`)                                                                                                   |
| D4  | Approval detail drawer has a fixed `width="560"`                                                                                                                                           | `components/approval/ApprovalDetailDrawer.vue:117-121`                                                                                             |
| D5  | Overview sessions table uses `max-width: 400px` spans                                                                                                                                      | `pages/index.vue:80-108` (`:100`)                                                                                                                  |
| D6  | Jobs, PRs, Scheduled and Policies are all `VDataTable`s with fixed-width columns                                                                                                           | `pages/jobs/index.vue:66-78`, `pages/prs/index.vue:80-93`, `pages/scheduled-tasks/index.vue:117-126`, `pages/settings/approval-policies.vue:66-75` |
| D7  | **`ApprovalBanner`, `AskUserQuestionDialog` and `McpElicitationForm` are not used anywhere** (a grep finds no importers). This is the in-session approval UI that matters most on a phone. | `components/approval/*.vue`                                                                                                                        |
| D8  | Most pages use `cols="12" sm=...`, which is good. Cards on machines, repos and agents already reflow.                                                                                      | `pages/index.vue:63`, `pages/machines/index.vue:35`, `pages/agents/index.vue:191`                                                                  |

#### Session detail, terminal and input

| #   | Issue                                                                                                                                                                                                                                                         | Location                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| T1  | Terminal box is a fixed `height: 500px`, and the Events tab is fixed at 500px                                                                                                                                                                                 | `pages/sessions/[id].vue:217`, `:222`                   |
| T2  | `.terminal-container { min-height: 400px }`                                                                                                                                                                                                                   | `components/terminal/TerminalView.vue:51`               |
| T3  | Header holds up to 4 buttons (Back, Replay, Resume, Stop/Kill) with text labels and no wrap                                                                                                                                                                   | `pages/sessions/[id].vue:119-163`                       |
| T4  | **No PTY size is sent on attach.** `attachSession(id)` is called without `size`. The hub and agent accept `cols`/`rows` (`routes/sessions.ts:255-258`, `protocol.ts:156-161`), but the PTY defaults to **120x30** (`agent/src/session.ts:80-81`).             | `pages/sessions/[id].vue:37`                            |
| T5  | **No resize path.** `AttachPool.resize()` exists but nothing calls it: no `hub:bg:resize` or dashboard resize message exists in `protocol.ts`. The attach PTY is shared per session and is a no-op if already attached, so the first attacher fixes the size. | `agent/src/attach-pool.ts:54-55`, `:100-101`            |
| T6  | The xterm font is fixed at 14px. WebGL loads unconditionally, with no `onContextLoss` handler.                                                                                                                                                                | `composables/useTerminal.ts:23`, `:41-45`               |
| T7  | xterm is not wired to input (no `onData`), but stdin isn't disabled either. Tapping the terminal focuses xterm's hidden textarea and opens the keyboard, and the keystrokes go nowhere.                                                                       | `composables/useTerminal.ts:21-32`                      |
| T8  | `TerminalInput` sends `input + '\n'` through REST and doesn't check `res.ok`. Only Yes, No and Ctrl+C are available: no Esc, Tab, Shift+Tab or arrows, which Claude Code's menus and mode cycling need.                                                       | `components/terminal/TerminalInput.vue:12-29`, `:48-56` |
| T9  | Grid view forces `cols=6` (2 columns) and 250px terminals                                                                                                                                                                                                     | `pages/sessions/grid.vue:27`, `:77`                     |
| T10 | Replay terminal is fixed at 450px                                                                                                                                                                                                                             | `pages/sessions/[id]/replay.vue:52-57`                  |

#### Real-time and notifications

| #   | Issue                                                                                                                                                                  | Location                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| W1  | **`send()` silently drops messages while not connected.** A `subscribe` sent from `onMounted` on a cold start (deep link from a notification) is lost.                 | `composables/useWebSocket.ts:154-161`, `components/terminal/TerminalView.vue:18-20` |
| W2  | **`onopen` does not replay subscriptions.** After iOS suspends the tab and the socket reconnects, terminals stay silent.                                               | `composables/useWebSocket.ts:84-90`                                                 |
| W3  | Reconnects use plain backoff up to 30s and give up after 50 attempts. There are no `visibilitychange` or `online` listeners to reconnect at once when the phone wakes. | `composables/useWebSocket.ts:133-145`                                               |
| N1  | Notifications fire only from an open tab, through `approval:requested` over WS. The code itself notes VAPID as a follow-up.                                            | `composables/useBrowserNotifications.ts:5-11`, `:106-113`                           |
| N2  | With no tab open, the SW opens `/approvals?focus=<id>&action=approve`, but `pages/approvals/index.vue` never reads `focus` or `action`. The action is lost.            | `public/sw.js:41`, `:65-68`                                                         |
| N3  | No manifest and no icons beyond `/favicon.ico`, so the app can't be installed, and iOS can't get push at all.                                                          | `public/` (contains only `sw.js`), `useBrowserNotifications.ts:84-85`               |

#### Hub-side facts that matter for mobile

- **Auth cookie** is `HttpOnly; SameSite=Strict; Secure` (Secure only when `x-forwarded-proto: https`). The TTL is 7 days (`hub/src/auth.ts:6`, `:93-94`).
  - Non-`/api/*` paths are exempt (`auth.ts:73-79`), so `sw.js` and a manifest can be served unauthenticated.
- **Two HTTPS origins exist:**
  - Tailscale Serve at `claudehq.<tailnet>.ts.net` (`deploy/unraid/ts-serve.json`).
  - SWAG at `claudehq.levz.com`, which is IP-allowlisted and resolves only through internal wildcard DNS (`deploy/unraid/swag/claudehq.subdomain.conf:1-10`).
  - Service-worker scope, push subscriptions, cookies and installs are all **per-origin**. Pick one canonical origin for the phone.
- **Hook events are stored but not broadcast**, and no read endpoint exists (`hub/src/routes/hooks.ts:29-41`). The routes are Stop, Pre/PostToolUse, SubagentStart/Stop, SessionStart, Notification and PreCompact.
  - There is no `UserPromptSubmit` route.
  - `PermissionRequest` lives at `hub/src/routes/approvals.ts:92`.
  - The dashboard `sessionEvents` store already listens for a `session:event` type string (`stores/sessionEvents.ts:60-67`), but the shared protocol doesn't define it.
- **The ntfy channel already exists** (`hub/src/notifications.ts:94-97`). It is the zero-PWA fallback for push.

### 2. Terminal on mobile

#### xterm.js mobile status (upstream)

- **#5377** "Limited touch support on mobile devices impacts terminal usability" was opened July 2025 and is still open.
  - It lists touch scrolling, pinch-zoom, touch selection, long-press menus and double-tap selection as falling back to "basic mouse event translation". Virtual keyboard integration is "basic".
  - Maintainer jerch: mobile support is "essentially non-existent", CI tests desktop only, and the key handling is old and fragile.
  - Maintainer Tyriar: touch likely needs the **DOM renderer and/or `screenReaderMode`**, IME is out of scope, and it is "definitely not a priority".
- **#3727** "Copy and paste do not work on touch devices" (open since 2022) fails with all renderers on iPad.
  - Tyriar: it "may work with the DOM renderer (and/or screen reader mode)", and is not possible with canvas or WebGL.
  - A community workaround (Feb 2026) uses a long-press overlay of selectable plain text.
  - PR #5961 (May 2026) is an open attempt at a fix.
- **Implication:** don't build on xterm's touch selection. Use the DOM renderer on touch devices, and offer a "Select text" sheet that renders the visible buffer, or the conversation text, as normal selectable DOM.

#### WebGL on mobile Safari

- The `@xterm/addon-webgl` 0.19 README says browsers "may drop WebGL contexts for various reasons like OOM or after the system has been suspended". It recommends `addon.onContextLoss(() => addon.dispose())` so xterm falls back to the DOM renderer.
- Searches also surfaced WebKit bug reports and Apple forum threads about "WebGL: context lost" when backgrounding Safari on iOS/iPadOS 17 and 18. These were not fetched; they are consistent with the README.
- **Decision:** on `useDisplay().platform.ios || .android || .touch`, skip WebGL entirely. The DOM renderer is what maintainers say touch needs, and phone terminals are small. On desktop, keep WebGL and add the `onContextLoss` handler.

#### Soft keyboard and resizing

- **iOS Safari, and Chrome on Android since 108,** resize only the **visual** viewport when the on-screen keyboard opens. The layout viewport, `position: fixed` and `vh` units do not change.
  - Chrome on Android lets you opt back in with `<meta name="viewport" content="..., interactive-widget=resizes-content">`. That is Chrome-only and has no effect on iOS.
- **`window.visualViewport`** is Baseline (since 2021). It exposes `height`, `offsetTop` and `scale`, plus `resize`, `scroll` and `scrollend` events.
  - Pattern: set a CSS variable `--vvh = visualViewport.height` on `resize`, size the session view with `height: calc(var(--vvh) - <chrome>)`, then call `fitAddon.fit()`.
  - MDN warns that transform-tracking fixed bars "can flicker during scrolling". Prefer one full-height flex column whose last row is the key bar and composer, so nothing is `position: fixed`.
- **The VirtualKeyboard API** (`navigator.virtualKeyboard.overlaysContent`, `geometrychange`, `env(keyboard-inset-height)`) is experimental with "limited availability" (Chromium). At most, use it as progressive enhancement.
- **Resize cost:** every keyboard open or close changes rows. If the PTY follows (see T5), Claude Code redraws. Debounce, and only resize the PTY on **cols** changes or when the keyboard settles. The existing 50ms debounce in `useTerminal.ts:48-51` is a start.

#### Special-key toolbar patterns

| Product              | Pattern (sourced)                                                                                                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Blink Shell (iOS)    | The on-screen keyboard adds `Ctrl`, `Esc` and `Alt` modifiers plus ⌘. Modifiers are remappable, and a key "can send a plain keypress when tapped alone and act as a modifier when combined". The smart-key row hides when an external keyboard is attached. |
| Termux (Android)     | Its default `extra-keys` row is `ESC TAB CTRL ALT - ↑ ↓ ← →` with swipe-up popups. Configured in `termux.properties`. The wiki fetch was blocked by bot protection, so this is corroborated from search snippets only.                                      |
| code-server on iPad  | Docs: run as a Home Screen web app for "more screen real estate". Known issues: the keyboard sometimes disappears, the Magic Keyboard has no Esc, and `ctrl+c` may not interrupt. Third-party wrappers add Ctrl/Esc/Tab/arrow bars.                         |
| ttyd and community   | Userscripts like "ttyd Mobile Controller" add virtual Ctrl/Tab/Esc/arrows plus one-finger scroll. `driftty` is a "touch-friendly terminal client with ttyd", with reconnect and backoff.                                                                    |
| Termius, VS Code web | Not verified in this pass.                                                                                                                                                                                                                                  |

The common design:

- A single scrollable row above the keyboard.
- **Sticky one-shot modifiers:** tap Ctrl, then a letter.
- Arrow keys, either as a cluster or a swipe pad.
- Buttons that don't steal focus: `tabindex="-1"` plus `@pointerdown.prevent`, so the keyboard stays up.
- The bar hides when a hardware keyboard is detected.

**claudeHQ key bar for Claude Code:**

- `Esc` (interrupt)
- `Shift+Tab` (`\x1b[Z`, cycles permission mode)
- `Tab`
- `↑ ↓ ← →` (menus, history)
- `Enter` (`\r`)
- `Ctrl` (sticky), with a quick `Ctrl+C`
- `1`, `2`, `3` (numbered menu choices)
- `/` (slash commands)

Send bytes over the WebSocket, not REST-per-key. Verify whether Claude Code's input treats `\n` (TerminalInput.vue:28) as submit or as a newline; `\r` is the conventional Enter byte.

#### How Anthropic presents sessions on a phone

- **Claude Code docs (mobile):** the Claude app "is a client for Claude Code sessions rather than a place where code runs". Cloud sessions and Remote Control live in the **Code** tab. You "check progress, answer Claude's questions, or steer it", and can attach photos and files.
- **Remote Control docs:**
  - "The web and mobile interfaces are a window into that local session". The conversation and subagent progress "stay in sync across all connected devices".
  - Sessions appear in a list "by name", with a computer icon and green dot when online.
  - Push notifications have two toggles: **"Push when Claude decides"** and **"Push when actions required"** (permission prompts and questions).
  - Push is skipped while you are focused on the terminal, or while a `CLAUDE_CLIENT_PRESENCE_FILE` exists.
  - Permission prompts and `AskUserQuestion` stay open until answered. Picker-style commands take arguments on mobile (`/model sonnet`).
- **Happy** (`slopus/happy`, MIT), the main OSS mobile client, wraps the CLI, syncs over an E2E-encrypted relay, and pushes through APNs/FCM. Its README doesn't detail the UI.

**Conclusion:** yes, mobile should default to a **conversation view** with the terminal as a tab or fallback. Anthropic's own phone surface is conversation-first, and xterm's touch support is weak upstream. Most phone interactions are reply, approve, answer a question, or interrupt, and none of those need a terminal.

claudeHQ can build the conversation view from documented hook data rather than from transcript JSONL, which the devbox doc says to avoid:

- `UserPromptSubmit` has a `prompt` field (needs a new hub route).
- `PreToolUse`/`PostToolUse` provide `tool_name` and `tool_input` (already stored).
- `Stop`/`SubagentStop` provide `last_assistant_message`. The hooks docs say to use it "instead of reading the transcript".
- `Notification` has `notification_type` values that include `permission_prompt`, `idle_prompt`, `elicitation_dialog`, `agent_needs_input` and `agent_completed`.
- `PermissionRequest` has `tool_name`, `tool_input` and `permission_suggestions`, and is already routed to approvals.

The trade-off is that you get turn-level assistant text, not streaming tokens. On a phone that is a feature, not a bug.

### 3. PWA, installability and Web Push

#### Installability

- **Chrome:** HTTPS plus a manifest with `name`/`short_name`, **192px and 512px icons**, `start_url`, `display` of `standalone` (or `fullscreen`/`minimal-ui`/`window-controls-overlay`), and `prefer_related_applications` absent or false. The user must also have engaged (a tap and 30 seconds). The current criteria page lists no service-worker requirement. `beforeinstallprompt` enables a custom install button.
- **iOS:** installed through Share > Add to Home Screen.
  - Since iOS 26 every Home Screen site opens as a web app by default, and a manifest is still used for icons.
  - `minimal-ui` falls back to `browser`, and `fullscreen` falls back to `standalone`.
  - **Storage is not shared with Safari.** Login cookies are copied once at install (iOS 17.2+), per firt.dev's iOS PWA notes.
  - Reports of home-screen cookies expiring after 7 days of non-use and session cookies resetting on 17.x are bug reports, not fixed behavior.
  - claudeHQ's 7-day TTL (`auth.ts:6`) matches that window, so a rolling refresh of the session cookie on `/api/auth/me` is worthwhile.

#### Web Push support matrix

| Platform                       | Push                                                                                                                                   | Action buttons                                                           | `requireInteraction` | Notes                                                                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chrome / Edge desktop          | Yes                                                                                                                                    | Yes (Chrome 53+, Edge 18+). Read `Notification.maxActions` (commonly 2). | Yes                  |                                                                                                                                                                                   |
| Chrome Android                 | Yes (FCM)                                                                                                                              | Yes (mirrors Chrome)                                                     | Yes                  | Approve/Deny works from the shade.                                                                                                                                                |
| Firefox                        | Yes                                                                                                                                    | Yes since 152 (BCD)                                                      | Partial              |                                                                                                                                                                                   |
| Safari macOS / iOS / iPadOS    | iOS/iPadOS **16.4+, installed Home Screen web app only**                                                                               | **No** (`safari: false`, `safari_ios: mirror` in MDN BCD)                | **No**               | Requires the manifest's `display: standalone`. Permission must be requested "in response to direct user interaction". APNs endpoints (`*.push.apple.com`). Badging API supported. |
| Safari 18.4+ (iOS/iPadOS 18.4) | **Declarative Web Push**: a JSON payload with `"web_push": 8030`, a `notification` object with a `title` and a required `navigate` URL | No                                                                       | n/a                  | Shown without running SW code. A SW can still modify it, and the declarative content is the fallback. Older browsers handle the same JSON in the SW as before.                    |

**Implication:** design notifications so the **tap target is always enough**. Deep-link to `/inbox/<approvalId>`, a full-screen approval card with large Approve/Deny buttons. Action buttons are a progressive enhancement for Android and desktop.

#### Nuxt service worker with `@vite-pwa/nuxt`

- Install with `npx nuxi@latest module add @vite-pwa/nuxt`, then add a `pwa: {...}` block in `nuxt.config.ts`.
- Put `<NuxtPwaManifest />` (or `VitePwaManifest`) in `app.vue` or the layout.
- `useNuxtApp().$pwa` exposes `needRefresh`, `updateServiceWorker`, `offlineReady`, `showInstallPrompt`, `install` and `isPWAInstalled`.
- The repo lists **Nuxt 3/4/5** support and requires Nuxt 3.9+ with Vite. SPA/`ssr:false` isn't discussed, but `nuxt generate` builds are the documented example path. claudeHQ builds with `nuxt generate` (`package.json` `build`).
- Use **`strategies: 'injectManifest'`** with a TypeScript SW that:
  1. calls `precacheAndRoute(self.__WB_MANIFEST)` for the app shell only;
  2. uses `NetworkOnly` for `/api/**`, `/ws/**` and `/hooks/**` (never cache authenticated JSON);
  3. ports the existing `notificationclick` logic from `public/sw.js`;
  4. adds `push`, `notificationclick` (with direct `fetch` to `/api/approvals/:id/respond`) and `pushsubscriptionchange` handlers.

  vite-pwa's docs say push is out of their scope and point to elk.zone as a reference implementation.

- **Offline shell:** precache the shell plus an offline route. When `/health` or the WS fails, show "Hub unreachable. Is Tailscale connected?" rather than a blank app.
- **Hub serving:** `@fastify/static` (`hub/src/server.ts:126-131`) must serve `sw.js` with no long-lived cache and the manifest with `application/manifest+json` (verify the MIME mapping). Both are already auth-exempt (`auth.ts:73-79`).

#### VAPID push from Fastify (`web-push`)

- `webpush.generateVAPIDKeys()` once, kept in env. The CLI is `web-push generate-vapid-keys --json`.
- `setVapidDetails(subject, pub, priv)`. The subject must be a real `mailto:` or `https:` address ("not ... `mailto:user@localhost`").
- `sendNotification(sub, payload, { TTL, urgency: 'high', topic })`:
  - `topic` is up to 32 URL-safe Base64 characters and coalesces updates. The approval UUID without hyphens is exactly 32 hex characters.
  - TTL defaults to 4 weeks. Set it to the approval timeout.
  - Errors expose `statusCode`. Prune subscriptions yourself on 404 or 410; the README doesn't automate it.
- **Behind Tailscale:** push _delivery_ doesn't touch the tailnet. The hub makes **outbound** HTTPS to FCM, APNs or Mozilla, and the phone receives it over the OS push channel even when the Tailscale VPN is off.
  - Only the **tap-through** (loading the app and calling `/api`) needs the phone on the tailnet.
  - The hub container needs internet egress. Tailscale Serve itself is unaffected: it provisions certificates for `*.ts.net`, is tailnet-only, applies ACLs, and injects `Tailscale-User-Login` headers.

### 4. Mobile UX for an "agent inbox"

- **Vuetify responsive APIs (v4):**
  - `useDisplay()` returns `mobile`, `smAndDown`, `mdAndUp`, `name`, `width`, `height` and `platform` (`ios`, `android`, `touch`), plus `thresholds`.
  - `mobileBreakpoint` is set globally (`createVuetify({ display: { mobileBreakpoint: 'md' } })`) or per call.
  - Components with `mobile` / `mobile-breakpoint` props include **v-navigation-drawer, v-data-table, v-tabs** and v-banner.
  - `v-data-table` with `mobile` renders stacked key/value rows. That is acceptable for secondary tables (jobs, PRs, policies), but primary lists deserve purpose-built cards.
- **`v-bottom-navigation`** is "meant to be used with vue-router". `grow` caps buttons at 168px, and `mode="shift"` hides inactive labels (labels must be wrapped in `<span>`). Use it below `md`, with 4 or 5 destinations: **Inbox (badge)**, **Sessions**, **Machines**, **New** (start a bg session) and **More** (opens the temporary drawer with the long tail).
- **Inbox content** follows Remote Control's two push toggles:
  - **"Needs you":** pending approvals, `AskUserQuestion`/elicitation, and `Notification` hooks with `idle_prompt` or `agent_needs_input`.
  - **"Finished":** `Stop` with `last_assistant_message`, and `agent_completed`.
  - Sort by urgency, using the risk and age model from `approval-request-handling`.
- **Quick replies:**
  - Chips under the composer: "Yes", "No", "Continue", "Run the tests", "Explain first", "Stop", plus user-saved replies stored in `localStorage` (per-device).
  - For `AskUserQuestion`, render the options as full-width buttons.
  - For permission prompts, use Approve / Deny / "Deny with message" (a bottom sheet with a textarea).
  - Hide "Approve & Remember" on mobile, per the earlier approvals doc.
- **Swipe actions:** Vuetify has no swipe-to-reveal list item, but the built-in `v-touch` directive gives `left` and `right` handlers. Use swipe-right to approve for **low/medium risk only**. High and critical risk need an explicit tap on the detail sheet, which mirrors the existing "Approve All Safe" split (`ApprovalBanner.vue:18-23`). Always pair a swipe with a visible button and an undo snackbar (VSnackbar, about 5 seconds, before POST or with a revert).
- **Notification actions:**
  - On Android and desktop, Approve/Deny buttons POST from the service worker, with no page needed. The SW's `fetch` is same-origin, so the `SameSite=Strict` cookie is sent.
  - Only **low/medium** risk notifications get action buttons. High and critical deep-link to the full card with `requireInteraction: true`.
  - On iOS, every notification taps through to `/inbox/<id>`.
- **Badging:** `navigator.setAppBadge(pendingCount)`, supported on iOS 16.4+ installed apps and Chromium. Update it from the `push` handler and from the approvals store.
- **Touch targets and density:** at least 44px per the approvals doc. Use `density="comfortable"` and default-size buttons on mobile, never `x-small` for primary actions (D3).
- **Sheets over drawers:** on mobile, use `VBottomSheet` or `VDialog fullscreen` for the approval detail, new session and resume prompts. Avoid right drawers with fixed widths (D4).

## Analysis

**Why conversation-first.** A phone user mostly does three things: (a) decides on a prompt from Claude, (b) sends a short steer, and (c) checks "is it done or stuck?". A terminal is the worst surface for all three:

- It is wide.
- Its touch selection is broken upstream.
- The soft keyboard covers half of it.
- Claude Code's TUI needs Esc, Shift+Tab and arrows, which phone keyboards lack.

Anthropic made the same call: Remote Control on the phone shows the conversation. claudeHQ's advantage over Remote Control is the cross-machine, cross-session inbox (one session per process versus a fleet, per the devbox doc). So the inbox is the mobile home screen, and the conversation view is the session screen.

**Why still fix the terminal.** Some actions only work in the TUI, such as menus, `/` pickers, and output that hooks don't capture. A terminal sized to the phone, with a key bar, is the escape hatch. Fixing T4 and T5 (sizing the PTY to the viewer) is the single change that most improves it. `claude attach` is a client of the background session, so resizing the attach PTY only re-renders that client and doesn't disturb the agent.

The catch is that the attach PTY is **shared per session** (`attach-pool.ts:54-55`). A phone and a desktop viewing at once would fight over the size. For a single user, last-writer-wins is acceptable. A per-viewer attach (keyed by `sessionId + viewerId`) is the clean fix, but it costs one PTY per viewer against the `maxAttaches` cap.

**Why the PWA and push are worth it.** Without push, the phone is only useful if you happen to open it. ntfy already works (`notifications.ts:94-97`) and needs no PWA, but tapping it opens a browser tab, which on iOS has a different cookie jar from an installed app, and it can't approve in place. Web Push to an installed PWA gives:

- tap-through into an already-authenticated app;
- an app badge;
- in-shade Approve/Deny on Android.

On iOS, Declarative Web Push (18.4+) makes delivery more robust, because it doesn't depend on the SW being runnable.

**Reliability is the hidden blocker.** W1 to W3 mean that even a perfect mobile UI shows a dead terminal after the phone sleeps, or when opened from a notification. Fixing them is a small change with the highest return on effort, and it helps desktop too.

**Origin choice.** Push subscriptions, the SW, installs and iOS storage are all per-origin. `claudehq.levz.com` resolves only on internal DNS and is IP-allowlisted at SWAG. Off-LAN, the phone needs Tailscale _and_ that name resolving through the tailnet (split DNS), or it should use `claudehq.<tailnet>.ts.net`. Choose one name for the PWA's `start_url`/`id` and document it. Changing it later orphans every subscription and install.

## Recommendations

Effort: S is up to half a day, M is 1 to 3 days, L is about a week. Numbered in order of priority.

1. **Fix WebSocket resilience (S).**
   - Keep a `Set` of active subscriptions in `useWebSocket.ts`. Queue `subscribe`/`unsubscribe` while disconnected, and replay them in `onopen` (`:84-90`, `:154-165`).
   - On `visibilitychange` (visible) and `online`, reset `reconnectAttempts` and reconnect at once (`:133-145`).
   - After reconnect, have stores refetch: `sessions`, `approvals`.

   Files: `app/composables/useWebSocket.ts`, `app/stores/approvals.ts`, `app/stores/sessions.ts`.

2. **Make the shell responsive (S).**
   - `display: { mobileBreakpoint: 'md' }` in `plugins/vuetify.ts`.
   - In `layouts/default.vue`: `drawer = ref(!mobile)`, `:permanent="!mobile"` (temporary on mobile) (`:10`, `:117`), and `class="pa-2 pa-md-6"` (`:139`).
   - Add `v-bottom-navigation` below md (Inbox, Sessions, Machines, New, More) with an approvals badge.
   - Update the viewport meta: `width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content` (`nuxt.config.ts:10`).
   - Pad with `env(safe-area-inset-*)`.
   - `NotificationFeed` `min-width` becomes `min(350px, 100vw - 16px)`.

   Files: `nuxt.config.ts`, `app/plugins/vuetify.ts`, `app/layouts/default.vue`, `components/notifications/NotificationFeed.vue`.

3. **Make approvals usable on mobile (S to M).**
   - Below md, render `approvals/index.vue` as a card list with default-size, full-width Approve/Deny buttons and risk chips (`:135-189`).
   - Make `ApprovalDetailDrawer` a `VDialog fullscreen` or `VBottomSheet` on mobile (`:117-121`).
   - Read `?focus=` and `?action=` on mount, to fix N2 (`sw.js:41`, `:65-68`).
   - Wire the orphaned `ApprovalBanner`, `AskUserQuestionDialog` and `McpElicitationForm` into `sessions/[id].vue` (D7).

   Files: `pages/approvals/index.vue`, `components/approval/ApprovalDetailDrawer.vue`, `pages/sessions/[id].vue`.

4. **Size the terminal to the phone (M).**
   - Pass the fitted `{cols, rows}` to `attachSession` (`sessions/[id].vue:37`).
   - Add `dashboard→hub` `session:resize` and `hub→agent` `hub:bg:resize` to `packages/shared/src/protocol.ts` first (per `ws-protocol.md`). Handle them in the hub WS handler, then call `AttachPool.resize()` in the agent daemon (`attach-pool.ts:100`).
   - Emit a resize on cols changes, debounced.
   - Replace the fixed heights (`[id].vue:217`, `:222`, `TerminalView.vue:51`, `replay.vue:52`) with a full-height flex layout driven by a `--vvh` variable updated from `visualViewport` `resize`.
   - Set font size from `useDisplay` (about 12px on xs).
   - Skip WebGL on touch platforms and add `onContextLoss → dispose` (`useTerminal.ts:41-45`).
   - Set `disableStdin: true` when the terminal isn't interactive (T7). Grid view uses `cols="12"` on mobile (`grid.vue:27`).

   Files: `shared/src/protocol.ts`, `hub/src/ws/*`, `hub/src/routes/sessions.ts`, `agent/src/daemon.ts`, `agent/src/attach-pool.ts`, `dashboard/app/composables/useTerminal.ts`, `components/terminal/TerminalView.vue`, `pages/sessions/[id].vue`, `pages/sessions/grid.vue`, `pages/sessions/[id]/replay.vue`.

5. **Add a mobile key bar and composer (M).**
   - Replace `TerminalInput` on mobile with a multi-line composer, quick-reply chips, and a scrollable key bar: Esc, Shift+Tab, Tab, ↑↓←→, Enter, sticky Ctrl, Ctrl+C, 1/2/3, `/`.
   - Use `tabindex="-1"` and `@pointerdown.prevent` so the keyboard stays open.
   - Send raw bytes over WS as a `session:input` message (new) or the existing `/input`. Check `res.ok` and show errors (`TerminalInput.vue:16-20`).
   - Verify `\r` versus `\n` submit semantics with Claude Code.
   - Add a "Select text" sheet that renders the visible buffer, using `@xterm/addon-serialize` or `terminal.buffer`, as plain selectable text. That works around #3727.

   Files: `components/terminal/TerminalInput.vue`, new `components/terminal/MobileKeyBar.vue`, `components/terminal/TerminalView.vue`, `shared/src/protocol.ts`.

6. **Card lists for the other data views (S).** Sessions (`sessions/index.vue:203-249`, with a header `flex-wrap` at `:116-124`) and Overview (`index.vue:80-108`) get purpose-built `VList`/`VCard` rows. The status dot, name or prompt (2 lines), and machine and age go in a subtitle. Jobs, PRs, Scheduled and Policies can use `v-data-table :mobile="smAndDown"`.
7. **Build the conversation view (M to L).**
   - **Hub:**
     - Add a `/hooks/user-prompt-submit` route.
     - Add `GET /api/sessions/:id/events?after=` over the existing `session_events` table.
     - Broadcast a `session:event` message (defined in `shared/src/protocol.ts`, with its Zod schema and an exhaustive handler) from `recordEvent` (`hooks.ts:29-41`) and from the approvals routes.
   - **Agent:** have `hooks-config` add `UserPromptSubmit` to the installed `http` hooks.
   - **Dashboard:**
     - Add a "Conversation" tab as the **default on mobile**: user prompts as bubbles, tool calls as collapsible cards, the `Stop` `last_assistant_message` as assistant bubbles, and inline approval or question cards.
     - Put a composer at the bottom that posts to `/input`.
     - Keep the terminal as the second tab.
     - Retarget `sessionEvents.ts` to the typed message.
8. **Add the PWA (M).**
   - Add `@vite-pwa/nuxt` with `strategies: 'injectManifest'` and a TypeScript SW (port `public/sw.js`, then delete it).
   - Manifest: `id: '/'`, `start_url: '/inbox'`, `display: 'standalone'`, `theme_color`/`background_color: '#121212'`, 192/512 and maskable icons, plus a 180px `apple-touch-icon`.
   - Precache the shell, use `NetworkOnly` for `/api`, `/ws` and `/hooks`, and add an offline fallback ("Hub unreachable, check Tailscale").
   - Show an update toast through `$pwa.needRefresh`, and an install prompt through `$pwa.showInstallPrompt`.
   - Add a rolling session-cookie refresh in `auth.ts` (re-issue on `/api/auth/me` when more than half the TTL has elapsed).
   - Pick one canonical origin.

   Files: `dashboard/nuxt.config.ts`, `dashboard/app/app.vue`, new `dashboard/app/sw.ts` (or `service-worker/`), `dashboard/public/icons/*`, `hub/src/auth.ts`, `hub/src/server.ts` (SW/manifest headers).

9. **Add VAPID Web Push (M).**
   - **Hub:**
     - Add the `web-push` dependency and the env vars `CHQ_VAPID_PUBLIC_KEY`, `CHQ_VAPID_PRIVATE_KEY` and `CHQ_VAPID_SUBJECT`.
     - Add a migration for `push_subscriptions (id TEXT PK, endpoint TEXT UNIQUE, p256dh TEXT, auth TEXT, user_agent TEXT, created_at INTEGER, last_success_at INTEGER)`, using prepared statements.
     - Add routes `GET /api/push/vapid-public-key`, `POST /api/push/subscriptions`, `DELETE /api/push/subscriptions` and `POST /api/push/test`.
     - Add a `webpush` channel in `notifications.ts` for approval-requested, needs-input and session-finished events: `urgency: 'high'` for approvals, `topic` = the approval ID without hyphens, and TTL = the approval timeout. Delete subscriptions on 404 or 410.
     - Send payloads that are **both** declarative-compatible (`web_push: 8030`, `notification.title`/`body`/`navigate`) and carry `data.approvalId`/`risk` for the SW.
   - **Dashboard:**
     - Replace `useBrowserNotifications` with `usePushSubscription` (`subscribe` on a user tap, `applicationServerKey`).
     - Add a settings page with the two toggles from Remote Control, "Needs me" and "Finished".
     - Detect iOS without standalone mode (`navigator.standalone` / `display-mode: standalone`) and show "Add to Home Screen to enable notifications".
     - In the SW, low/medium risk notifications get `actions` that POST `/api/approvals/:id/respond` directly. High/critical risk sets `requireInteraction` and navigates only.
     - Call `setAppBadge(pending)`.
10. **Inbox page (M).** Add a new `pages/inbox/index.vue` and make it the mobile start route. It holds the "Needs you" and "Finished" sections, swipe-to-approve through `v-touch` (low/medium risk only, with an undo snackbar), and deep links at `/inbox/:approvalId`. Add `/inbox` to the layout nav and `requiredFeatureFor` in `stores/features.ts` if gated.
11. **Presence-aware push suppression (S, later).** Mirror Remote Control: skip the push when a dashboard client is visible. The dashboard sends `client:presence {visible}` over WS (a new protocol type), and the hub skips Web Push and ntfy for that user while any client is visible and was active in the last 30 seconds.
12. **Testing (S, ongoing).** Add Playwright projects for `iPhone 13` and `Pixel 7` device descriptors to smoke-test the layout, plus a manual checklist on a real iOS device. Push and Home Screen install can't be automated in Playwright WebKit.

## Risks

| Risk                                                                                                | Severity | Mitigation                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One-tap approve from the lock screen or a swipe approves something destructive                      | High     | Only low/medium risk gets notification actions and swipe. High/critical risk requires opening the full card. Add an undo window. Keep the default-deny timeout (approvals doc).     |
| Push payloads leak command text to Apple/Google push services                                       | Medium   | Payloads are encrypted end-to-end under the Web Push protocol (`p256dh`/`auth` keys). Still keep the body minimal (tool name, short summary) and put the detail behind tap-through. |
| Phone and desktop fight over the PTY size on a shared attach PTY                                    | Medium   | Last-writer-wins on cols changes only, plus a "Fit to this device" button. Per-viewer attach PTYs come later, within the `maxAttaches` cap.                                         |
| The iOS PWA cookie jar is separate from Safari's, and cookies can be purged after 7 days of non-use | Medium   | Log in inside the PWA once (cookie copied at install on 17.2+). Rolling cookie refresh. Clear 401 handling to the `/login` page (already exists, `useWebSocket.ts:114-121`).        |
| The origin changes later (levz.com versus ts.net), orphaning SW, installs and push subscriptions    | Medium   | Pick a canonical origin now. Set the manifest `id`. Redirect the other origin to it.                                                                                                |
| Hub has no internet egress, so push can't be delivered                                              | Medium   | Document the outbound need for FCM, APNs and Mozilla. Keep ntfy (self-hosted on the tailnet) as the fallback channel.                                                               |
| WebGL context loss and blank terminals after backgrounding on iOS                                   | Medium   | No WebGL on touch platforms. `onContextLoss → dispose` on desktop.                                                                                                                  |
| xterm touch selection stays broken (#3727, #5377)                                                   | Low      | Conversation view as the default on mobile. "Select text" plain-DOM sheet.                                                                                                          |
| Hook schema drift (for example, `last_assistant_message` and `notification_type` values change)     | Low      | Use `.passthrough()` Zod parsing (already used in `hooks.ts:6-8`). Render unknown kinds generically. Never depend on transcript JSONL.                                              |
| `@vite-pwa/nuxt` with Nuxt 4 and `nuxt generate` SPA edge cases (SW scope, `__WB_MANIFEST` globs)   | Low      | The repo claims Nuxt 3/4/5 support. Spike it first. The fallback is a hand-written SW plus a static `manifest.webmanifest` in `public/`.                                            |
| Soft-keyboard resizing makes Claude Code re-render constantly                                       | Low      | Only resize the PTY on cols changes, and debounce until `visualViewport` settles. Rows changes stay local (xterm scrolls).                                                          |

## Sources

- https://code.claude.com/docs/en/mobile — Claude Code on mobile. The app is a client, sessions live in the Code tab, push notifications, permission modes available on mobile.
- https://code.claude.com/docs/en/remote-control — Remote Control. "window into that local session", the session list UI, "Push when Claude decides" / "Push when actions required", presence suppression, local-only commands.
- https://code.claude.com/docs/en/hooks — Hooks reference. `Stop.last_assistant_message`, `UserPromptSubmit.prompt`, `Notification` types, `PermissionRequest` input and decision.
- https://github.com/xtermjs/xterm.js/issues/5377 — "Limited touch support on mobile devices", with maintainer comments on DOM renderer and screenReaderMode.
- https://github.com/xtermjs/xterm.js/issues/3727 — "Copy and paste do not work on touch devices", workaround overlay, PR #5961.
- https://cdn.jsdelivr.net/npm/@xterm/addon-webgl@0.19.0/README.md — WebGL addon context-loss handling (`onContextLoss`).
- https://developer.chrome.com/blog/viewport-resize-behavior — Chrome 108 Android viewport resize change and `interactive-widget`.
- https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport — VisualViewport properties and events, Baseline status.
- https://developer.mozilla.org/en-US/docs/Web/API/VirtualKeyboard_API — VirtualKeyboard API (`overlaysContent`, `geometrychange`, `keyboard-inset-*`).
- https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/showNotification — `actions` option structure.
- https://developer.mozilla.org/en-US/docs/Web/API/Notification/actions — Notification actions, `maxActions`, `navigate`.
- https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/Notification.json — BCD: actions, maxActions and requireInteraction support (Safari false).
- https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ — iOS 16.4 Web Push requirements (Home Screen, user gesture, `display`, APNs, Badging).
- https://webkit.org/blog/16535/meet-declarative-web-push/ — Declarative Web Push (iOS/iPadOS 18.4, `web_push: 8030`, `navigate`).
- https://firt.dev/notes/pwa-ios/ — iOS PWA compatibility notes (storage partition, cookie copy on 17.2, display modes, iOS 26 default web-app mode).
- https://web.dev/articles/install-criteria — Chrome installability criteria and `beforeinstallprompt`.
- https://vite-pwa-org.netlify.app/frameworks/nuxt — @vite-pwa/nuxt configuration, `$pwa` API, manifest component.
- https://github.com/vite-pwa/nuxt — @vite-pwa/nuxt repo (Nuxt 3/4/5, requires Nuxt 3.9+ with Vite).
- https://raw.githubusercontent.com/web-push-libs/web-push/master/README.md — `web-push` API: VAPID, `sendNotification` options (TTL, urgency, topic), errors.
- https://tailscale.com/kb/1312/serve — Tailscale Serve: `*.ts.net` certs, tailnet-only, identity headers.
- https://raw.githubusercontent.com/vuetifyjs/vuetify/master/packages/docs/src/pages/en/features/display-and-platform.md — Vuetify `useDisplay`, thresholds, `mobileBreakpoint`, component `mobile` props.
- https://raw.githubusercontent.com/vuetifyjs/vuetify/master/packages/docs/src/pages/en/components/bottom-navigation.md — Vuetify `v-bottom-navigation`.
- https://docs.blink.sh/basics/customize — Blink Shell on-screen modifiers and keyboard remapping.
- https://coder.com/docs/code-server/ipad — code-server on iPad: Home Screen app and known keyboard issues.
- https://github.com/mdp/driftty — driftty, a touch-friendly ttyd client with reconnect and backoff.
- https://raw.githubusercontent.com/slopus/happy/main/README.md — Happy, an OSS mobile client for Claude Code (encrypted relay, APNs/FCM push).

Prior internal research: `docs/_research/2026-03-15_approval-request-handling.md`, `docs/_research/2026-03-15_remote-console-patterns.md`, `docs/_research/2026-04-09_docker-agent-spawning-github-ux-improvements.md`, `/home/lasswellt/Projects/homelab/docs/research/2026-11-27_devbox-management-web-and-laptop.md`.

## Appendix

### A. Proposed mobile information architecture

```
Bottom nav (< md):  [Inbox •3] [Sessions] [Machines] [+ New] [More ≡]

/inbox                      ← mobile start_url
  Needs you  (approvals, questions, idle_prompt/agent_needs_input)
  Finished   (Stop / agent_completed, last_assistant_message preview)
/inbox/:approvalId          ← push deep link; full-screen card, big Approve/Deny
/sessions                   ← card list (status dot · name/prompt · machine · age)
/sessions/:id
  [Conversation] [Terminal] [Events]      ← Conversation default on mobile
  composer + quick-reply chips; key bar shown on Terminal tab
```

### B. Session view layout with the keyboard open (no `position: fixed`)

```css
.session-view {
  /* fills the visual viewport */
  height: var(--vvh, 100dvh);
  display: flex;
  flex-direction: column;
  padding-bottom: env(safe-area-inset-bottom);
}
.session-view__body {
  flex: 1 1 auto;
  min-height: 0;
} /* terminal or conversation */
.session-view__keys {
  flex: 0 0 auto;
  overflow-x: auto;
} /* key bar */
.session-view__composer {
  flex: 0 0 auto;
}
```

```ts
// composables/useVisualViewportHeight.ts (sketch)
export function useVisualViewportHeight(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const set = (): void => document.documentElement.style.setProperty('--vvh', `${vv.height}px`);
  onMounted(() => {
    set();
    vv.addEventListener('resize', set);
  });
  onUnmounted(() => vv.removeEventListener('resize', set));
}
```

### C. Key bar byte map (Claude Code)

| Key                    | Bytes                                 |
| ---------------------- | ------------------------------------- |
| Esc                    | `\x1b`                                |
| Tab / Shift+Tab        | `\t` / `\x1b[Z`                       |
| Enter                  | `\r`                                  |
| ↑ ↓ → ←                | `\x1b[A` `\x1b[B` `\x1b[C` `\x1b[D`   |
| Ctrl+C                 | `\x03`                                |
| Ctrl+<letter> (sticky) | `charCode(letter.toUpperCase()) - 64` |

### D. Push payload (works for both SW and Declarative Web Push)

```json
{
  "web_push": 8030,
  "notification": {
    "title": "Approval needed: Bash (high)",
    "body": "git push origin main · studio-pc · Fix login bug",
    "navigate": "https://claudehq.<tailnet>.ts.net/inbox/3f2a…",
    "app_badge": "3"
  },
  "data": { "approvalId": "3f2a…", "risk": "high", "sessionId": "…" }
}
```

On Safari 18.4+ the browser displays this without running the service worker. On other browsers the SW's `push` handler reads it, and for low/medium risk adds `actions: [{action:'approve'},{action:'deny'}]`.

### E. Protocol additions (to land in `packages/shared/src/protocol.ts` first)

| Direction       | Type                                               | Fields                                                                                                                           |
| --------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| dashboard → hub | `session:resize`                                   | `sessionId`, `cols` (20–500), `rows` (5–200)                                                                                     |
| hub → agent     | `hub:bg:resize`                                    | `sessionId`, `cols`, `rows`                                                                                                      |
| dashboard → hub | `session:input` (optional; replaces REST for keys) | `sessionId`, `data` (max 4 KB)                                                                                                   |
| hub → dashboard | `session:event`                                    | `sessionId`, `kind` (`user_prompt`/`tool_called`/`tool_result`/`assistant_message`/`needs_input`/`completed`/…), `payload`, `ts` |
| dashboard → hub | `client:presence` (later)                          | `visible: boolean`                                                                                                               |
