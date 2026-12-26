# HANDOFF.md – Cache Efficiency Statistics

## What is this project?

SillyTavern extension (plain JS, no build) that calculates potential prompt caching
efficiency from the chat history and shows it via a button next to the message input.
Repo: `grmp/ST-CacheEffStat`, branch `main`, files: `index.js`, `index.html`, `style.css`,
`manifest.json`, `test/cache.test.mjs`, `test/settings-ui.test.mjs`, `README.md`.

## Core logic in `index.js`

| Area | Function(s) | Note |
|---|---|---|
| Settings | `defaultSettings`, `loadSettings`, `saveSettings`, `renderSettings` | UI HTML is inline in `renderSettings()` and mirrored in `index.html` (sync + control-ID check via `test/settings-ui.test.mjs`); persistence via `extension_settings.cacheEffStat` |
| Prompt model | `buildPromptSegments`, `getMessageText` | Flattens `chat[]` into segments with start/end offsets and a concatenated `fullText`; messages separated by `\n`; only `message.mes` is read, never `message.swipes` |
| Calculation | `calculateCacheStats` | Everything except the latest segment is cacheable; efficiency = cacheable/total; extracts 60 chars around the caching end (30 before + 30 after, clamped at text edges) |
| Popup | `buildStatsHtml`, `showStats`, `formatNumber`, `escapeHtml` | Renders via `callGenericPopup` (POPUP_TYPE.TEXT, wide+large); color-coded efficiency (green ≥80%, yellow ≥50%, red <50%); `\| ` marker divides cacheable from new content; message content is HTML-escaped. `showStats` guards on `settings.enabled` before reading chat content (master switch); while disabled it only logs + toastr info |
| Settings stats button | `updateStatsButtonState` | Toggles `cacheffstat-disabled` class + `aria-disabled` on `#cacheffstat_show_stats_button` to mirror the master switch; called from `renderSettings()` and the enabled-toggle change handler |
| Input button | `refreshInputButton`, `updateIndicator` | Button injected next to the message input (anchors tried in order: `#send_form .flex-container`, `#send_form`, `#input_form`, `.send-form`); optional live percentage badge; both removed when `settings.enabled` is false |
| Events | `APP_READY`, `CHAT_CHANGED`, `MESSAGE_RECEIVED`, `MESSAGE_EDITED`, `MESSAGE_DELETED` | `APP_READY` renders settings + adds button; `CHAT_CHANGED` re-renders both; message events refresh the indicator only |

## Important rules for further development

1. Run tests before/after changes: `node --test test/*.test.mjs`.
2. Never read `message.swipes` — only `message.mes` (the selected swipe) counts.
3. The settings template in `renderSettings()` must not use `${}` interpolation for
   static text; `index.html` is compared against the raw template source. Hardcode values
   in both places.
4. Keep `CONTEXT_CHARS` (60) in sync between the constant, the README, the settings UI
   text, and the tests.
5. `showStats()` must guard on `settings.enabled` before any chat content is read; the
   master switch applies to every entry point (input button, settings panel, debug API),
   not just the input button. Keep `updateStatsButtonState()` in sync with the toggle.
6. Debug API: `globalThis.CacheEffStat` at the end of `index.js`.

## Known design decisions

- The cache model is deliberately simple: everything except the latest message is treated
  as a potential cache hit. This approximates real prompt caching where the prompt prefix
  is reused across turns. It does not reconstruct SillyTavern's full prompt assembly
  (system prompt, character card, lorebook) — only chat messages are counted.
- Characters are the unit, not tokens. The README and settings UI state the ~4 chars ≈ 1
  token approximation and that provider-side caching depends on the provider.
- The input button anchor uses a fallback chain because SillyTavern themes differ in
  their DOM structure around the send form.
- The live indicator updates on `CHAT_CHANGED` and message events but does not poll;
  it reflects the state at the last event.

## Useful commands

```bash
node --test test/*.test.mjs   # regression tests
node --check index.js          # syntax check
```
