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
    let chatId = 'chat1';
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
        event_types: { APP_READY: 'ready', CHAT_CHANGED: 'chat' },
        SillyTavern: { getContext: () => ({ getCurrentChatId: () => chatId }) },
    });
    vm.runInContext(source, context);
    return { context, handlers, elements, setChatId: id => { chatId = id; } };
}

// Sends a prompt through the real interceptor. Returns whether abort was
// called (must always be false: the interceptor is read-only).
async function send(context, messages, type = 'normal') {
    let aborted = false;
    await context.cacheEffStatInterceptor(messages, 0, () => { aborted = true; }, type);
    return aborted;
}

test('serializeSentPrompt: roles, names and text in canonical form', () => {
    const { context } = setup();
    const text = context.CacheEffStat.serializeSentPrompt([
        { mes: 'Hello', is_user: true, name: 'Alice' },
        { mes: 'Hi there', is_user: false, name: 'Bot' },
        { mes: 'rules', is_system: true },
    ]);
    assert.equal(text, '[user:Alice] Hello\n[assistant:Bot] Hi there\n[system] rules');
});

test('serializeSentPrompt: swipes are not serialized, only message.mes', () => {
    const { context } = setup();
    const text = context.CacheEffStat.serializeSentPrompt([
        { mes: 'selected', is_user: false, swipes: ['selected', 'alternative swipe text'] },
    ]);
    assert.equal(text, '[assistant] selected');
    assert.ok(!text.includes('alternative'));
});

test('serializeSentPrompt: invalid input yields empty or partial output', () => {
    const { context } = setup();
    const serialize = context.CacheEffStat.serializeSentPrompt;
    assert.equal(serialize(null), '');
    assert.equal(serialize('nope'), '');
    assert.equal(serialize(undefined), '');
    assert.equal(serialize([null, {}, { mes: 42 }]), '[assistant] \n[assistant] ');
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
    assert.equal(lcp('a', ''), 0);
});

test('interceptor: append-only sends compare as append with full previous prompt cacheable', async () => {
    const { context } = setup();
    const first = [{ mes: 'Hello', is_user: true }];
    const second = [{ mes: 'Hello', is_user: true }, { mes: 'Hi', is_user: false }];
    assert.equal(await send(context, first), false);
    assert.equal(await send(context, second), false);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'append');
    const firstText = context.CacheEffStat.serializeSentPrompt(first);
    const secondText = context.CacheEffStat.serializeSentPrompt(second);
    assert.equal(cmp.cacheableChars, firstText.length);
    assert.equal(cmp.totalChars, secondText.length);
    assert.equal(cmp.previousLength, firstText.length);
    assert.equal(cmp.newChars, secondText.length - firstText.length);
    assert.equal(cmp.cachingEnd, firstText.length);
    assert.ok(Math.abs(cmp.efficiency - (firstText.length / secondText.length) * 100) < 0.001);
});

test('interceptor: edited history diverges inside the previous prompt', async () => {
    const { context } = setup();
    await send(context, [{ mes: 'Hello world', is_user: true }]);
    await send(context, [
        { mes: 'Hello WORLD', is_user: true },
        { mes: 'Hi', is_user: false },
    ]);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'diverged');
    // '[user] Hello ' is the common prefix; 'w' vs 'W' diverge.
    assert.equal(cmp.cachingEnd, '[user] Hello '.length);
    assert.ok(cmp.cacheableChars < cmp.previousLength);
});

test('interceptor: identical resend (regenerate) is fully cacheable', async () => {
    const { context } = setup();
    const messages = [{ mes: 'Hello', is_user: true }];
    await send(context, messages, 'normal');
    await send(context, messages, 'regenerate');
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'identical');
    assert.equal(cmp.efficiency, 100);
    assert.equal(cmp.newChars, 0);
    assert.equal(cmp.currentType, 'regenerate');
    assert.equal(cmp.previousType, 'normal');
});

test('interceptor: removed messages truncate the prompt and stay fully cacheable', async () => {
    const { context } = setup();
    await send(context, [{ mes: 'A', is_user: true }, { mes: 'B', is_user: false }]);
    await send(context, [{ mes: 'A', is_user: true }]);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'truncated');
    assert.equal(cmp.efficiency, 100);
    assert.equal(cmp.newChars, 0);
});

test('interceptor: swipe change moves the caching end to the swiped message', async () => {
    const { context } = setup();
    await send(context, [
        { mes: 'first answer', is_user: false },
        { mes: 'question', is_user: true },
    ]);
    await send(context, [
        { mes: 'first answer', is_user: false },
        { mes: 'question', is_user: true },
        { mes: 'swipe one', is_user: false, swipes: ['swipe one', 'swipe two'] },
    ]);
    const appendCmp = context.CacheEffStat.getComparison();
    assert.equal(appendCmp.divergence, 'append');
    // Now the user switches the last message to the alternative swipe and
    // the next send carries the changed text at that position.
    await send(context, [
        { mes: 'first answer', is_user: false },
        { mes: 'question', is_user: true },
        { mes: 'swipe two', is_user: false, swipes: ['swipe one', 'swipe two'] },
        { mes: 'next', is_user: true },
    ]);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.divergence, 'diverged');
    const expectedPrefix = '[assistant] first answer\n[user] question\n[assistant] swipe ';
    assert.equal(cmp.cachingEnd, expectedPrefix.length);
});

