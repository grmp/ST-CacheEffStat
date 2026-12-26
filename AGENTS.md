# AGENTS.md – Cache Efficiency Statistics (SillyTavern Extension)

## Goal

Cache Efficiency Statistics is a third-party extension for SillyTavern. It calculates the
potential prompt caching efficiency of the current chat — how much of the context would be
a cache hit on the next request — and surfaces the result through a button next to the
message input and a settings panel.

## Basic architecture

- **No build step, no framework.** Pure JavaScript, loaded via `manifest.json`
  (`"js": "index.js"`). Entry point is `index.js` (all logic in one file).
- **SillyTavern host APIs** are imported as ES modules from `../../../../script.js`,
  `scripts/extensions.js`, `scripts/popup.js`. In tests these imports are stripped via
  regex and replaced with VM stubs.
- **Event-driven:** `APP_READY` renders the settings UI and adds the input button.
  `CHAT_CHANGED` re-renders both. `MESSAGE_RECEIVED` / `MESSAGE_EDITED` /
  `MESSAGE_DELETED` refresh the live indicator.
- **Central data flow:**
  1. `buildPromptSegments()` – flattens `chat[]` into per-message segments with start/end
     offsets and a concatenated `fullText`. Only `message.mes` (the selected swipe) is
     read; `message.swipes` alternatives are never touched.
  2. `calculateCacheStats()` – treats everything except the latest segment as cacheable,
     computes efficiency, and extracts 60 chars around the caching end boundary.
  3. `buildStatsHtml()` / `showStats()` – renders the popup via `callGenericPopup`.
  4. `refreshInputButton()` / `updateIndicator()` – manage the input toolbar button and
     the optional live percentage badge.

## Principles

- **Swipes are not calculated.** Only the selected message text (`message.mes`) counts.
  The `swipes` array on a message object is never read. This is enforced by
  `test/cache.test.mjs` ("swipes are not calculated").
- **Characters as token proxy.** The calculation uses character counts, not tokens
  (roughly 4 chars ≈ 1 token). The README and the settings UI state this limitation
  explicitly. Actual provider caching depends on the provider's tokenization and minimum
  cache sizes.
- **Conservative display.** The caching end context shows exactly 60 characters (30
  before + 30 after the boundary), clamped at text start/end. The `|` marker in the popup
  divides cacheable from new content. Message content is HTML-escaped via `escapeHtml`.
- **Enabled is the master switch.** When `settings.enabled` is false, the input button
  and indicator are removed from the DOM and no statistics are collected. `showStats()`
  guards on `settings.enabled` before reading any chat content — no statistics popup is
  calculated or opened while disabled, regardless of which UI triggered the call (input
  button, settings panel, debug API); a toastr info explains the state.
  `updateStatsButtonState()` renders the settings panel's "Show statistics now" button
  as disabled (`cacheffstat-disabled` class + `aria-disabled`) while the extension is off.
- **No new dependencies.** The extension stays plain JS without a build.

## Development workflow

- **Tests:** `node --test test/*.test.mjs` (Node test runner, VM-based host stubs, no DOM
  needed). `node --check index.js` for syntax.
- **Local structure:** `index.js` (all logic), `index.html` (settings markup, mirrored in
  `renderSettings()` in `index.js` — sync enforced by `test/settings-ui.test.mjs`),
  `style.css` (layout styling, loaded via `manifest.json` `css`/`dark_css`),
  `manifest.json`, `test/cache.test.mjs`, `test/settings-ui.test.mjs`.
- **Debugging in SillyTavern:** filter the console for `[CacheEffStat]`; test hooks via
  `globalThis.CacheEffStat` (see export at the end of `index.js`).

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
