import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// Exercise the real extension with SillyTavern imports replaced by host stubs.
const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
    .replace(/^import\s*\{[\s\S]*?\}\s*from\s*'[^']+';\s*/gm, '');

function setup(customSettings = {}) {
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
    // Mutable host context: tests switch character/group/chat between sends.
    const host = {
        chatId: 'chat1',
        characterId: 0,
        groupId: null,
        characters: [{ avatar: 'Alice.png', name: 'Alice' }, { avatar: 'Bob.png', name: 'Bob' }],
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
            CHAT_COMPLETION_SETTINGS_READY: 'chat_completion_settings_ready',
            GENERATE_AFTER_DATA: 'generate_after_data',
        },
        SillyTavern: {
            getContext: () => ({
                getCurrentChatId: () => host.chatId,
                chatId: host.chatId,
                characterId: host.characterId,
                groupId: host.groupId,
                characters: host.characters,
            }),
        },
    });
    vm.runInContext(source, context);
    return { context, handlers, elements, host };
}

// Emits a chat-completion send (CHAT_COMPLETION_SETTINGS_READY) with the
// final, already-truncated messages array, as SillyTavern does.
function sendChatCompletion(handlers, messages, type = 'normal') {
    handlers['chat_completion_settings_ready']({ messages, type }, {});
}

// Emits a text-completion send (GENERATE_AFTER_DATA) with the final prompt
// string. dryRun defaults to false (a real send).
function sendTextCompletion(handlers, prompt, dryRun = false, extra = {}) {
    handlers['generate_after_data']({ prompt, ...extra }, dryRun);
}

test('contentToText: strings, multimodal arrays and other shapes', () => {
    const { context } = setup();
    const c2t = context.CacheEffStat.contentToText;
    assert.equal(c2t('plain'), 'plain');
    assert.equal(c2t([{ type: 'text', text: 'a' }, { type: 'image_url' }, { type: 'text', text: 'b' }]), 'ab');
    assert.equal(c2t(null), '');
    assert.equal(c2t(42), '');
    assert.equal(c2t([null, { text: 5 }]), '');
});

test('serializeApiMessages: roles and content in canonical form', () => {
    const { context } = setup();
    const text = context.CacheEffStat.serializeApiMessages([
        { role: 'system', content: 'rules' },
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] },
    ]);
    assert.equal(text, '[system] rules\n[user] Hello\n[assistant] Hi');
});

test('serializeApiMessages: invalid entries are skipped or neutralized', () => {
    const { context } = setup();
    const serialize = context.CacheEffStat.serializeApiMessages;
    assert.equal(serialize([]), '');
    // null entries are skipped; objects without role/content are neutralized.
    assert.equal(serialize([null, {}, { role: 'user' }]), '[unknown] \n[user] ');
});

test('longestCommonPrefix: identical, prefix, diverged and empty cases', () => {
    const { context } = setup();
    const lcp = context.CacheEffStat.longestCommonPrefix;
    assert.equal(lcp('abc', 'abc'), 3);
    assert.equal(lcp('abc', 'abcd'), 3);
    assert.equal(lcp('abcd', 'abc'), 3);
    assert.equal(lcp('abc', 'xbc'), 0);
    assert.equal(lcp('abc', 'abd'), 2);
    assert.equal(lcp('', ''), 0);
    assert.equal(lcp('', 'a'), 0);
});

test('chat completions: append-only sends compare as append', () => {
    const { context, handlers } = setup();
    sendChatCompletion(handlers, [{ role: 'user', content: 'Hello' }]);
    sendChatCompletion(handlers, [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi' },
    ]);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'append');
    const firstText = '[user] Hello';
    const secondText = '[user] Hello\n[assistant] Hi';
    assert.equal(cmp.cacheableChars, firstText.length);
    assert.equal(cmp.totalChars, secondText.length);
    assert.equal(cmp.previousLength, firstText.length);
    assert.equal(cmp.newChars, secondText.length - firstText.length);
    assert.equal(cmp.cachingEnd, firstText.length);
    assert.equal(cmp.currentMessageCount, 2);
    assert.equal(cmp.previousMessageCount, 1);
});

