// Cache Efficiency Statistics Extension for SillyTavern
// Calculates potential prompt caching efficiency from chat history

const MODULE_NAME = 'CacheEffStat';

// Extension settings key in extension_settings
const SETTINGS_KEY = 'cacheEffStat';

// Number of characters shown around the caching end boundary
const CONTEXT_CHARS = 60;

// Default settings
const defaultSettings = {
    // Master switch: when off, the input button is hidden and no
    // statistics are collected.
    enabled: true,
    // Show a small live indicator next to the input button with the
    // current cache efficiency percentage.
    showIndicator: true,
};

// Current settings (loaded from extension_settings)
let settings = { ...defaultSettings };

// Import required modules
// Note: Third-party extensions are in public/scripts/extensions/third-party/NAME/
// So we need to go up 4 levels to reach public/
import {
    chat,
    chat_metadata,
    saveSettingsDebounced,
    eventSource,
    event_types,
} from '../../../../script.js';

import {
    extension_settings,
} from '../../../../scripts/extensions.js';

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
 * Returns the text of a single chat message, using only the selected swipe.
 * Alternative swipes stored in message.swipes are intentionally ignored.
 */
function getMessageText(message) {
    if (!message || typeof message.mes !== 'string') return '';
    return message.mes;
}

/**
 * Builds the flat prompt text from all chat messages (selected swipes only).
 * Returns an array of { text, isUser, isSystem, index } entries plus the
 * concatenated full text and per-message start offsets.
 */
function buildPromptSegments() {
    if (!Array.isArray(chat)) return { segments: [], fullText: '' };
    const segments = [];
    let fullText = '';
    for (let i = 0; i < chat.length; i++) {
        const message = chat[i];
        const text = getMessageText(message);
        if (!text) continue;
        const start = fullText.length;
        // Separate messages with a newline so boundaries are visible.
        if (fullText.length > 0) fullText += '\n';
        fullText += text;
        segments.push({
            index: i,
            text,
            start: fullText.length - text.length,
            end: fullText.length,
            isUser: message.is_user === true,
            isSystem: message.is_system === true,
        });
    }
    return { segments, fullText };
}

/**
 * Calculates cache efficiency statistics for the current chat.
 *
 * Model: when the next request is sent, everything except the latest
 * message is a potential cache hit (it was already part of a previous
 * request). The latest message is the "new" content that breaks the
 * cache prefix. The caching end is the boundary between the two.
 *
 * Swipes are not calculated: only the selected message text (message.mes)
 * is used, never the alternatives in message.swipes.
 */
function calculateCacheStats() {
    const { segments, fullText } = buildPromptSegments();
    const totalChars = fullText.length;

    if (segments.length === 0 || totalChars === 0) {
        return {
            totalChars: 0,
            cacheableChars: 0,
            newChars: 0,
            efficiency: 0,
            cachingEnd: 0,
            contextBefore: '',
            contextAfter: '',
            messageCount: 0,
            lastMessageRole: null,
        };
    }

    // The last segment is the newest content; everything before it is
    // potentially cacheable.
    const lastSegment = segments[segments.length - 1];
    const cachingEnd = lastSegment.start;
    const cacheableChars = cachingEnd;
    const newChars = totalChars - cachingEnd;
    const efficiency = totalChars > 0 ? (cacheableChars / totalChars) * 100 : 0;

    // Extract CONTEXT_CHARS characters around the caching end boundary:
    // half before (end of cacheable content), half after (start of new content).
    const half = Math.floor(CONTEXT_CHARS / 2);
    const contextStart = Math.max(0, cachingEnd - half);
    const contextEnd = Math.min(totalChars, cachingEnd + half);
    const contextBefore = fullText.slice(contextStart, cachingEnd);
    const contextAfter = fullText.slice(cachingEnd, contextEnd);

    return {
        totalChars,
        cacheableChars,
        newChars,
        efficiency,
        cachingEnd,
        contextBefore,
        contextAfter,
        messageCount: segments.length,
        lastMessageRole: lastSegment.isSystem ? 'system' : (lastSegment.isUser ? 'user' : 'assistant'),
    };
}

/**
 * Formats a number with thousands separators.
 */
