// Cache Efficiency Statistics Extension for SillyTavern
// Compares actually sent prompts to measure potential prompt caching efficiency

const MODULE_NAME = 'CacheEffStat';

// Extension settings key in extension_settings
const SETTINGS_KEY = 'cacheEffStat';

// Number of characters shown around the caching end boundary
const CONTEXT_CHARS = 60;

// Maximum number of sent prompts kept in memory (session-only)
const MAX_CAPTURED_PROMPTS = 20;

// Default settings
const defaultSettings = {
    // Master switch: when off, no prompts are captured and no
    // statistics are calculated.
    enabled: true,
    // Show a small live indicator next to the input button with the
    // cache efficiency of the last two sends in the current chat.
    showIndicator: true,
};

// Current settings (loaded from extension_settings)
let settings = { ...defaultSettings };

// In-memory capture store, session-only. Prompt content is never
// persisted to extension settings or disk. Each entry: {
//   seq, chatKey, type, timestamp, messageCount, text, length }
const sentPrompts = [];
let captureCounter = 0;

// Import required modules
// Note: Third-party extensions are in public/scripts/extensions/third-party/NAME/
// So we need to go up 4 levels to reach public/
import {
    saveSettingsDebounced,
} from '../../../../script.js';

import {
    extension_settings,
} from '../../../../scripts/extensions.js';

import {
    eventSource,
    event_types,
} from '../../../../scripts/events.js';

import {
    callGenericPopup,
    POPUP_TYPE,
} from '../../../../scripts/popup.js';

console.log(`[${MODULE_NAME}] All imports successful`);

/**
 * Loads settings from extension_settings
 */
function loadSettings() {
    if (extension_settings && extension_settings[SETTINGS_KEY]) {
        settings = { ...defaultSettings, ...extension_settings[SETTINGS_KEY] };
        console.log(`[${MODULE_NAME}] Settings loaded`, settings);
    } else {
        settings = { ...defaultSettings };
        console.log(`[${MODULE_NAME}] Using default settings`, settings);
    }
}

/**
 * Saves current settings to extension_settings
 */
function saveSettings() {
    if (extension_settings) {
        extension_settings[SETTINGS_KEY] = { ...settings };
        saveSettingsDebounced();
        console.log(`[${MODULE_NAME}] Settings saved`, settings);
    }
}

/**
 * Returns a composite key for the current chat: character (or group)
 * identity plus chat id. getCurrentChatId() alone is only the chat file
 * name, which can collide across characters; the composite key keeps
 * captures of different characters and groups strictly separated.
 */
function currentChatKey() {
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        if (!ctx) return 'unknown';
        const chatId = String(ctx.getCurrentChatId?.() || ctx.chatId || 'unknown');
        const groupId = ctx.groupId;
        if (groupId !== undefined && groupId !== null && groupId !== '') {
            return `group:${groupId}:${chatId}`;
        }
        const character = ctx.characters?.[ctx.characterId];
        const characterKey = character?.avatar || character?.name || String(ctx.characterId ?? 'unknown');
        return `char:${characterKey}:${chatId}`;
    } catch {
        return 'unknown';
    }
}

/**
 * Flattens an OpenAI-style message content to plain text. String content
 * is used as-is; multimodal content arrays contribute their text parts
 * (image/audio parts carry no cacheable text).
 */
function contentToText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map(part => (part && typeof part.text === 'string') ? part.text : '').join('');
    }
    return '';
}

/**
 * Serializes an OpenAI-style messages array ({role, content}) into one
 * canonical string. Only the content that is actually sent is included:
 * SillyTavern resolves swipes before assembly, so alternative swipes never
 * appear in these payloads.
 */
function serializeApiMessages(messages) {
    const parts = [];
    for (const m of messages) {
        if (!m || typeof m !== 'object') continue;
        const role = typeof m.role === 'string' && m.role ? m.role : 'unknown';
        parts.push(`[${role}] ${contentToText(m.content)}`);
    }
    return parts.join('\n');
}

/**
 * Length of the longest common prefix of two strings, in characters.
 */
function longestCommonPrefix(a, b) {
    const max = Math.min(a.length, b.length);
    let i = 0;
    while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    return i;
}

/**
 * Stores one sent prompt in the session-only capture store and refreshes
 * the live indicator.
 */
function captureSentPrompt(text, { type = 'unknown', messageCount = null } = {}) {
    if (typeof text !== 'string') return;
    captureCounter++;
    sentPrompts.push({
        seq: captureCounter,
        chatKey: currentChatKey(),
        type,
        timestamp: Date.now(),
        messageCount,
        text,
        length: text.length,
    });
    while (sentPrompts.length > MAX_CAPTURED_PROMPTS) sentPrompts.shift();
    console.log(`[${MODULE_NAME}] Captured send #${captureCounter}: ${text.length} chars, type=${type}`);
    updateIndicator();
}

