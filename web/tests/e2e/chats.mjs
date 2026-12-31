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

const signUp = async page => {
    await page.goto(`${ORIGIN}/register`);
    for (const [i, value] of [page.name + run, PASSWORD, PASSWORD, INVITE_CODE].entries()) await page.type('form input', value, i);
    await page.click('button[type=submit]');
    await page.until(`location.pathname === '/dashboard'`, 'the dashboard', 30_000);
};
const befriend = async (a, b) => {
    assert.ok((await api(a, 'POST', '/api/friends/request', { name: b.name + run })).status < 300);
    const id = JSON.stringify((await api(b, 'GET', '/api/friends/requests')).data).match(/"id":"?([\w-]+)"?/)[1];
    assert.ok((await api(b, 'POST', `/api/friends/requests/${id}/accept`)).status < 300);
};

before(async () => {
    browser = await launch({ shots: path.join(WORK_DIR, 'shots'), net: '198.51.100' });
    [dora, emil] = await Promise.all(['dora', 'emil'].map(n => browser.newPage(n)));
});
after(() => browser?.close());

test('two friends open their chat', async () => {
    await Promise.all([dora, emil].map(signUp));
    await befriend(dora, emil);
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

test('switching chats: straight to the other one, and what was typed stays with its chat', async () => {
    const finn = await browser.newPage('finn');
    await signUp(finn);
    await befriend(dora, finn);
    await dora.goto(`${ORIGIN}/dashboard`);
    await openWith(dora, 'emil');
    // Counts the moments without any chat on the page: then the dashboard shows.
    await dora.eval(`window.__gaps = 0; new MutationObserver(() => { if (!document.querySelector('[data-chat-scroll]')) window.__gaps++ }).observe(document.body, { childList: true, subtree: true })`);
    await dora.type('textarea', 'for emil, not finished');
    await openWith(dora, 'finn');
    await dora.until(`${BOX}?.value === ''`, 'the box with ""');
    await dora.type('textarea', 'for finn');
    await openWith(dora, 'emil');
    await dora.until(`${BOX}?.value === 'for emil, not finished'`, 'the box with "for emil, not finished"');
    // Editing a message does not cost the draft.
    await dora.eval(`${message('ok')}.querySelector('[class*="max-w-"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 }))`);
    await dora.click(/^Edit$/);
    await dora.until(`${BOX}.value === 'ok'`, 'the message to edit');
    await dora.press('Escape', 27);
    await dora.until(`${BOX}.value === 'for emil, not finished'`, 'the draft again');
    await dora.press('Enter', 13);
    await emil.text('for emil, not finished');
    await openWith(dora, 'finn');
    await dora.until(`${BOX}?.value === 'for finn'`, 'the box with "for finn"');
    await openWith(dora, 'emil');
    await dora.until(`${BOX}?.value === ''`, 'the box with ""');
    assert.equal(await dora.eval('window.__gaps'), 0, 'the dashboard showed in between');
});

test('unread messages show in the tab\'s title and on the app\'s icon', async () => {
    const { identifier } = await emil.cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `navigator.setAppBadge = async n => { window.__badge = n }; navigator.clearAppBadge = async () => { window.__badge = 0 };`,
    });
    await emil.goto(`${ORIGIN}/dashboard`);
    await emil.until(`document.title === 'Voxely' && window.__badge === 0`, 'nothing unread');
    await say(dora, 'one');
    await say(dora, 'two');
    await emil.until(`document.title === '(2) Voxely' && window.__badge === 2`, 'two unread');
    await openWith(emil, 'dora');
    await emil.until(`document.title === 'Voxely' && window.__badge === 0`, 'nothing unread');
    // The chat is open, but in a background tab: not read until it is in view again.
    const show = state => emil.eval(`Object.defineProperty(document, 'visibilityState', { value: '${state}', configurable: true }); document.dispatchEvent(new Event('visibilitychange'))`);
    await show('hidden');
    await say(dora, 'three');
    await emil.until(`document.title === '(1) Voxely'`, 'one unread');
    await receipt(dora, 'three', 'sent');
    await show('visible');
    await emil.until(`document.title === 'Voxely'`, 'nothing unread');
    await receipt(dora, 'three', 'read');
    await emil.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
});

test('a call is declined and accepted with the notification\'s buttons; a phone\'s screen stays on', async () => {
    // A phone, as far as the call can tell.
    const { identifier } = await emil.cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const mm = window.matchMedia.bind(window); window.matchMedia = q => (q === '(hover: none) and (pointer: coarse)' ? mm('all') : mm(q));
            window.__locks = 0; navigator.wakeLock.request = async () => { window.__locks++; return { released: false, release: async () => { window.__locks-- } } }; }`,
    });
    await emil.goto(`${ORIGIN}/dashboard`);
    const worker = await emil.serviceWorker();
    const doraId = (await api(dora, 'GET', '/api/auth/me')).data.user.id;
    // As the browser does it; events of our own can't wait by themselves.
    const fire = (type, init) => `(async () => {
        const jobs = [], e = new ${type}(${init});
        Object.defineProperty(e, 'waitUntil', { value: p => jobs.push(p) });
        self.dispatchEvent(e);
        await Promise.all(jobs);
    })()`;
    const push = { type: 'call', title: 'dora', body: 'Incoming call', tag: `call-${doraId}`, url: '/dashboard', callerId: doraId };
    const ring = async button => {
        await dora.click(`[aria-label="Call emil${run}"]`);
        await emil.until(`!!document.querySelector('[aria-label="Incoming call"]')`, 'the call');
        await worker(fire('PushEvent', `'push', { data: ${JSON.stringify(JSON.stringify(push))} }`));
        assert.equal(await worker(`self.registration.getNotifications().then(l => l.map(n => n.actions.map(a => a.title).join()).join('|'))`), 'Accept,Decline');
        await worker(`self.registration.getNotifications().then(([notification]) => ${fire('NotificationEvent', `'notificationclick', { notification, action: '${button}' }`)})`);
        assert.equal(await worker('self.registration.getNotifications().then(l => l.length)'), 0);
    };
    await ring('decline');
    await dora.text('declined the call');
    await emil.until(`!document.querySelector('[aria-label="Incoming call"]')`, 'it stopped ringing');
    assert.equal(await emil.eval('location.pathname'), '/dashboard');

    await ring('accept');
    await Promise.all([dora, emil].map(p => p.until(`location.pathname.startsWith('/room/')`, 'the call')));
    assert.equal(await emil.eval('location.pathname'), await dora.eval('location.pathname'));
    await emil.until('window.__locks === 1', 'the screen is kept on');
    await emil.click(/^Leave$/);
    await emil.until(`!!document.querySelector('[role=dialog]')`, 'the leave dialog');
    await emil.eval(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.innerText.trim() === 'Leave').click()`);
    await emil.until('window.__locks === 0', 'the screen may go off again');
    await emil.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await Promise.all([dora, emil].map(p => p.goto(`${ORIGIN}/dashboard`)));
    await openWith(dora, 'emil');
    await openWith(emil, 'dora');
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