test('chat completions: context truncation dropping old messages shows as diverged', () => {
    const { context, handlers } = setup();
    // First send: full history fits. Second send: the context limit dropped
    // the oldest message, so the sent prefix shifts — exactly the case the
    // pre-truncation interceptor could not see.
    sendChatCompletion(handlers, [
        { role: 'system', content: 'rules' },
        { role: 'user', content: 'old message' },
        { role: 'assistant', content: 'old answer' },
        { role: 'user', content: 'new question' },
    ]);
    sendChatCompletion(handlers, [
        { role: 'system', content: 'rules' },
        { role: 'assistant', content: 'old answer' },
        { role: 'user', content: 'new question' },
        { role: 'user', content: 'another question' },
    ]);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'diverged');
    // Common prefix: '[system] rules\n' plus the shared '[' of the next
    // message tag; then 'u' (user) vs 'a' (assistant) diverge.
    assert.equal(cmp.cachingEnd, '[system] rules\n['.length);
    assert.ok(cmp.efficiency < 100);
});

test('chat completions: identical resend is fully cacheable and keeps type', () => {
    const { context, handlers } = setup();
    const messages = [{ role: 'user', content: 'Hello' }];
    sendChatCompletion(handlers, messages, 'normal');
    sendChatCompletion(handlers, messages, 'regenerate');
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'identical');
    assert.equal(cmp.efficiency, 100);
    assert.equal(cmp.newChars, 0);
    assert.equal(cmp.currentType, 'regenerate');
    assert.equal(cmp.previousType, 'normal');
});

test('chat completions: removed messages truncate and stay fully cacheable', () => {
    const { context, handlers } = setup();
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }]);
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }]);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'truncated');
    assert.equal(cmp.efficiency, 100);
});

test('text completions: prompt strings are captured and compared', () => {
    const { context, handlers } = setup();
    sendTextCompletion(handlers, 'SYSTEM\nuser: Hello');
    sendTextCompletion(handlers, 'SYSTEM\nuser: Hello\nassistant: Hi');
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'append');
    assert.equal(cmp.cacheableChars, 'SYSTEM\nuser: Hello'.length);
    assert.equal(cmp.currentMessageCount, null);
});

test('text completions: dry runs are not captured', () => {
    const { context, handlers } = setup();
    sendTextCompletion(handlers, 'prompt A', true);
    sendTextCompletion(handlers, 'prompt B', true);
    assert.equal(context.CacheEffStat.sentPrompts.length, 0);
    sendTextCompletion(handlers, 'prompt A', false);
    assert.equal(context.CacheEffStat.sentPrompts.length, 1);
});

test('no double capture: chat-completion path emits both events but counts once', () => {
    const { context, handlers } = setup();
    const messages = [{ role: 'user', content: 'Hello' }];
    // SillyTavern's chat-completion path emits GENERATE_AFTER_DATA with an
    // array prompt first, then CHAT_COMPLETION_SETTINGS_READY with messages.
    handlers['generate_after_data']({ prompt: messages }, false);
    sendChatCompletion(handlers, messages);
    assert.equal(context.CacheEffStat.sentPrompts.length, 1);
});

test('text completions: messages-array payloads are captured via GENERATE_AFTER_DATA', () => {
    const { context, handlers } = setup();
    handlers['generate_after_data']({ messages: [{ role: 'user', content: 'Hi' }], type: 'normal' }, false);
    handlers['generate_after_data']({ messages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Yo' }] }, false);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'append');
    assert.equal(cmp.currentMessageCount, 2);
});

test('capture handlers are read-only: generate_data is not modified', () => {
    const { context, handlers } = setup();
    const generateData = { messages: [{ role: 'user', content: 'Hello' }], type: 'normal' };
    const snapshot = JSON.stringify(generateData);
    handlers['chat_completion_settings_ready'](generateData, {});
    assert.equal(JSON.stringify(generateData), snapshot);
    const textData = { prompt: 'some prompt' };
    const textSnapshot = JSON.stringify(textData);
    handlers['generate_after_data'](textData, false);
    assert.equal(JSON.stringify(textData), textSnapshot);
});

test('disabled extension captures nothing on either event', () => {
    const { context, handlers } = setup({ enabled: false });
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }]);
    sendTextCompletion(handlers, 'prompt');
    assert.equal(context.CacheEffStat.sentPrompts.length, 0);
    assert.equal(context.CacheEffStat.getComparison(), null);
});