/**
 * Handler for CHAT_COMPLETION_SETTINGS_READY. SillyTavern emits this with
 * the final generate_data immediately before sending a chat completion
 * request: generate_data.messages is the message list AFTER context-limit
 * truncation and prompt assembly. Read-only observation.
 */
function onChatCompletionSettingsReady(generateData) {
    if (!settings.enabled) return;
    try {
        if (!generateData || !Array.isArray(generateData.messages)) return;
        captureSentPrompt(serializeApiMessages(generateData.messages), {
            type: typeof generateData.type === 'string' && generateData.type ? generateData.type : 'unknown',
            messageCount: generateData.messages.length,
        });
    } catch (error) {
        console.warn(`[${MODULE_NAME}] Failed to capture chat completion prompt`, error);
    }
}

/**
 * Handler for GENERATE_AFTER_DATA. SillyTavern emits this with the final
 * generate_data for text completion requests (generate_data.prompt is the
 * assembled prompt string after context-limit truncation). The second
 * argument is the dryRun flag: dry runs are not sent and are skipped.
 *
 * The chat-completion path emits this event too, but with an array prompt;
 * those sends are captured via CHAT_COMPLETION_SETTINGS_READY instead, so
 * array prompts are skipped here to capture every send exactly once.
 */
function onGenerateAfterData(generateData, dryRun) {
    if (!settings.enabled) return;
    if (dryRun === true) return;
    try {
        if (!generateData || typeof generateData !== 'object') return;
        if (Array.isArray(generateData.prompt)) return;
        let text = null;
        let messageCount = null;
        if (typeof generateData.prompt === 'string') {
            text = generateData.prompt;
        } else if (Array.isArray(generateData.messages)) {
            text = serializeApiMessages(generateData.messages);
            messageCount = generateData.messages.length;
        }
        if (text === null) return;
        captureSentPrompt(text, {
            type: typeof generateData.type === 'string' && generateData.type ? generateData.type : 'unknown',
            messageCount,
        });
    } catch (error) {
        console.warn(`[${MODULE_NAME}] Failed to capture text completion prompt`, error);
    }
}

/**
 * Compares two captured sends. The longest common prefix is the cacheable
 * portion: a provider with prompt caching can serve it from the cached
 * previous prompt. Everything after the prefix end is new content; the
 * prefix end is the caching end.
 *
 * divergence kinds:
 * - identical:  both prompts are equal (e.g. regenerate without changes)
 * - append:     the previous prompt is a strict prefix of the current one
 * - truncated:  the current prompt is a strict prefix of the previous one
 * - diverged:   the prompts differ inside the previous prompt (message
 *               edited, swipe changed, regenerated content, or context
 *               truncation dropping old messages)
 */
function compareSentPrompts(current, previous) {
    const lcp = longestCommonPrefix(current.text, previous.text);
    const totalChars = current.length;
    const cacheableChars = lcp;
    const newChars = totalChars - lcp;
    const efficiency = totalChars > 0 ? (cacheableChars / totalChars) * 100 : 0;

    let divergence;
    if (current.text === previous.text) divergence = 'identical';
    else if (lcp === previous.length && totalChars > previous.length) divergence = 'append';
    else if (lcp === totalChars && totalChars < previous.length) divergence = 'truncated';
    else divergence = 'diverged';

    // Extract CONTEXT_CHARS characters around the caching end boundary:
    // half before (end of the common prefix), half after (divergence).
    const half = Math.floor(CONTEXT_CHARS / 2);
    const contextStart = Math.max(0, lcp - half);
    const contextEnd = Math.min(totalChars, lcp + half);

    return {
        totalChars,
        previousLength: previous.length,
        cacheableChars,
        newChars,
        efficiency,
        cachingEnd: lcp,
        contextBefore: current.text.slice(contextStart, lcp),
        contextAfter: current.text.slice(lcp, contextEnd),
        divergence,
        currentSeq: current.seq,
        previousSeq: previous.seq,
        currentType: current.type,
        previousType: previous.type,
        currentTimestamp: current.timestamp,
        previousTimestamp: previous.timestamp,
        currentMessageCount: current.messageCount,
        previousMessageCount: previous.messageCount,
    };
}

/**
 * Comparison of the last two sends of the current chat, or null when
 * fewer than two prompts were captured for it this session.
 */
