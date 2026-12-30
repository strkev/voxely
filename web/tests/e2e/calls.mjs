/**
 * A call as people have it: real browsers, the real binary, LiveKit and
 * PostgreSQL. Started by run.sh, which passes the addresses.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, sleep } from './browser.mjs';

const { ORIGIN, INVITE_CODE, WORK_DIR, LIVEKIT_PID } = process.env;
const run = Date.now().toString(36).slice(-5);
let browser, ann, ben, guest, group;

const api = (page, method, url, body) => page.eval(`fetch(${JSON.stringify(url)}, { method: '${method}', headers: { 'Content-Type': 'application/json' },
    body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }))`);
const tiles = (page, n) => page.until(`document.querySelectorAll('.lk-participant-tile').length === ${n}`, `${n} people in the call`);
const joined = (page, ms) => page.until(`!!document.querySelector('.lk-participant-tile') && !/Securing your connection|Connection secured/i.test(document.body.innerText)`, 'being in the call', ms);
/**
 * Samples decoded from audio that arrived. What cannot be decrypted is dropped,
 * and the browser fills the gap with "concealed" samples: those do not count.
 */
const heard = page => page.eval(`(async () => { const n = {}; for (const pc of window.__pcs) (await pc.getStats()).forEach(s => { if (s.type === 'inbound-rtp' && s.kind === 'audio') n[s.id] = (s.totalSamplesReceived || 0) - (s.concealedSamples || 0) }); return n })()`);
async function hears(page) {
    const start = await heard(page); // per track: those of people who left disappear
    const end = Date.now() + 10_000;
    while (Date.now() < end) {
        await sleep(300);
        const now = await heard(page);
        if (Object.keys(now).some(id => now[id] - (start[id] ?? 0) > 24_000)) return; // half a second
    }
    await page.shot('failed');
    assert.fail(`${page.name} hears nothing`);
}
const openChat = async page => {
    if (!await page.eval(`!!document.querySelector('textarea')?.offsetParent`)) await page.click(/^Chat/);
    await page.until(`!!document.querySelector('textarea') && !document.querySelector('textarea').disabled`, 'the chat');
};
const say = async (page, text) => {
    await openChat(page);
    await page.type('textarea', text);
    await page.press('Enter', 13);
};
const leave = async page => {
    await page.click(/^Leave$/);
    await page.until(`!!document.querySelector('[role=dialog]')`, 'the leave dialog');
    await page.eval(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.innerText.trim() === 'Leave').click()`);
};

before(async () => {
    browser = await launch({ shots: path.join(WORK_DIR, 'shots') });
    [ann, ben, guest] = await Promise.all(['ann', 'ben', 'guest'].map(n => browser.newPage(n)));
});
after(() => browser?.close());

test('sign up, become friends, share a group', async () => {
    await Promise.all([ann, ben].map(async page => {
        await page.goto(`${ORIGIN}/register`);
        for (const [i, value] of [page.name + run, 'e2e-Pass-83!x-long', 'e2e-Pass-83!x-long', INVITE_CODE].entries()) await page.type('form input', value, i);
        await page.click('button[type=submit]');
        await page.until(`location.pathname === '/dashboard'`, 'the dashboard', 30_000);
    }));
    assert.ok((await api(ann, 'POST', '/api/friends/request', { name: 'ben' + run })).status < 300);
    const requests = (await api(ben, 'GET', '/api/friends/requests')).data;
    const id = JSON.stringify(requests).match(/"id":"?([\w-]+)"?/)[1];
    assert.ok((await api(ben, 'POST', `/api/friends/requests/${id}/accept`)).status < 300);
    assert.ok((await api(ann, 'POST', '/api/groups', { name: 'Crew' })).status < 300);
    group = (await api(ann, 'GET', '/api/groups')).data.groups[0].id;
    const benId = (await api(ben, 'GET', '/api/auth/me')).data.user.id;
    assert.ok((await api(ann, 'POST', `/api/groups/${group}/members`, { userId: benId })).status < 300);
});

test('two people join and hear each other', async () => {
    await ann.goto(`${ORIGIN}/room/${group}`);
    await joined(ann);
    await ben.goto(`${ORIGIN}/room/${group}`);
    await joined(ben);
    await Promise.all([tiles(ann, 2), tiles(ben, 2)]);
    await Promise.all([hears(ann), hears(ben)]);
});

test('group chat reaches the other side, both ways', async () => {
    await say(ann, 'hello from ann');
    await openChat(ben);
    await ben.text('hello from ann');
    await say(ben, 'hello from ben');
    await ann.text('hello from ben');
});

test('a guest joins the call by link, once, and sees no group chat', async () => {
    await ann.click('[aria-label^="Invite a guest"]');
    await ann.click(/^Create guest link/);
    await ann.until(`!!document.querySelector('[aria-label="Guest link"]')?.value`, 'the guest link');
    const link = await ann.eval(`document.querySelector('[aria-label="Guest link"]').value`);
    await ann.click('[aria-label^="Close"]');
    await guest.goto(link);
    await guest.type('#guest-name', 'Gina');
    await guest.click(/^Join call/);
    await joined(guest);
    await Promise.all([tiles(guest, 3), tiles(ann, 3)]);
    await ann.text('Gina (Guest)');
    await hears(guest);
    assert.equal(await guest.has('Chat'), false);
    assert.equal(await guest.has('hello from'), false);
    assert.equal((await api(ben, 'POST', '/api/guest/check', { token: link.split('#')[1] })).status, 404, 'the link works twice');
});

test('files arrive, but not at guests of a group', async () => {
    const small = path.join(WORK_DIR, 'notes.txt'), big = path.join(WORK_DIR, 'photo.bin');
    writeFileSync(small, 'hello');
    writeFileSync(big, randomBytes(2_000_000));
    await guest.eval(`window.__files = 0; new MutationObserver(() => { if (/notes\\.txt|photo\\.bin/.test(document.body.innerText)) window.__files++ }).observe(document.body, { childList: true, subtree: true, characterData: true })`);
    await openChat(ann);
    await openChat(ben);
    // "Download File" only appears after the size and SHA-256 were checked.
    const downloads = n => `(document.body.innerText.match(/Download File/g) || []).length === ${n}`;
    await ann.chooseFile(small);
    await ben.until(downloads(1), 'the small file');
    await ben.chooseFile(big);
    await ann.until(downloads(2), 'the big file', 30_000);
    assert.equal(await ann.has('Blocked') || await ben.has('Blocked'), false);
    await sleep(1000);
    assert.equal(await guest.eval('window.__files'), 0, 'the guest got a file');
});

test('joining works next to a frozen tab, which comes back by itself', async () => {
    await leave(guest);
    await guest.text('You left the call');
    await leave(ben);
    await ben.until(`location.pathname === '/dashboard'`, 'the dashboard');
    await tiles(ann, 1);
    const thaw = await ann.freeze(); // she holds the room key
    await ben.goto(`${ORIGIN}/room/${group}`);
    await joined(ben, 25_000);
    await thaw();
    await Promise.all([tiles(ann, 2), tiles(ben, 2)]);
    await Promise.all([hears(ann), hears(ben)]);
});

test('without the media server, joining ends in a clear message', async () => {
    process.kill(Number(LIVEKIT_PID), 'SIGKILL'); // asked nicely, it waits for running calls to end
    await sleep(500);
    await guest.goto(`${ORIGIN}/login`);
    const other = await browser.newPage('cat');
    await other.goto(`${ORIGIN}/`);
    assert.equal((await api(other, 'POST', '/api/auth/register', { name: 'cat' + run, password: 'e2e-Pass-83!x-long', inviteCode: INVITE_CODE })).status, 201);
    const room = (await api(other, 'POST', '/api/rooms', {})).data.room.id;
    await other.goto(`${ORIGIN}/room/${room}`);
    await other.text('Connection Failed', 40_000);
    await other.text('Retry');
});

test('no page threw an error', () => {
    for (const p of browser.pages()) assert.deepEqual(p.exceptions, [], p.name);
});