test('interceptor: disabled extension captures nothing', async () => {
    const { context } = setup({ enabled: false });
    await send(context, [{ mes: 'A', is_user: true }]);
    await send(context, [{ mes: 'A', is_user: true }, { mes: 'B', is_user: false }]);
    assert.equal(context.CacheEffStat.sentPrompts.length, 0);
    assert.equal(context.CacheEffStat.getComparison(), null);
});

test('interceptor: read-only — messages unchanged and abort never called', async () => {
    const { context } = setup();
    const messages = [{ mes: 'Hello', is_user: true, swipes: ['Hello', 'Alt'] }];
    const snapshot = JSON.stringify(messages);
    const aborted = await send(context, messages);
    assert.equal(aborted, false);
    assert.equal(JSON.stringify(messages), snapshot);
});

test('captures are compared per chat, never across chats', async () => {
    const { context, setChatId } = setup();
    await send(context, [{ mes: 'A', is_user: true }]);
    await send(context, [{ mes: 'A', is_user: true }, { mes: 'B', is_user: false }]);
    assert.ok(context.CacheEffStat.getComparison());
    setChatId('chat2');
    assert.equal(context.CacheEffStat.getComparison(), null);
    await send(context, [{ mes: 'X', is_user: true }]);
    assert.equal(context.CacheEffStat.getComparison(), null, 'only one send in chat2');
    setChatId('chat1');
    assert.ok(context.CacheEffStat.getComparison(), 'chat1 comparison survives');
});

test('context around caching end: 60 chars total (30 before + 30 after)', async () => {
    const { context } = setup();
    const first = [{ mes: 'A'.repeat(100), is_user: true }];
    const second = [{ mes: 'A'.repeat(100), is_user: true }, { mes: 'B'.repeat(100), is_user: false }];
    await send(context, first);
    await send(context, second);
    const cmp = context.CacheEffStat.getComparison();
    assert.equal(cmp.cachingEnd, context.CacheEffStat.serializeSentPrompt(first).length);
    assert.equal(cmp.contextBefore.length, 30);
    assert.equal(cmp.contextAfter.length, 30);
    assert.equal(cmp.contextBefore.length + cmp.contextAfter.length, 60);
    assert.equal(cmp.contextBefore, 'A'.repeat(30));
    assert.equal(cmp.contextAfter, '\n[assistant] ' + 'B'.repeat(17));
});

test('context around caching end is clamped at text start and end', async () => {
    const { context } = setup();
    await send(context, [{ mes: 'AB', is_user: true }]);
    await send(context, [{ mes: 'CD', is_user: true }]);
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
    const { context } = setup();
    await send(context, [{ mes: 'A', is_user: true }]);
    await context.CacheEffStat.showStats();
    assert.equal(context.__popupCalls.length, 1);
    assert.match(context.__popupCalls[0][0], /Not enough data/);
    assert.match(context.__popupCalls[0][0], /Captured sends this session: 1/);
});

test('showStats: comparison popup renders efficiency and boundary marker', async () => {
    const { context } = setup();
    await send(context, [{ mes: 'A', is_user: true }]);
    await send(context, [{ mes: 'A', is_user: true }, { mes: 'B', is_user: false }]);
    await context.CacheEffStat.showStats();
    const html = context.__popupCalls[0][0];
    assert.match(html, /Cache efficiency/);
    assert.match(html, /cacheffstat-marker/);
    assert.match(html, /Cacheable \(common prefix\)/);
    assert.match(html, /Compared sends/);
    assert.match(html, /Append-only/);
});

test('showStats: popup escapes HTML in prompt content', async () => {
    const { context } = setup();
    await send(context, [{ mes: '<script>alert(1)</script>', is_user: true }]);
    await send(context, [
        { mes: '<script>alert(1)</script>', is_user: true },
        { mes: 'x', is_user: false },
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

test('updateIndicator: shows efficiency after two sends, hidden otherwise', async () => {
    const { context, elements } = setup();
    context.CacheEffStat.updateIndicator();
    const indicator = elements.get('cacheffstat-indicator');
    assert.equal(indicator.style.display, 'none', 'no comparison yet');
    await send(context, [{ mes: 'A', is_user: true }]);
    await send(context, [{ mes: 'A', is_user: true }, { mes: 'B', is_user: false }]);
    assert.equal(indicator.style.display, '');
    assert.match(indicator.textContent, /%$/);
});

test('updateIndicator: hidden while extension is disabled', async () => {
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