function getComparison() {
    const key = currentChatKey();
    const mine = sentPrompts.filter(p => p.chatKey === key);
    if (mine.length < 2) return null;
    return compareSentPrompts(mine[mine.length - 1], mine[mine.length - 2]);
}

/**
 * Number of prompts captured this session for the current chat.
 */
function getCapturedCount() {
    const key = currentChatKey();
    return sentPrompts.filter(p => p.chatKey === key).length;
}

/**
 * Formats a number with thousands separators.
 */
function formatNumber(n) {
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Formats a timestamp as local time for the comparison header.
 */
function formatTimestamp(ts) {
    try {
        return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
        return '?';
    }
}

/**
 * Escapes text for safe use in HTML.
 */
function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const DIVERGENCE_NOTES = {
    append: 'Append-only: the previous prompt is fully contained in the current one — ideal for caching.',
    identical: 'Identical prompts (e.g. regenerate or swipe without changes) — fully cacheable.',
    truncated: 'The current prompt is a prefix of the previous one (messages were removed) — fully cacheable.',
    diverged: 'The prompts diverge inside the previous prompt (message edited, swipe changed, regenerated, or old messages dropped by context truncation) — the cache breaks at the marked position.',
};

/**
 * Builds the HTML for the statistics popup. `comparison` is null when
 * fewer than two sends were captured for the current chat.
 */
function buildStatsHtml(comparison, capturedCount) {
    if (!comparison) {
        return `<div class="cacheffstat-popup">
            <p>Not enough data for a comparison in this chat yet.</p>
            <p>Captured sends this session: ${formatNumber(capturedCount)}. At least two sent prompts are needed — send another message and reopen this popup.</p>
            <small>Captures are session-only and are lost on reload. The extension observes the final prompts SillyTavern sends through read-only host events, after context-limit truncation.</small>
        </div>`;
    }

    const efficiencyClass = comparison.efficiency >= 80 ? 'cacheffstat-good'
        : comparison.efficiency >= 50 ? 'cacheffstat-medium'
        : 'cacheffstat-low';

    // Visible marker for the boundary between before/after context.
    const before = escapeHtml(comparison.contextBefore);
    const after = escapeHtml(comparison.contextAfter);

    return `<div class="cacheffstat-popup">
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Compared sends</span>
            <span>#${comparison.currentSeq} (${escapeHtml(comparison.currentType)}, ${formatTimestamp(comparison.currentTimestamp)}) vs #${comparison.previousSeq} (${escapeHtml(comparison.previousType)}, ${formatTimestamp(comparison.previousTimestamp)})</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Messages</span>
            <span>${comparison.currentMessageCount ?? '?'} vs ${comparison.previousMessageCount ?? '?'}</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Total context (current)</span>
            <span>${formatNumber(comparison.totalChars)} chars</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Previous prompt</span>
            <span>${formatNumber(comparison.previousLength)} chars</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Cacheable (common prefix)</span>
            <span>${formatNumber(comparison.cacheableChars)} chars</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">New (uncached)</span>
            <span>${formatNumber(comparison.newChars)} chars</span>
        </div>
        <div class="cacheffstat-row cacheffstat-efficiency ${efficiencyClass}">
            <span class="cacheffstat-label">Cache efficiency</span>
            <span><strong>${comparison.efficiency.toFixed(1)}%</strong></span>
        </div>
        <div class="cacheffstat-note">${DIVERGENCE_NOTES[comparison.divergence]}</div>
        <hr class="sysHR">
        <div class="cacheffstat-boundary-label">Around caching end (char ${formatNumber(comparison.cachingEnd)}):</div>
        <div class="cacheffstat-boundary"><span class="cacheffstat-before">${before}</span><span class="cacheffstat-marker">|</span><span class="cacheffstat-after">${after}</span></div>
        <small>The <span class="cacheffstat-marker">|</span> marks where the two sent prompts diverge: everything before it was already part of the previous prompt (potential cache hit), everything after is new. Only selected swipes are ever sent, so alternatives never appear here. Captures are session-only; characters are a proxy for tokens (roughly 4 chars ≈ 1 token).</small>
    </div>`;
}

/**
 * Opens the statistics popup. Respects the master switch: when the
 * extension is disabled, no prompt content is read and no statistics are
 * calculated, regardless of which UI triggered the call.
 */
async function showStats() {
    if (!settings.enabled) {
        console.warn(`[${MODULE_NAME}] Statistics requested while extension is disabled`);
        if (typeof toastr !== 'undefined') {
            toastr.info('Cache Efficiency Statistics is disabled. Enable it in the extension settings.', MODULE_NAME);
        }
        return;
    }
    await callGenericPopup(buildStatsHtml(getComparison(), getCapturedCount()), POPUP_TYPE.TEXT, '', { wide: true, large: true });
}

/**
 * Updates the small live indicator next to the input button from the
 * comparison of the last two sends in the current chat.
 */
function updateIndicator() {
    if (typeof document === 'undefined') return;
    const indicator = document.getElementById('cacheffstat-indicator');
    if (!indicator) return;
    if (!settings.enabled || !settings.showIndicator) {
        indicator.style.display = 'none';
        return;
    }
    const comparison = getComparison();
    if (!comparison) {
        indicator.style.display = 'none';
        return;
    }
    indicator.style.display = '';
    indicator.textContent = `${comparison.efficiency.toFixed(0)}%`;
    indicator.title = `Cache efficiency of the last two sends: ${comparison.efficiency.toFixed(1)}% (${formatNumber(comparison.cacheableChars)} of ${formatNumber(comparison.totalChars)} chars common prefix)`;
    indicator.className = 'cacheffstat-indicator '
        + (comparison.efficiency >= 80 ? 'cacheffstat-good'
            : comparison.efficiency >= 50 ? 'cacheffstat-medium'
            : 'cacheffstat-low');
}

/**
 * Adds or removes the input toolbar button based on settings.
 */
function refreshInputButton() {
    if (typeof document === 'undefined') return;
    const existing = document.getElementById('cacheffstat-button');
    if (!settings.enabled) {
        existing?.remove();
        const indicator = document.getElementById('cacheffstat-indicator');
        indicator?.remove();
        return;
    }
    if (existing) {
        updateIndicator();
        return;
    }

    // Find the input toolbar: prefer the send form's button row, fall back
    // to the form itself. SillyTavern themes differ, so try several anchors.
    const anchors = [
        document.querySelector('#send_form .flex-container'),
        document.querySelector('#send_form'),
        document.querySelector('#input_form'),
        document.querySelector('.send-form'),
    ];
    const anchor = anchors.find(el => el);
    if (!anchor) {
        console.warn(`[${MODULE_NAME}] Input toolbar anchor not found; button not added`);
        return;
    }

    const button = document.createElement('div');
    button.id = 'cacheffstat-button';
    button.className = 'cacheffstat-button menu_button menu_button_icon';
    button.title = 'Cache efficiency statistics';
    button.innerHTML = '<i class="fa-solid fa-database"></i>';
    button.addEventListener('click', () => { showStats(); });

    const indicator = document.createElement('span');
    indicator.id = 'cacheffstat-indicator';
    indicator.className = 'cacheffstat-indicator';

    const wrapper = document.createElement('div');
    wrapper.className = 'cacheffstat-wrapper';
    wrapper.appendChild(button);
    wrapper.appendChild(indicator);

    anchor.appendChild(wrapper);
    updateIndicator();
    console.log(`[${MODULE_NAME}] Input button added`);
}

/**
 * Reflects the master switch on the "Show statistics now" button in the
 * settings panel: when the extension is disabled, the button is shown as
 * disabled. The click path is additionally guarded in showStats().
 */
function updateStatsButtonState() {
    if (typeof document === 'undefined') return;
    const statsButton = document.getElementById('cacheffstat_show_stats_button');
    if (!statsButton) return;
    const disabled = !settings.enabled;
    statsButton.classList.toggle('cacheffstat-disabled', disabled);
    statsButton.setAttribute('aria-disabled', String(disabled));
    statsButton.title = disabled
        ? 'Enable the extension to show statistics'
        : 'Show cache efficiency statistics';
}

/**
 * Renders the extension settings UI into the extensions panel.
 */
async function renderSettings() {
    const container = document.querySelector('#cacheffstat-settings');
    if (!container) {
        console.warn(`[${MODULE_NAME}] Settings container not found`);
        return;
    }

    // Build HTML inline (mirrored in index.html; sync enforced by
    // test/settings-ui.test.mjs).
    container.innerHTML = `<div class="cacheffstat-settings">
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Cache Efficiency Statistics</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <div class="marginBot5">
                <label class="checkbox_label" for="cacheffstat_enabled">
                    <input id="cacheffstat_enabled" type="checkbox">
                    <span>Enabled</span>
                </label>
                <small>Shows a button next to the message input that opens cache efficiency statistics. When off, no prompts are captured and nothing is calculated.</small>
            </div>
            <div class="marginBot5">
                <label class="checkbox_label" for="cacheffstat_show_indicator">
                    <input id="cacheffstat_show_indicator" type="checkbox">
                    <span>Show live indicator</span>
                </label>
                <small>Displays a small percentage badge next to the input button with the cache efficiency of the last two sent prompts in this chat.</small>
            </div>
            <hr class="sysHR">
            <div class="marginBot5">
                <div id="cacheffstat_show_stats_button" class="menu_button menu_button_icon">
                    <i class="fa-solid fa-chart-pie"></i>
                    <span>Show statistics now</span>
                </div>
                <small>Opens the same statistics popup as the input button.</small>
            </div>
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b><i class="fa-solid fa-circle-info"></i> How it works</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <ul class="margin0">
                        <li>The extension observes the final prompts SillyTavern is about to send through two read-only host events (chat completions and text completions) — captured after context-limit truncation and prompt assembly. It never modifies messages and never interferes with generation.</li>
                        <li>Each sent prompt is kept in memory for this session only. The popup compares the last two sends of the current chat.</li>
                        <li>The longest common prefix of the two prompts is the cacheable portion; everything after the divergence point (the <b>caching end</b>) is new content.</li>
                        <li>The popup shows 60 characters around the caching end so you can see exactly where the prompts diverge — for example after editing a message, changing a swipe, or when context truncation drops old messages.</li>
                        <li>Only selected swipes are ever sent, so alternative swipes never appear in the comparison.</li>
                        <li>All sends are captured, including background requests (e.g. summarization); the request type is shown when available.</li>
                        <li>Captured prompts are never written to settings or disk and are lost on reload. Characters are a proxy for tokens (roughly 4 chars ≈ 1 token); actual provider caching depends on the provider.</li>
                    </ul>
                </div>
            </div>
        </div>
    </div>
</div>`;

    // Wire up controls
    const enabledInput = container.querySelector('#cacheffstat_enabled');
    if (enabledInput) {
        enabledInput.checked = settings.enabled;
        enabledInput.addEventListener('change', () => {
            settings.enabled = enabledInput.checked;
            saveSettings();
            refreshInputButton();
            updateStatsButtonState();
            updateIndicator();
        });
    }

    const indicatorInput = container.querySelector('#cacheffstat_show_indicator');
    if (indicatorInput) {
        indicatorInput.checked = settings.showIndicator;
        indicatorInput.addEventListener('change', () => {
            settings.showIndicator = indicatorInput.checked;
            saveSettings();
            updateIndicator();
        });
    }

    const statsButton = container.querySelector('#cacheffstat_show_stats_button');
    if (statsButton) {
        statsButton.addEventListener('click', () => { showStats(); });
    }
    updateStatsButtonState();
}

// Initialize settings
loadSettings();

// Capture sent prompts through SillyTavern's read-only host events. Both
// carry the final request data after context-limit truncation:
// - CHAT_COMPLETION_SETTINGS_READY: generate_data.messages (chat completions)
// - GENERATE_AFTER_DATA: generate_data.prompt (text completions; dryRun flag)
eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, onChatCompletionSettingsReady);
eventSource.on(event_types.GENERATE_AFTER_DATA, onGenerateAfterData);

