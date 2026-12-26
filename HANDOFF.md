# HANDOFF.md – Cache Efficiency Statistics

## What is this project?

SillyTavern extension (plain JS, no build) that measures potential prompt caching
efficiency by comparing actually sent prompts. Every send is captured through a
read-only generate interceptor; the last two sends of the current chat are compared via
their longest common prefix. Repo: `grmp/ST-CacheEffStat`, files: `index.js`,
`index.html`, `style.css`, `manifest.json`, `test/cache.test.mjs`,
`test/settings-ui.test.mjs`, `README.md`.

## Core logic in `index.js`

| Area | Function(s) | Note |
|---|---|---|
| Settings | `defaultSettings`, `loadSettings`, `saveSettings`, `renderSettings` | UI HTML is inline in `renderSettings()` and mirrored in `index.html` (sync + control-ID check via `test/settings-ui.test.mjs`); persistence via `extension_settings.cacheEffStat` |
| Capture | `globalThis.cacheEffStatInterceptor`, `captureSentPrompt`, `serializeSentPrompt` | Registered in `manifest.json` as `generate_interceptor`. Read-only: never modifies the message array, never calls `abort`. Serializes each send as `[role:name] text` lines joined with `\n`; only `message.mes` (selected swipe), never `message.swipes`. Stores `{seq, chatId, type, timestamp, messageCount, text, length}` in the session-only `sentPrompts` array (max 20) |
| Chat identity | `currentChatId` | Via `SillyTavern.getContext().getCurrentChatId()`, fallback `'unknown'`; captures are only compared within the same chat |
| Comparison | `longestCommonPrefix`, `compareSentPrompts`, `getComparison`, `getCapturedCount` | LCP of the last two sends of the current chat = cacheable portion; prefix end = caching end; 60 chars around it (30+30, clamped). Divergence kinds: `identical`, `append`, `truncated`, `diverged` (edit/swipe/regenerate inside the previous prompt) |
| Popup | `buildStatsHtml`, `showStats`, `formatNumber`, `formatTimestamp`, `escapeHtml`, `DIVERGENCE_NOTES` | Renders via `callGenericPopup` (POPUP_TYPE.TEXT, wide+large); color-coded efficiency (green ≥80%, yellow ≥50%, red <50%); `\|` marker divides common prefix from new content; prompt content is HTML-escaped; empty state when fewer than two sends captured. `showStats` guards on `settings.enabled` before reading anything (master switch); while disabled it only logs + toastr info |
| Input button | `refreshInputButton`, `updateIndicator` | Button injected next to the message input (anchors tried in order: `#send_form .flex-container`, `#send_form`, `#input_form`, `.send-form`); optional live percentage badge fed from `getComparison()`; both removed when `settings.enabled` is false |
| Settings stats button | `updateStatsButtonState` | Toggles `cacheffstat-disabled` class + `aria-disabled` on `#cacheffstat_show_stats_button` to mirror the master switch; called from `renderSettings()` and the enabled-toggle change handler |
| Events | `APP_READY`, `CHAT_CHANGED` | `APP_READY` renders settings + adds button; `CHAT_CHANGED` re-renders settings, button and indicator (captures are per chat) |

## Important rules for further development

1. Run tests before/after changes: `node --test test/*.test.mjs`.
2. Never calculate from the live chat state — the number must come from comparing two
   actually sent prompts (LCP). An earlier version guessed from chat state and always
   showed 99–100%.
3. The interceptor must stay strictly read-only: no message modification, no `abort`.
4. Never read `message.swipes` — only `message.mes` (the selected swipe) is serialized.
5. `showStats()` must guard on `settings.enabled` first; the master switch applies to
   every entry point (interceptor, input button, settings panel, debug API).
6. The settings template in `renderSettings()` must not use `${}` interpolation for
   static text; `index.html` is compared against the raw template source. Hardcode values
   in both places.
7. Keep `CONTEXT_CHARS` (60) in sync between the constant, the README, the settings UI
   text, and the tests.
8. Debug API: `globalThis.CacheEffStat` at the end of `index.js`.

## Known design decisions

- **Why comparison instead of live-state estimation:** prompt caching serves the prefix
  of a new request when it matches a previously sent prompt. Only a real diff of two
  sent prompts shows where the cache actually breaks (edits, swipe changes,
  regenerations). Estimating from the current chat cannot see any of that.
- **Consecutive sends are compared** (last two of the current chat), because providers
  cache the most recent prompt(s). Append-only growth correctly yields
  previous-length/current-length efficiency; identical resends yield 100%.
- **Session-only storage:** full prompts can be large and privacy-sensitive; they are
  kept in memory only (max 20) and never persisted. After a reload, two new sends are
  needed before the popup shows a comparison.
- **The interceptor sees the message array**, not the provider adapter's final byte
  stream (system prompt assembly around it is not separately analyzed). This is the
  documented, stable hook (same mechanism as noc-director uses).
- **All request types are captured** (normal, regenerate, swipe, continue, quiet, ...);
  the popup shows both types so background sends are visible in the comparison.
- **Characters are the unit**, not tokens (~4 chars ≈ 1 token approximation, stated in
  README and settings UI).

## Useful commands

```bash
node --test test/*.test.mjs   # regression tests
node --check index.js          # syntax check
```