test('currentChatKey: composite of character identity and chat id', () => {
    const { context, host } = setup();
    assert.equal(context.CacheEffStat.currentChatKey(), 'char:Alice.png:chat1');
    host.chatId = 'other';
    assert.equal(context.CacheEffStat.currentChatKey(), 'char:Alice.png:other');
    host.groupId = 'group-7';
    assert.equal(context.CacheEffStat.currentChatKey(), 'group:group-7:other');
});

test('captures are separated per character even with identical chat file names', () => {
    const { context, handlers, host } = setup();
    // Alice and Bob both have a chat file named "chat1" (getCurrentChatId
    // alone would collide); the composite key must keep them apart.
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }]);
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }]);
    assert.ok(context.CacheEffStat.getComparison(), 'Alice has a comparison');
    host.characterId = 1; // switch to Bob, same chat file name "chat1"
    assert.equal(context.CacheEffStat.currentChatKey(), 'char:Bob.png:chat1');
    assert.equal(context.CacheEffStat.getComparison(), null, 'Bob must not see Alice\'s captures');
    assert.equal(context.CacheEffStat.getCapturedCount(), 0);
    sendChatCompletion(handlers, [{ role: 'user', content: 'X' }]);
    assert.equal(context.CacheEffStat.getComparison(), null, 'only one send for Bob');
    host.characterId = 0;
    assert.ok(context.CacheEffStat.getComparison(), 'Alice\'s comparison survives');
});

test('captures are separated between group and single chats', () => {
    const { context, handlers, host } = setup();
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }]);
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }]);
    host.groupId = 'group-7';
    assert.equal(context.CacheEffStat.getComparison(), null);
    host.groupId = null;
    assert.ok(context.CacheEffStat.getComparison());
});

test('context around caching end: 60 chars total (30 before + 30 after)', () => {
    const { context, handlers } = setup();
    sendChatCompletion(handlers, [{ role: 'user', content: 'A'.repeat(100) }]);
    sendChatCompletion(handlers, [
        { role: 'user', content: 'A'.repeat(100) },
        { role: 'assistant', content: 'B'.repeat(100) },
    ]);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.cachingEnd, '[user] '.length + 100);
    assert.equal(cmp.contextBefore.length, 30);
    assert.equal(cmp.contextAfter.length, 30);
    assert.equal(cmp.contextBefore.length + cmp.contextAfter.length, 60);
    assert.equal(cmp.contextBefore, 'A'.repeat(30));
    assert.equal(cmp.contextAfter, '\n[assistant] ' + 'B'.repeat(17));
});

test('context around caching end is clamped at text start and end', () => {
    const { context, handlers } = setup();
    sendChatCompletion(handlers, [{ role: 'user', content: 'AB' }]);
    sendChatCompletion(handlers, [{ role: 'user', content: 'CD' }]);
    const cmp = context.CacheEffStat.getComparison();
    // '[user] ' is common (7 chars), then 'A' vs 'C' diverge.
    assert.equal(cmp.cachingEnd, 7);
    assert.equal(cmp.contextBefore, '[user] ');
    assert.equal(cmp.contextAfter, 'CD');
});

test('showStats: disabled extension opens no popup and notifies via toastr', async () => {
    const { context } = setup({ enabled: false });
    await context.CacheEffStat.showStats();
    assert.equal(context.__popupCalls, undefined);
    assert.equal(context.__toastrCalls.length, 1);
    assert.equal(context.__toastrCalls[0].type, 'info');
});