// Add settings panel to extensions menu and the input button on app ready
eventSource.on(event_types.APP_READY, async () => {
    const extensionsMenu = document.getElementById('extensions_settings');
    if (extensionsMenu) {
        const settingsButton = document.createElement('div');
        settingsButton.id = 'cacheffstat-settings';
        extensionsMenu.appendChild(settingsButton);
        await renderSettings();
    }
    refreshInputButton();
});

// Refresh UI on chat change: captures are compared per chat, so the
// indicator and stats depend on which chat is open.
eventSource.on(event_types.CHAT_CHANGED, async () => {
    const container = document.querySelector('#extensions_settings #cacheffstat-settings');
    if (container) {
        await renderSettings();
    }
    refreshInputButton();
    updateIndicator();
});

console.log(`[${MODULE_NAME}] Extension initialized successfully`);

// Export for debugging and tests
if (typeof globalThis !== 'undefined') {
    globalThis.CacheEffStat = {
        MODULE_NAME,
        serializeApiMessages,
        contentToText,
        longestCommonPrefix,
        captureSentPrompt,
        compareSentPrompts,
        getComparison,
        getCapturedCount,
        currentChatKey,
        onChatCompletionSettingsReady,
        onGenerateAfterData,
        buildStatsHtml,
        showStats,
        refreshInputButton,
        updateIndicator,
        updateStatsButtonState,
        loadSettings,
        saveSettings,
        get settings() { return settings; },
        set settings(value) { settings = value; },
        get sentPrompts() { return sentPrompts; },
        CONTEXT_CHARS,
    };
}
