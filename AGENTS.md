# AGENTS.md – Cache Efficiency Statistics (SillyTavern Extension)

## Goal

Cache Efficiency Statistics is a third-party extension for SillyTavern. It measures the
potential prompt caching efficiency of a chat by **comparing the prompts actually sent to
the LLM**: every sent prompt is captured through read-only host events after
context-limit truncation and prompt assembly, and the last two sends of the current chat
are compared via their longest common prefix.

## Basic architecture

- **No build step, no framework.** Pure JavaScript, loaded via `manifest.json`
  (`"js": "index.js"`). Entry point is `index.js` (all logic in one file).
- **SillyTavern host APIs** are imported as ES modules from `../../../../script.js`,
  `scripts/extensions.js`, `scripts/events.js`, `scripts/popup.js`. In tests these imports
  are stripped via regex and replaced with VM stubs.
- **Capture path (write):** two read-only host event handlers registered at module load:
  - `CHAT_COMPLETION_SETTINGS_READY` → `onChatCompletionSettingsReady(generateData)`:
    `generateData.messages` is the final message list after token-budget truncation
    (`prepareOpenAIMessages`/`populateChatCompletion`), emitted immediately before send.
  - `GENERATE_AFTER_DATA` → `onGenerateAfterData(generateData, dryRun)`: final prompt for
    text completions. Skips `dryRun === true` and array prompts (the chat-completion path
    emits this event too; those sends are captured via the other event, so each send is
    counted exactly once).
  - Both handlers serialize via `serializeApiMessages()` (OpenAI-style `{role, content}`;
    multimodal arrays contribute text parts) or use the prompt string directly, then store
    the entry in the session-only `sentPrompts` array (max 20) via `captureSentPrompt()`.
- **Read path:** `getComparison()` filters captures by the composite chat key
  (`currentChatKey()`), takes the last two, and compares them with
  `compareSentPrompts()` (longest common prefix).
- **Event-driven UI:** `APP_READY` renders the settings UI and adds the input button.
  `CHAT_CHANGED` re-renders both and refreshes the indicator (captures are per chat).

## Principles

- **Compare real sent prompts, after truncation — never guess.** The efficiency number
  comes exclusively from the longest common prefix of two actually sent prompts, captured
  after context-limit truncation. Two earlier iterations were wrong: estimating from the
  live chat state (always 99–100%), and capturing at the generate interceptor, which runs
  BEFORE token-budget truncation (script.js `Generate`: interceptors run first, message
  selection by token limit afterwards) and therefore compared prompts that were never
  sent when the context window overflowed. The host events used now carry the final
  payload. Do not move capture back to any earlier pipeline stage.
- **Capture is strictly read-only.** Event handlers only read `generateData`; they never
  modify it and never interfere with generation. No global wrapping (no fetch hooks).
- **Each send is captured exactly once.** The chat-completion path emits both
  `GENERATE_AFTER_DATA` (with an array prompt) and `CHAT_COMPLETION_SETTINGS_READY`; the
  former is filtered for array prompts to avoid double counting. Keep this guard when
  changing capture.
- **Dry runs are not sends.** `GENERATE_AFTER_DATA` carries a `dryRun` flag; dry runs
  must be skipped.
- **Swipes are not calculated.** SillyTavern resolves the selected swipe before assembly;
  sent payloads never contain alternatives. No code reads `message.swipes`.
- **Composite chat key.** `getCurrentChatId()` returns only the chat file name, which can
  collide across characters. `currentChatKey()` builds `char:<avatar>:<chatId>` or
  `group:<groupId>:<chatId>` from `SillyTavern.getContext()` so captures of different
  characters/groups never mix. Enforced by `test/cache.test.mjs`.
- **Session-only, privacy-conservative.** Captured prompts live in memory only (max 20),
  are never written to `extension_settings` or disk, and are lost on reload.
- **Enabled is the master switch.** When `settings.enabled` is false, both event handlers
  capture nothing, the input button and indicator are removed from the DOM, and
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
  `globalThis.CacheEffStat` (see export at the end of `index.js`). The capture handlers
  are exported (`onChatCompletionSettingsReady`, `onGenerateAfterData`) so sends can be
  simulated from the console.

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
