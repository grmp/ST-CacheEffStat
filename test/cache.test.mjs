import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// Exercise the real extension with SillyTavern imports replaced by host stubs.
const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
    .replace(/^import\s*\{[\s\S]*?\}\s*from\s*'[^']+';\s*/gm, '');

function setup(initialChat = [], customSettings = {}) {
    const handlers = {};
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) {
            const classes = new Set();
            const attrs = {};
            elements.set(id, {
                value: '', checked: false, innerHTML: '', textContent: '', title: '',
                dataset: {}, style: {}, listeners: {}, className: '',
                classList: {
                    toggle(cls, force) {
                        const shouldAdd = force === undefined ? !classes.has(cls) : force;
                        if (shouldAdd) classes.add(cls); else classes.delete(cls);
                    },
                    contains: cls => classes.has(cls),
                },
                setAttribute(name, value) { attrs[name] = String(value); },
                getAttribute(name) { return name in attrs ? attrs[name] : null; },
                querySelector: () => null,
                querySelectorAll: () => [],
                appendChild() {},
                remove() {},
                addEventListener(type, handler) { this.listeners[type] = handler; },
            });
        }
        return elements.get(id);
    };
    const context = vm.createContext({
        structuredClone,
        document: {
            querySelector: element,
            getElementById: element,
            createElement: () => element(`__created_${Math.random()}`),
        },
        saveSettingsDebounced() {},
        console: { log() {}, warn() {}, debug() {}, error() {} },
        extension_settings: { cacheEffStat: customSettings },
        POPUP_TYPE: { TEXT: 1, CONFIRM: 2, INPUT: 3, DISPLAY: 4 },
        callGenericPopup: async (...args) => { (context.__popupCalls ||= []).push(args); return true; },
        toastr: {
            info: (...args) => { (context.__toastrCalls ||= []).push({ type: 'info', args }); },
            warning: (...args) => { (context.__toastrCalls ||= []).push({ type: 'warning', args }); },
        },
        eventSource: { on(type, handler) { handlers[type] = handler; } },
        event_types: {
            APP_READY: 'ready',
            CHAT_CHANGED: 'chat',
            MESSAGE_RECEIVED: 'message',
            MESSAGE_EDITED: 'edited',
            MESSAGE_DELETED: 'deleted',
        },
        chat: initialChat,
        chat_metadata: {},
    });
    vm.runInContext(source, context);
    return { context, handlers, elements };
}

test('empty chat returns zero stats', () => {
    const { context } = setup([]);
    const stats = context.CacheEffStat.calculateCacheStats();
    assert.equal(stats.totalChars, 0);
    assert.equal(stats.cacheableChars, 0);
    assert.equal(stats.newChars, 0);
    assert.equal(stats.efficiency, 0);
    assert.equal(stats.messageCount, 0);
    assert.equal(stats.lastMessageRole, null);
});