function formatNumber(n) {
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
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

/**
 * Builds the HTML for the statistics popup.
 */
function buildStatsHtml(stats) {
    if (stats.messageCount === 0) {
        return `<div class="cacheffstat-popup">
            <p>No messages in this chat yet.</p>
        </div>`;
    }

    const efficiencyClass = stats.efficiency >= 80 ? 'cacheffstat-good'
        : stats.efficiency >= 50 ? 'cacheffstat-medium'
        : 'cacheffstat-low';

    // Visible marker for the boundary between before/after context.
    const before = escapeHtml(stats.contextBefore);
    const after = escapeHtml(stats.contextAfter);

    return `<div class="cacheffstat-popup">
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Messages</span>
            <span>${stats.messageCount}</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Last message</span>
            <span>${escapeHtml(stats.lastMessageRole || '?')}</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Total context</span>
            <span>${formatNumber(stats.totalChars)} chars</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">Cacheable</span>
            <span>${formatNumber(stats.cacheableChars)} chars</span>
        </div>
        <div class="cacheffstat-row">
            <span class="cacheffstat-label">New (uncached)</span>
            <span>${formatNumber(stats.newChars)} chars</span>
        </div>
        <div class="cacheffstat-row cacheffstat-efficiency ${efficiencyClass}">
            <span class="cacheffstat-label">Cache efficiency</span>
            <span><strong>${stats.efficiency.toFixed(1)}%</strong></span>
        </div>
        <hr class="sysHR">
        <div class="cacheffstat-boundary-label">Around caching end (char ${formatNumber(stats.cachingEnd)}):</div>
        <div class="cacheffstat-boundary"><span class="cacheffstat-before">${before}</span><span class="cacheffstat-marker">|</span><span class="cacheffstat-after">${after}</span></div>
        <small>The <span class="cacheffstat-marker">|</span> marks the caching end: everything before it is a potential cache hit, everything after is new content. Swipes are not included.</small>
    </div>`;
}

/**
 * Opens the statistics popup. Respects the master switch: when the
 * extension is disabled, no chat content is read and no statistics are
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
    const stats = calculateCacheStats();
    await callGenericPopup(buildStatsHtml(stats), POPUP_TYPE.TEXT, '', { wide: true, large: true });
}

/**
 * Updates the small live indicator next to the input button.
 */
function updateIndicator() {
    const indicator = document.getElementById('cacheffstat-indicator');
    if (!indicator) return;
    if (!settings.enabled || !settings.showIndicator) {
        indicator.style.display = 'none';
        return;
    }
    const stats = calculateCacheStats();
    if (stats.messageCount === 0) {
        indicator.style.display = 'none';
        return;
    }
    indicator.style.display = '';
    indicator.textContent = `${stats.efficiency.toFixed(0)}%`;
    indicator.title = `Cache efficiency: ${stats.efficiency.toFixed(1)}% (${formatNumber(stats.cacheableChars)} of ${formatNumber(stats.totalChars)} chars cacheable)`;
    indicator.className = 'cacheffstat-indicator '
        + (stats.efficiency >= 80 ? 'cacheffstat-good'
            : stats.efficiency >= 50 ? 'cacheffstat-medium'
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
                <small>Shows a button next to the message input that opens cache efficiency statistics for the current chat. When off, the button is hidden and nothing is calculated.</small>
            </div>
            <div class="marginBot5">
                <label class="checkbox_label" for="cacheffstat_show_indicator">
                    <input id="cacheffstat_show_indicator" type="checkbox">
                    <span>Show live indicator</span>
                </label>
                <small>Displays a small percentage badge next to the input button with the current cache efficiency. Updates when the chat changes.</small>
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
                        <li>The extension treats everything except the latest message as a potential cache hit: that content was already part of previous requests and a provider with prompt caching can reuse it.</li>
                        <li>The latest message is the new, uncached content. The boundary between the two is the <b>caching end</b>.</li>
                        <li>The popup shows 60 characters around the caching end so you can see exactly where the boundary falls.</li>
                        <li>Swipes (alternative message versions) are not calculated; only the selected message text counts.</li>
                        <li>Characters are used as a proxy for tokens (roughly 4 chars ≈ 1 token). Actual provider caching depends on the provider's own tokenization and minimum cache sizes.</li>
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

// Refresh UI on chat change: the indicator and stats depend on chat content
eventSource.on(event_types.CHAT_CHANGED, async () => {
    const container = document.querySelector('#extensions_settings #cacheffstat-settings');
    if (container) {
        await renderSettings();
    }
    refreshInputButton();
});

// Refresh the indicator when a message is received or edited
eventSource.on(event_types.MESSAGE_RECEIVED, () => {
    updateIndicator();
});

eventSource.on(event_types.MESSAGE_EDITED, () => {
    updateIndicator();
});

eventSource.on(event_types.MESSAGE_DELETED, () => {
    updateIndicator();
});

console.log(`[${MODULE_NAME}] Extension initialized successfully`);

// Export for debugging and tests
if (typeof globalThis !== 'undefined') {
    globalThis.CacheEffStat = {
        MODULE_NAME,
        calculateCacheStats,
        buildPromptSegments,
        getMessageText,
        buildStatsHtml,
        showStats,
        refreshInputButton,
        updateIndicator,
        updateStatsButtonState,
        loadSettings,
        saveSettings,
        get settings() { return settings; },
        set settings(value) { settings = value; },
        CONTEXT_CHARS,
    };
}
