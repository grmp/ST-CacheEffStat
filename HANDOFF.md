# HANDOFF.md – Cache Efficiency Statistics

## What is this project?

SillyTavern extension (plain JS, no build) that measures potential prompt caching
efficiency by comparing actually sent prompts. Every send is captured through read-only
host events after context-limit truncation; the last two sends of the current chat are
compared via their longest common prefix. Repo: `grmp/ST-CacheEffStat`, files:
`index.js`, `index.html`, `style.css`, `manifest.json`, `test/cache.test.mjs`,
`test/settings-ui.test.mjs`, `README.md`.

## Core logic in `index.js`

| Area | Function(s) | Note |
|---|---|---|
| Settings | `defaultSettings`, `loadSettings`, `saveSettings`, `renderSettings` | UI HTML is inline in `renderSettings()` and mirrored in `index.html` (sync + control-ID check via `test/settings-ui.test.mjs`); persistence via `extension_settings.cacheEffStat` |
| Capture (chat completions) | `onChatCompletionSettingsReady` | Handler for `CHAT_COMPLETION_SETTINGS_READY`; reads `generateData.messages` (final list after token-budget truncation, emitted immediately before send) and `generateData.type`; read-only |
| Capture (text completions) | `onGenerateAfterData` | Handler for `GENERATE_AFTER_DATA`; reads `generateData.prompt` (final prompt string); skips `dryRun === true` and array prompts (chat-completion path duplicate — those sends are captured via the other event, so each send counts once); also accepts `generateData.messages` arrays |
| Serialization | `serializeApiMessages`, `contentToText` | OpenAI-style `{role, content}` → `[role] content` lines joined with `\n`; multimodal content arrays contribute text parts only. Sent payloads contain selected swipes only |
| Chat identity | `currentChatKey` | Composite key `char:<avatar>:<chatId>` / `group:<groupId>:<chatId>` from `SillyTavern.getContext()`; `getCurrentChatId()` alone collides across characters with same-named chat files |
| Store | `captureSentPrompt`, `sentPrompts` | Session-only in-memory array (max 20): `{seq, chatKey, type, timestamp, messageCount, text, length}`; never persisted |
| Comparison | `longestCommonPrefix`, `compareSentPrompts`, `getComparison`, `getCapturedCount` | LCP of the last two sends of the current chat = cacheable portion; prefix end = caching end; 60 chars around it (30+30, clamped). Divergence kinds: `identical`, `append`, `truncated`, `diverged` (edit/swipe/regenerate/context truncation inside the previous prompt) |
| Popup | `buildStatsHtml`, `showStats`, `formatNumber`, `formatTimestamp`, `escapeHtml`, `DIVERGENCE_NOTES` | Renders via `callGenericPopup` (POPUP_TYPE.TEXT, wide+large); color-coded efficiency (green ≥80%, yellow ≥50%, red <50%); `\|` marker divides common prefix from new content; prompt content is HTML-escaped; empty state when fewer than two sends captured. `showStats` guards on `settings.enabled` first (master switch); while disabled it only logs + toastr info |
| Input button | `refreshInputButton`, `updateIndicator` | Button injected next to the message input (anchors tried in order: `#send_form .flex-container`, `#send_form`, `#input_form`, `.send-form`); optional live percentage badge fed from `getComparison()`; both removed when `settings.enabled` is false |
| Settings stats button | `updateStatsButtonState` | Toggles `cacheffstat-disabled` class + `aria-disabled` on `#cacheffstat_show_stats_button` to mirror the master switch; called from `renderSettings()` and the enabled-toggle change handler |
| Events | `APP_READY`, `CHAT_CHANGED` + the two capture events | `APP_READY` renders settings + adds button; `CHAT_CHANGED` re-renders settings, button and indicator (captures are per chat) |

## Important rules for further development

1. Run tests before/after changes: `node --test test/*.test.mjs`.
2. Never calculate from the live chat state, and never capture at the generate
   interceptor or any other pre-truncation pipeline stage — the number must come from
   comparing two actually sent, post-truncation prompts (LCP). History: v1 estimated
   from chat state (always 99–100%); v1.1 captured at the interceptor, which runs before
   token-budget truncation and compared prompts that were never sent on context overflow.
3. Capture must stay read-only: no `generateData` modification, no global wrapping
   (no fetch hooks), no interference with generation.
4. Capture each send exactly once: keep the array-prompt filter in
   `onGenerateAfterData` and the `dryRun` skip.
5. Never read `message.swipes`; sent payloads contain selected swipes only.
6. Keep the composite chat key (`currentChatKey`); plain `getCurrentChatId()` collides
   across characters.
7. `showStats()` must guard on `settings.enabled` first; the master switch applies to
   every entry point (both event handlers, input button, settings panel, debug API).
8. The settings template in `renderSettings()` must not use `${}` interpolation for
   static text; `index.html` is compared against the raw template source. Hardcode values
   in both places.
9. Keep `CONTEXT_CHARS` (60) in sync between the constant, the README, the settings UI
   text, and the tests.
10. Debug API: `globalThis.CacheEffStat` at the end of `index.js`.

## Known design decisions

- **Why host events instead of the generate interceptor:** the interceptor receives
  `coreChat` before world-info injection and token-budget message selection
  (script.js `Generate`: `runGenerationInterceptors` runs first, truncation afterwards).
  On context overflow the interceptor state is not the sent prompt. The events used now
  fire with the final payload: `CHAT_COMPLETION_SETTINGS_READY` immediately before the
  request fetch (openai.js `sendOpenAIRequest`), `GENERATE_AFTER_DATA` with the assembled
  text-completion prompt and an explicit `dryRun` flag (script.js `Generate`).
- **Consecutive sends are compared** (last two of the current chat), because providers
  cache the most recent prompt(s). Append-only growth correctly yields
  previous-length/current-length efficiency; identical resends yield 100%; context
  truncation dropping old messages shows as `diverged` with the caching end at the real
  shift position.
- **Session-only storage:** full prompts can be large and privacy-sensitive; they are
  kept in memory only (max 20) and never persisted. After a reload, two new sends are
  needed before the popup shows a comparison.
- **All sends are captured**, including background requests (summarization, connection
  tests); `generateData.type` is displayed when available so these are recognizable. No
  filtering by type (the text-completion event does not reliably carry one).
- **Characters are the unit**, not tokens (~4 chars ≈ 1 token approximation, stated in
  README and settings UI).

## Useful commands

```bash
node --test test/*.test.mjs   # regression tests
node --check index.js          # syntax check
```
