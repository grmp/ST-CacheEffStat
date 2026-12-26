# Cache Efficiency Statistics - SillyTavern Extension

A SillyTavern extension that measures potential prompt caching efficiency by **comparing the prompts actually sent to the LLM**: every sent prompt is captured through a read-only generate interceptor, and the last two sends of the current chat are compared via their longest common prefix.

## Features

- **Real prompt comparison**: Captures every prompt SillyTavern sends (via `generate_interceptor`) and compares the most recent send with the previous one — no guessing from the live chat state
- **Longest common prefix = cacheable portion**: The shared prefix of the two sent prompts is what a provider with prompt caching can serve from cache; everything after the divergence point is new content
- **Input toolbar button**: A database icon button next to the message input opens the statistics popup
- **Live indicator**: An optional percentage badge next to the button shows the cache efficiency of the last two sends
- **Caching end context**: The popup shows 60 characters around the divergence point (the caching end), marked with a `|` divider — so you can see exactly where an edit or swipe change breaks the cache
- **Divergence classification**: Distinguishes append-only growth (ideal), identical resends (regenerate/swipe), truncations (messages removed) and real divergences (edited history)
- **Per-chat comparison**: Captures are tagged with the chat id; switching chats never mixes unrelated prompts
- **Swipe-safe**: Only the selected swipe (`message.mes`) is serialized; alternative swipes are never included
- **Session-only & read-only**: Captured prompts stay in memory, are never written to settings or disk, and the interceptor never modifies messages or aborts generation

## Installation

1. In SillyTavern, go to **Extensions → Manage Extensions**
2. Click the **Install from URL** button
3. Paste this URL: `https://github.com/grmp/ST-CacheEffStat`
4. Click **Install**
5. Enable the extension in the extensions list
6. **Reload the page** (the generate interceptor is registered on load)

## Usage

Send at least two messages in a chat. Then click the **database icon** button next to the message input (or **Extensions → Cache Efficiency Statistics → Show statistics now**) to open the comparison popup. If the live indicator is enabled, a small percentage badge next to the button shows the efficiency of the last two sends without opening the popup.

## How the Calculation Works

Prompt caching serves the **prefix** of a new request from cache when it matches a previously sent prompt. The extension mirrors that model exactly:

1. **Capture**: Every time SillyTavern sends a prompt, the read-only interceptor serializes the sent message array into one canonical string (`[role:name] text` per message, joined with newlines). Only `message.mes` — the selected swipe — is included.
2. **Compare**: The popup compares the last two sends of the current chat and computes the **longest common prefix** (LCP) of the two serialized prompts.
3. **Result**:
   - **Cacheable** = LCP length (already part of the previous prompt → potential cache hit)
   - **New (uncached)** = everything after the LCP
   - **Cache efficiency** = LCP / current prompt length
   - **Caching end** = the LCP boundary; the popup shows 60 characters around it (30 before + 30 after) with a `|` marker

### Divergence kinds

| Kind | Meaning | Efficiency |
|---|---|---|
| `append` | Previous prompt is fully contained in the current one (normal conversation growth) | previous / current length |
| `identical` | Both prompts are equal (regenerate or swipe without changes) | 100% |
| `truncated` | Current prompt is a prefix of the previous one (messages removed) | 100% |
| `diverged` | Prompts differ **inside** the previous prompt (message edited, swipe changed, regenerated content) — the cache breaks at the marked position | LCP / current length |

### Statistics shown

| Metric | Meaning |
|---|---|
| Compared sends | Sequence number, request type (normal/regenerate/swipe/...) and time of both sends |
| Messages | Message count of current vs previous send |
| Total context (current) | Characters of the current sent prompt |
| Previous prompt | Characters of the previous sent prompt |
| Cacheable (common prefix) | Characters identical in both prompts |
| New (uncached) | Characters after the divergence point |
| Cache efficiency | Cacheable / total, as a percentage |

### What is NOT calculated

- **Swipes**: Only the selected swipe text (`message.mes`) is serialized. Alternative swipes in `message.swipes` are never read. Changing a swipe changes the sent prompt at that position and moves the caching end there.
- **Tokens**: Characters are used as a proxy (roughly 4 chars ≈ 1 token). Actual provider caching depends on the provider's own tokenization and minimum cache sizes.
- **Persistence**: Captures are session-only (in-memory, last 20 sends) and are lost on reload. Nothing is written to extension settings or disk.
- **Prompt parts outside the message array**: The interceptor sees the message array SillyTavern sends; static parts assembled by the provider adapter around it are not separately analyzed.

## Settings

Found in **Extensions → Cache Efficiency Statistics**:

- **Enabled** (default: on): Master switch. When off, no prompts are captured and nothing is calculated — this applies to every entry point: the input button is removed, the interceptor captures nothing, and requesting statistics does not open the popup.
- **Show live indicator** (default: on): Displays a small percentage badge next to the input button with the cache efficiency of the last two sends in the current chat, color-coded (green ≥ 80%, yellow ≥ 50%, red < 50%).
- **Show statistics now** (button): Opens the same comparison popup as the input button. Shown as disabled while the extension is turned off.
- **How it works**: Collapsible summary of the capture-and-compare model.

## Files

- `manifest.json` - Extension metadata (registers `generate_interceptor: cacheEffStatInterceptor`)
- `index.js` - Main extension logic (all code in one file)
- `index.html` - Settings markup (mirrored into `renderSettings()` in `index.js`, enforced by `test/settings-ui.test.mjs`)
- `style.css` - Layout styling of the settings panel, input button, indicator, and popup
- `README.md` - This file
- `AGENTS.md` - Architecture and principles for contributors
- `HANDOFF.md` - Detailed handoff notes
- `package.json` - npm test script (`npm test` runs the test suite)
- `test/cache.test.mjs` - Capture/compare regression tests
- `test/settings-ui.test.mjs` - Settings UI mirror guard

## Development

```bash
node --test test/*.test.mjs   # run regression tests
node --check index.js          # syntax check
```

Debug in SillyTavern: filter the console for `[CacheEffStat]`; test hooks via `globalThis.CacheEffStat`.

## License

MIT License

## Version

1.1.0