test('showStats: fewer than two sends shows the empty state', async () => {
    const { context, handlers } = setup();
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }]);
    await context.CacheEffStat.showStats();
    assert.equal(context.__popupCalls.length, 1);
    assert.match(context.__popupCalls[0][0], /Not enough data/);
    assert.match(context.__popupCalls[0][0], /Captured sends this session: 1/);
});

test('showStats: comparison popup renders efficiency and boundary marker', async () => {
    const { context, handlers } = setup();
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }]);
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }]);
    await context.CacheEffStat.showStats();
    const html = context.__popupCalls[0][0];
    assert.match(html, /Cache efficiency/);
    assert.match(html, /cacheffstat-marker/);
    assert.match(html, /Cacheable \(common prefix\)/);
    assert.match(html, /Compared sends/);
    assert.match(html, /Append-only/);
});

test('showStats: popup escapes HTML in prompt content', async () => {
    const { context, handlers } = setup();
    sendChatCompletion(handlers, [{ role: 'user', content: '<script>alert(1)</script>' }]);
    sendChatCompletion(handlers, [
        { role: 'user', content: '<script>alert(1)</script>' },
        { role: 'assistant', content: 'x' },
    ]);
    await context.CacheEffStat.showStats();
    const html = context.__popupCalls[0][0];
    assert.ok(!html.includes('<script>'));
    assert.match(html, /&lt;script&gt;/);
});

test('buildStatsHtml: empty state without any captures', () => {
    const { context } = setup();
    const html = context.CacheEffStat.buildStatsHtml(null, 0);
    assert.match(html, /Not enough data/);
    assert.match(html, /Captured sends this session: 0/);
});

test('updateIndicator: shows efficiency after two sends, hidden otherwise', () => {
    const { context, handlers, elements } = setup();
    context.CacheEffStat.updateIndicator();
    const indicator = elements.get('cacheffstat-indicator');
    assert.equal(indicator.style.display, 'none', 'no comparison yet');
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }]);
    sendChatCompletion(handlers, [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }]);
    assert.equal(indicator.style.display, '');
    assert.match(indicator.textContent, /%$/);
});

test('updateIndicator: hidden while extension is disabled', () => {
    const { context, elements } = setup({ enabled: false });
    context.CacheEffStat.updateIndicator();
    const indicator = elements.get('cacheffstat-indicator');
    assert.equal(indicator.style.display, 'none');
});

test('updateStatsButtonState marks the stats button disabled while extension is off', () => {
    const { context, elements } = setup({ enabled: false });
    context.CacheEffStat.updateStatsButtonState();
    const button = elements.get('cacheffstat_show_stats_button');
    assert.ok(button.classList.contains('cacheffstat-disabled'));
    assert.equal(button.getAttribute('aria-disabled'), 'true');
});

test('updateStatsButtonState clears the disabled state while extension is on', () => {
    const { context, elements } = setup({ enabled: true });
    context.CacheEffStat.updateStatsButtonState();
    const button = elements.get('cacheffstat_show_stats_button');
    assert.ok(!button.classList.contains('cacheffstat-disabled'));
    assert.equal(button.getAttribute('aria-disabled'), 'false');
});

test('settings load and save roundtrip', () => {
    const { context } = setup({ enabled: false, showIndicator: false });
    assert.equal(context.CacheEffStat.settings.enabled, false);
    assert.equal(context.CacheEffStat.settings.showIndicator, false);
    context.CacheEffStat.settings.enabled = true;
    context.CacheEffStat.saveSettings();
    assert.equal(context.extension_settings.cacheEffStat.enabled, true);
});

test('default settings are enabled with indicator', () => {
    const { context } = setup();
    assert.equal(context.CacheEffStat.settings.enabled, true);
    assert.equal(context.CacheEffStat.settings.showIndicator, true);
});
