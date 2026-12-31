/**
 * What goes with a chat: reactions, typing, read receipts, disappearing
 * messages, storage, safety numbers and "do not disturb". Runs next to
 * calls.mjs, with people of its own.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { launch, sleep } from './browser.mjs';

const { ORIGIN, INVITE_CODE, WORK_DIR } = process.env;
const PASSWORD = 'e2e-Pass-83!x-long';
const run = Date.now().toString(36).slice(-5);
let browser, dora, emil, chat;

const api = (page, method, url, body) => page.eval(`fetch(${JSON.stringify(url)}, { method: '${method}', headers: { 'Content-Type': 'application/json' },
    body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }))`);
const BOX = `[...document.querySelectorAll('textarea')].find(t => t.offsetParent)`;
const say = async (page, text) => {
    await page.until(`${BOX}?.disabled === false`, 'the chat');
    await page.type('textarea', text);
    await page.press('Enter', 13);
    await page.text(text);
};
const openWith = async (page, name) => {
    await page.click(`[aria-label^="Open chat with ${name}${run}"]`);
    await page.until(`${BOX}?.disabled === false`, `the chat with ${name}`);
};
const message = text => `[...document.querySelectorAll('[id^="chat-msg-"]')].find(e => e.innerText.includes(${JSON.stringify(text)}))`;
const receipt = (page, text, state) => page.until(`!!${message(text)}?.querySelector('[data-receipt="${state}"]')`, `"${text}" ${state}`);

before(async () => {
    browser = await launch({ shots: path.join(WORK_DIR, 'shots'), net: '198.51.100' });
    [dora, emil] = await Promise.all(['dora', 'emil'].map(n => browser.newPage(n)));
});
after(() => browser?.close());

test('two friends open their chat', async () => {
    await Promise.all([dora, emil].map(async page => {
        await page.goto(`${ORIGIN}/register`);
        for (const [i, value] of [page.name + run, PASSWORD, PASSWORD, INVITE_CODE].entries()) await page.type('form input', value, i);
        await page.click('button[type=submit]');
        await page.until(`location.pathname === '/dashboard'`, 'the dashboard', 30_000);
    }));
    assert.ok((await api(dora, 'POST', '/api/friends/request', { name: 'emil' + run })).status < 300);
    const id = JSON.stringify((await api(emil, 'GET', '/api/friends/requests')).data).match(/"id":"?([\w-]+)"?/)[1];
    assert.ok((await api(emil, 'POST', `/api/friends/requests/${id}/accept`)).status < 300);
    await Promise.all([dora, emil].map(p => p.goto(`${ORIGIN}/dashboard`)));
    await openWith(dora, 'emil');
    await say(dora, 'ok');
    chat = (await api(dora, 'GET', '/api/groups')).data.directs[0].id;
});

test('a message is marked as read once the other one opens the chat', async () => {
    await receipt(dora, 'ok', 'sent');
    await openWith(emil, 'dora');
    await receipt(dora, 'ok', 'read');
});

test('"is typing" comes and goes', async () => {
    await emil.type('textarea', 'let me th');
    await dora.text(`emil${run} is typing`);
    await emil.press('Enter', 13);
    await dora.text('let me th');
    await dora.until(`!document.body.innerText.includes('is typing')`, 'no longer typing', 2000);
});

test('emoji reactions: next to the bubble, which keeps its size, and never outside the chat', async () => {
    const size = `(() => { const r = ${message('ok')}.querySelector('[class*="max-w-"]').getBoundingClientRect(); return [r.width, r.height].join() })()`;
    const inside = `(() => {
        const el = document.querySelector('[aria-label="More emojis"], [aria-label="React with 🍕"]').closest('.w-max');
        const r = el.getBoundingClientRect(), list = [...document.querySelectorAll('[data-chat-scroll]')].find(e => e.offsetParent).getBoundingClientRect();
        return r.left >= list.left && r.right <= list.right && r.top >= list.top && r.bottom <= innerHeight;
    })()`;
    const before = await dora.eval(size);
    for (const [page, width] of [[dora, 1280], [emil, 320]]) {
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 640, deviceScaleFactor: 1, mobile: width < 500 });
        await sleep(300);
        for (const text of ['ok', 'let me th']) {
            for (const button of ['React', 'Message actions']) {
                await page.eval(`(() => { const e = ${message(text)}; e.scrollIntoView({ block: 'nearest' }); e.querySelector('[aria-label="${button}"]').click() })()`);
                await page.until(inside, `the emojis for "${text}" in view (${button}, ${width}px)`, 2000);
                await page.eval(`document.querySelector('[aria-label="More emojis"]').click()`);
                await page.until(inside, `all emojis for "${text}" in view (${button}, ${width}px)`, 2000);
                await page.press('Escape', 27);
                await page.until(`!document.querySelector('[aria-label="React with 🍕"]')`, 'the emojis closed');
            }
        }
        await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await sleep(300); // a new window size closes the emojis
    }
    const chip = `${message('ok')}.querySelector('[aria-label=Reactions] button')`;
    await emil.eval(`${message('ok')}.querySelector('[aria-label="React"]').click()`);
    await emil.click('[aria-label="React with ❤️"]');
    await dora.until(`${chip}?.innerText.trim() === '❤️'`, 'the reaction');
    await dora.eval(`${chip}.click()`);
    await emil.until(`/2/.test(${chip}?.innerText)`, 'both reacted');
    assert.equal(await dora.eval(size), before, 'the bubble changed its size');
    await dora.shot('reactions');
    await emil.eval(`${chip}.click()`);
    await dora.eval(`${chip}.click()`);
    await emil.until(`!${message('ok')}.querySelector('[aria-label=Reactions]')`, 'the reactions taken back');
});

test('the safety number is the same for both and can be checked', async () => {
    const number = page => page.eval(`document.querySelector('[data-safety-number]').innerText.replace(/\\s+/g, ' ')`);
    for (const page of [dora, emil]) {
        await page.click('[aria-label="Chat settings"]');
        await page.until(`!!document.querySelector('[data-safety-number]')`, 'the safety number');
    }
    assert.match(await number(dora), /^(\d{5} ?){12}$/);
    assert.equal(await number(dora), await number(emil));
    await dora.click(/^The numbers match/);
    await dora.until(`document.querySelector('[aria-label="Safety number"]').innerText.includes('Checked')`, 'the check mark');
    await emil.click('[aria-label="Close chat settings"]');
});

test('the storage bar shows what the chat takes up, live', async () => {
    const used = () => dora.eval(`document.querySelector('[role=meter]').ariaValueText`);
    await dora.until(`!!document.querySelector('[role=meter]')`, 'the storage bar');
    const first = await used();
    assert.match(first, /B of 100/);
    await say(emil, 'long '.repeat(60).trim());
    await dora.until(`document.querySelector('[role=meter]').ariaValueText !== ${JSON.stringify(first)}`, 'the new size');
    // Nothing is 30 days old.
    assert.equal(await dora.eval(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Delete').disabled`), true);
});

test('disappearing messages: both are told, and new messages carry the time', async () => {
    await dora.click(/^24 hours$/);
    await emil.text(`dora${run} set new messages to disappear after 24 hours`);
    await say(emil, 'gone tomorrow');
    await dora.until(`!!${message('gone tomorrow')}?.querySelector('[aria-label="Disappearing message"]')`, 'the timer');
    const last = (await api(dora, 'GET', `/api/groups/${chat}/chat/messages`)).data.messages.reduce((a, b) => (b.seq > a.seq ? b : a));
    assert.ok(Math.abs(new Date(last.expiresAt) - Date.now() - 86_400_000) < 60_000);
    await dora.shot('disappearing');
    await dora.click('[aria-label="Close chat settings"]');
});

test('without read receipts neither side sees them', async () => {
    assert.equal((await api(emil, 'PUT', '/api/auth/read-receipts', { on: false })).status, 204);
    await say(dora, 'did you see this?');
    await emil.text('did you see this?');
    await sleep(1000);
    assert.equal(await dora.eval(`!!${message('did you see this?')}.querySelector('[data-receipt=read]')`), false);
});

test('do not disturb: nothing rings, and the caller is told', async () => {
    await emil.eval(`[...document.querySelectorAll('header button')].at(-1).click()`);
    await emil.click(/^Do not disturb$/);
    await dora.until(`!!document.querySelector('.friends-sidebar__status-dot--dnd')`, 'the status');
    await emil.eval(`window.__rang = 0; new MutationObserver(() => { if (document.querySelector('[aria-label="Incoming call"]')) window.__rang++ }).observe(document.body, { childList: true, subtree: true })`);
    await dora.click(`[aria-label="Call emil${run}"]`);
    await dora.text(`doesn't want to be disturbed`);
    await sleep(500);
    assert.equal(await emil.eval('window.__rang'), 0);
    assert.equal(await dora.eval(`!!document.querySelector('[aria-label="Outgoing call"]')`), false);
    // Still so after opening the app again.
    await emil.goto(`${ORIGIN}/dashboard`);
    await emil.until(`!!document.querySelector('header .friends-sidebar__status-dot--dnd')`, 'the status is kept');
});

test('a chat opens although the browser\'s storage does not answer', async () => {
    const { identifier } = await dora.cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const open = indexedDB.open.bind(indexedDB); indexedDB.open = (name, v) => (name === 'voxely-chats' ? {} : open(name, v)); }`,
    });
    await dora.goto(`${ORIGIN}/dashboard`);
    await openWith(dora, 'emil');
    await dora.text('did you see this?');
    await say(dora, 'still works');
    await emil.goto(`${ORIGIN}/dashboard`);
    await openWith(emil, 'dora');
    await emil.text('still works');
    await dora.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
});

test('no page threw an error', () => {
    for (const p of browser.pages()) assert.deepEqual(p.exceptions, [], p.name);
});
