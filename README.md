# Cache Efficiency Statistics - SillyTavern Extension

A SillyTavern extension that calculates the potential prompt caching efficiency of the current chat and displays it via a button next to the message input.

## Features

- **Cache efficiency calculation**: Analyzes the chat history and calculates what percentage of the context would be a cache hit on the next request (everything except the latest message is treated as potentially cacheable)
- **Input toolbar button**: A database icon button next to the message input opens the statistics popup
- **Live indicator**: An optional percentage badge next to the button shows the current cache efficiency at a glance
- **Caching end context**: The popup shows 60 characters around the caching end boundary (the point where cacheable content ends and new content begins), marked with a `|` divider
- **Swipe-safe**: Alternative message versions (swipes) are not calculated; only the selected message text counts
- **On/off toggle**: The extension can be enabled/disabled from its settings panel or the input button can be hidden

## Installation

1. In SillyTavern, go to **Extensions → Manage Extensions**
2. Click the **Install from URL** button
3. Paste this URL: `https://github.com/grmp/ST-CacheEffStat`
4. Click **Install**
5. Enable the extension in the extensions list

## Usage

Once enabled, a **database icon** button appears next to the message input area. Click it to open the statistics popup. If the live indicator is enabled, a small percentage badge next to the button shows the current cache efficiency without opening the popup.

The extension can be turned on/off and configured in **Extensions → Cache Efficiency Statistics**.

## How the Calculation Works

The extension models prompt caching as follows:

- When a request is sent to the LLM, the prompt consists of all chat messages plus the new user input.
- A provider with prompt caching stores the prompt prefix. On the next request, everything that matches the previous prompt is a **cache hit** (cheaper).
- The extension treats **everything except the latest message** as potentially cacheable, because that content was already part of previous requests.
- The **latest message** is the new, uncached content.
- The boundary between the two is the **caching end**.

### Statistics shown

| Metric | Meaning |
|---|---|
| Messages | Number of messages in the chat (selected swipes only) |
| Last message | Role of the latest message (user / assistant / system) |
| Total context | Sum of all message characters |
| Cacheable | Characters before the caching end (potential cache hits) |
| New (uncached) | Characters in the latest message |
| Cache efficiency | Cacheable / total, as a percentage |

### Caching end context

The popup displays 60 characters around the caching end — 30 characters of cacheable content, a `|` marker, and 30 characters of new content — so you can see exactly where the boundary falls in the actual text.

### What is NOT calculated

- **Swipes**: Only the selected message text (`message.mes`) is used. Alternative swipes stored in `message.swipes` are ignored.
- **Tokens**: Characters are used as a proxy (roughly 4 chars ≈ 1 token). Actual provider caching depends on the provider's own tokenization and minimum cache sizes.
- **System prompt / character card / lorebook**: Only chat messages are counted, not the full prompt assembly that SillyTavern builds.

## Settings

Found in **Extensions → Cache Efficiency Statistics**:

- **Enabled** (default: on): Shows/hides the input toolbar button. When off, nothing is calculated — this master switch applies to every entry point: the input button is removed, and requesting statistics (e.g. via the settings panel or the debug API) does not read chat content or open the popup.
- **Show live indicator** (default: on): Displays a small percentage badge next to the input button, color-coded by efficiency (green ≥ 80%, yellow ≥ 50%, red < 50%). Updates on chat change and message events.
- **Show statistics now** (button): Opens the same statistics popup as the input button. Shown as disabled while the extension is turned off.
- **How it works**: Collapsible summary of the calculation model.

## Files

- `manifest.json` - Extension metadata
- `index.js` - Main extension logic (all code in one file)
- `index.html` - Settings markup (mirrored into `renderSettings()` in `index.js`, enforced by `test/settings-ui.test.mjs`)
- `style.css` - Layout styling of the settings panel, input button, indicator, and popup
- `README.md` - This file
- `AGENTS.md` - Architecture and principles for contributors
- `HANDOFF.md` - Detailed handoff notes
- `package.json` - npm test script (`npm test` runs the test suite)
- `test/cache.test.mjs` - Cache calculation regression tests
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

1.0.0