test('single message: nothing is cacheable yet', () => {
    const { context } = setup([
        { mes: 'Hello world', is_user: true },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    assert.equal(stats.totalChars, 11);
    assert.equal(stats.cacheableChars, 0);
    assert.equal(stats.newChars, 11);
    assert.equal(stats.efficiency, 0);
    assert.equal(stats.messageCount, 1);
    assert.equal(stats.lastMessageRole, 'user');
    assert.equal(stats.cachingEnd, 0);
});

test('two messages: first is cacheable, second is new', () => {
    const { context } = setup([
        { mes: 'AAAA', is_user: true },
        { mes: 'BBBB', is_user: false },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    // fullText = "AAAA\nBBBB" = 9 chars; last segment starts at 5
    assert.equal(stats.totalChars, 9);
    assert.equal(stats.cacheableChars, 5);
    assert.equal(stats.newChars, 4);
    assert.equal(stats.efficiency, (5 / 9) * 100);
    assert.equal(stats.cachingEnd, 5);
    assert.equal(stats.lastMessageRole, 'assistant');
});

test('swipes are not calculated: only message.mes counts', () => {
    const { context } = setup([
        {
            mes: 'selected text',
            is_user: false,
            swipes: ['selected text', 'alternative swipe much longer text here', 'another alternative'],
        },
        { mes: 'new', is_user: true },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    // Only "selected text" (13 chars) + "\n" + "new" (3 chars) = 17 total.
    // The swipes array must not inflate the count.
    assert.equal(stats.totalChars, 17);
    assert.equal(stats.messageCount, 2);
    assert.equal(stats.cacheableChars, 14); // "selected text\n"
    assert.equal(stats.newChars, 3);
});

test('system messages are labeled correctly', () => {
    const { context } = setup([
        { mes: 'system prompt', is_system: true },
        { mes: 'user says hi', is_user: true },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    assert.equal(stats.lastMessageRole, 'user');
    assert.equal(stats.messageCount, 2);
});

test('messages with empty text are skipped', () => {
    const { context } = setup([
        { mes: 'real content', is_user: true },
        { mes: '', is_user: false },
        { mes: null, is_user: false },
        { is_user: false },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    assert.equal(stats.messageCount, 1);
    assert.equal(stats.totalChars, 12);
});

test('context around caching end: 60 chars total (30 before + 30 after)', () => {
    // Build a chat where the first message is exactly 100 chars and the
    // second is 100 chars, so the boundary is at a known position.
    const before = 'A'.repeat(100);
    const after = 'B'.repeat(100);
    const { context } = setup([
        { mes: before, is_user: true },
        { mes: after, is_user: false },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    // fullText = before + "\n" + after; cachingEnd = 101 (100 + newline)
    assert.equal(stats.cachingEnd, 101);
    // 30 chars before the boundary: last 29 A's + the \n
    assert.equal(stats.contextBefore.length, 30);
    assert.equal(stats.contextBefore, 'A'.repeat(29) + '\n');
    // 30 chars after the boundary: first 30 B's
    assert.equal(stats.contextAfter.length, 30);
    assert.equal(stats.contextAfter, 'B'.repeat(30));
    // Total context shown: 60 chars
    assert.equal(stats.contextBefore.length + stats.contextAfter.length, 60);
});

test('context around caching end is clamped at text start', () => {
    const { context } = setup([
        { mes: 'AB', is_user: true },
        { mes: 'CD', is_user: false },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    // fullText = "AB\nCD", cachingEnd = 3
    assert.equal(stats.cachingEnd, 3);
    // Only 3 chars available before the boundary (clamped at 0)
    assert.equal(stats.contextBefore, 'AB\n');
    assert.equal(stats.contextAfter, 'CD');
});

test('context around caching end is clamped at text end', () => {
    const { context } = setup([
        { mes: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', is_user: true },
        { mes: 'BB', is_user: false },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    // fullText = 30 A's + \n + 2 B's = 33 chars; cachingEnd = 31
    assert.equal(stats.cachingEnd, 31);
    assert.equal(stats.contextBefore.length, 30);
    // Only 2 chars after the boundary (clamped at end)
    assert.equal(stats.contextAfter, 'BB');
});

test('efficiency is 100% minus the last message share', () => {
    const { context } = setup([
        { mes: 'A'.repeat(300), is_user: true },
        { mes: 'B'.repeat(100), is_user: false },
        { mes: 'C'.repeat(100), is_user: true },
    ]);
    const stats = context.CacheEffStat.calculateCacheStats();
    // total = 300 + 1 + 100 + 1 + 100 = 502
    // cachingEnd = 402 (300 + 1 + 100 + 1)
    assert.equal(stats.totalChars, 502);
    assert.equal(stats.cacheableChars, 402);
    assert.equal(stats.newChars, 100);
    assert.ok(Math.abs(stats.efficiency - (402 / 502) * 100) < 0.001);
});

test('buildStatsHtml renders empty state for empty chat', () => {
    const { context } = setup([]);
    const html = context.CacheEffStat.buildStatsHtml(context.CacheEffStat.calculateCacheStats());
    assert.match(html, /No messages/);
});

test('buildStatsHtml renders stats with boundary marker', () => {
    const { context } = setup([
        { mes: 'Hello there', is_user: true },
        { mes: 'General Kenobi', is_user: false },
    ]);
    const html = context.CacheEffStat.buildStatsHtml(context.CacheEffStat.calculateCacheStats());
    assert.match(html, /cacheffstat-popup/);
    assert.match(html, /Cache efficiency/);
    assert.match(html, /cacheffstat-marker/);
    assert.match(html, /Total context/);
    assert.match(html, /Cacheable/);
    assert.match(html, /Messages/);
});

test('buildStatsHtml escapes HTML in message content', () => {
    const { context } = setup([
        { mes: '<script>alert(1)</script>', is_user: true },
        { mes: 'x', is_user: false },
    ]);
    const html = context.CacheEffStat.buildStatsHtml(context.CacheEffStat.calculateCacheStats());
    assert.ok(!html.includes('<script>'));
    assert.match(html, /&lt;script&gt;/);
});

test('settings load and save roundtrip', () => {
    const { context } = setup([], { enabled: false, showIndicator: false });
    assert.equal(context.CacheEffStat.settings.enabled, false);
    assert.equal(context.CacheEffStat.settings.showIndicator, false);
    context.CacheEffStat.settings.enabled = true;
    context.CacheEffStat.saveSettings();
    assert.equal(context.extension_settings.cacheEffStat.enabled, true);
});

test('default settings are enabled with indicator', () => {
    const { context } = setup([]);
    // No customSettings passed -> extension_settings.cacheEffStat is {}
    // so defaults apply after loadSettings merges them.
    assert.equal(context.CacheEffStat.settings.enabled, true);
    assert.equal(context.CacheEffStat.settings.showIndicator, true);
});

test('showStats does not read chat or open a popup while disabled', async () => {
    const { context } = setup([
        { mes: 'hello', is_user: true },
        { mes: 'world', is_user: false },
    ], { enabled: false });
    await context.CacheEffStat.showStats();
    assert.equal(context.__popupCalls, undefined, 'popup must not open while disabled');
});

test('showStats notifies via toastr while disabled', async () => {
    const { context } = setup([
        { mes: 'hello', is_user: true },
    ], { enabled: false });
    await context.CacheEffStat.showStats();
    assert.equal(context.__toastrCalls.length, 1);
    assert.equal(context.__toastrCalls[0].type, 'info');
});

test('showStats opens the popup while enabled', async () => {
    const { context } = setup([
        { mes: 'hello', is_user: true },
        { mes: 'world', is_user: false },
    ]);
    await context.CacheEffStat.showStats();
    assert.equal(context.__popupCalls.length, 1);
    assert.match(context.__popupCalls[0][0], /cacheffstat-popup/);
});

test('updateStatsButtonState marks the stats button disabled while extension is off', () => {
    const { context, elements } = setup([], { enabled: false });
    context.CacheEffStat.updateStatsButtonState();
    const button = elements.get('cacheffstat_show_stats_button');
    assert.ok(button.classList.contains('cacheffstat-disabled'));
    assert.equal(button.getAttribute('aria-disabled'), 'true');
});

test('updateStatsButtonState clears the disabled state while extension is on', () => {
    const { context, elements } = setup([], { enabled: true });
    context.CacheEffStat.updateStatsButtonState();
    const button = elements.get('cacheffstat_show_stats_button');
    assert.ok(!button.classList.contains('cacheffstat-disabled'));
    assert.equal(button.getAttribute('aria-disabled'), 'false');
});
