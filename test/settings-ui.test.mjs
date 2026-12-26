import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Guards the settings UI: index.html must mirror the inline template in
// renderSettings(), every wired control must stay rendered, and every
// label must point at an existing control. This keeps restructuring the
// panel from silently dropping a function.

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

const templateMatch = source.match(/container\.innerHTML = `([\s\S]*?)`;/);
assert.ok(templateMatch, 'renderSettings() must build its HTML inline via container.innerHTML');
const template = templateMatch[1];

// One entry per control or button that renderSettings() wires a listener to.
const CONTROL_IDS = [
    'cacheffstat_enabled',
    'cacheffstat_show_indicator',
    'cacheffstat_show_stats_button',
];

const normalize = value => value.replace(/\s+/g, ' ').trim();
const ids = value => [...value.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);

test('settings UI: index.html mirrors the inline template in renderSettings()', () => {
    assert.equal(normalize(html), normalize(template));
});

test('settings UI: every wired control is rendered', () => {
    for (const id of CONTROL_IDS) {
        assert.ok(html.includes(`id="${id}"`), `missing control: ${id}`);
    }
    assert.deepEqual(
        [...new Set(ids(template))].sort(),
        [...new Set(ids(html))].sort(),
        'inline template and index.html must render the same elements',
    );
});

test('settings UI: every label points at an existing control', () => {
    const rendered = new Set(ids(html));
    for (const match of html.matchAll(/\bfor="([^"]+)"/g)) {
        assert.ok(rendered.has(match[1]), `label without matching control: ${match[1]}`);
    }
});
