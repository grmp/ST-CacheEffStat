# AGENTS.md – Cache Efficiency Statistics (SillyTavern Extension)

## Goal

Cache Efficiency Statistics is a third-party extension for SillyTavern. It measures the
potential prompt caching efficiency of a chat by **comparing the prompts actually sent to
the LLM**: every sent prompt is captured through a read-only generate interceptor, and
the last two sends of the current chat are compared via their longest common prefix.

## Basic architecture

- **No build step, no framework.** Pure JavaScript, loaded via `manifest.json`
  (`"js": "index.js"`). Entry point is `index.js` (all logic in one file).
- **SillyTavern host APIs** are imported as ES modules from `../../../../script.js`,
  `scripts/extensions.js`, `scripts/events.js`, `scripts/popup.js`. In tests these imports
  are stripped via regex and replaced with VM stubs.
- **Capture path (write):** `manifest.json` registers
  `"generate_interceptor": "cacheEffStatInterceptor"`. On every send, SillyTavern calls
  `globalThis.cacheEffStatInterceptor(chatMessages, contextSize, abort, type)`, which
  serializes the sent message array via `serializeSentPrompt()` and stores it in the
  session-only `sentPrompts` array (max 20 entries) via `captureSentPrompt()`.
- **Read path:** `getComparison()` filters captures by the current chat id
  (`currentChatId()` via `SillyTavern.getContext().getCurrentChatId()`), takes the last
  two, and compares them with `compareSentPrompts()` (longest common prefix).
- **Event-driven:** `APP_READY` renders the settings UI and adds the input button.
  `CHAT_CHANGED` re-renders both and refreshes the indicator (captures are per chat).

## Principles

- **Compare real sent prompts, never guess.** The efficiency number comes exclusively
  from the longest common prefix of two actually sent prompts. The live chat state is
  never used for the calculation — an earlier version did that and always showed
  99–100%, which was wrong.
- **The interceptor is strictly read-only.** It never modifies the message array and
  never calls `abort`. Observation only; generation behavior must not change.
- **Swipes are not calculated.** Serialization reads only `message.mes` (the selected
  swipe); `message.swipes` alternatives are never read. A swipe change shows up as a
  divergence at that message's position. Enforced by `test/cache.test.mjs`.
- **Session-only, privacy-conservative.** Captured prompts live in memory only (max 20),
  are never written to `extension_settings` or disk, and are lost on reload.
- **Per-chat comparison.** Captures carry the chat id; prompts from different chats are
  never compared with each other.
- **Enabled is the master switch.** When `settings.enabled` is false, the interceptor
  captures nothing, the input button and indicator are removed from the DOM, and
  `showStats()` refuses to calculate or open a popup (toastr info instead), regardless
  of the entry point (input button, settings panel, debug API).
  `updateStatsButtonState()` renders the settings panel's "Show statistics now" button
  as disabled (`cacheffstat-disabled` class + `aria-disabled`) while off.
- **Characters as token proxy.** The calculation uses character counts, not tokens
  (roughly 4 chars ≈ 1 token). The README and the settings UI state this limitation
  explicitly. Actual provider caching depends on the provider's tokenization and minimum
  cache sizes.
- **Conservative display.** The caching end context shows exactly 60 characters (30
  before + 30 after the divergence), clamped at text start/end. The `|` marker in the
  popup divides the common prefix from new content. Prompt content is HTML-escaped via
  `escapeHtml`.
- **No new dependencies.** The extension stays plain JS without a build.

## Development workflow

- **Tests:** `node --test test/*.test.mjs` (Node test runner, VM-based host stubs, no DOM
  needed). `node --check index.js` for syntax.
- **Local structure:** `index.js` (all logic), `index.html` (settings markup, mirrored in
  `renderSettings()` in `index.js` — sync enforced by `test/settings-ui.test.mjs`),
  `style.css` (layout styling, loaded via `manifest.json` `css`/`dark_css`),
  `manifest.json`, `test/cache.test.mjs`, `test/settings-ui.test.mjs`.
- **Debugging in SillyTavern:** filter the console for `[CacheEffStat]`; test hooks via
  `globalThis.CacheEffStat` (see export at the end of `index.js`). Simulate sends in the
  console via `CacheEffStat.captureSentPrompt(chat, 'normal')` or by sending messages.

## Conventions

- Console logging with prefix `[CacheEffStat]`; `toastr` for user notices (only if
  defined).
- Settings defaults in `defaultSettings` in `index.js`; persistence via
  `extension_settings.cacheEffStat`.
- Settings UI: master toggle and indicator toggle always visible at the top; "How it
  works" in a collapsible `inline-drawer`. When restructuring, no function may disappear:
  `test/settings-ui.test.mjs` checks mirroring and all control IDs.
- The settings template in `renderSettings()` must not use `${}` interpolation for static
  text — `index.html` is compared against the raw template source, so any interpolation
  would break the mirror test. Hardcode values (e.g. `60` for `CONTEXT_CHARS`) in both
  places.
- Code and documentation are in English. Reply to the owner in German.
