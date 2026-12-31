/**
 * A call as people have it: real browsers, the real binary, LiveKit and
 * PostgreSQL. Started by run.sh, which passes the addresses.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, sleep } from './browser.mjs';

const { ORIGIN, INVITE_CODE, WORK_DIR, LIVEKIT_PID, VOXELY_BIN } = process.env;
const PASSWORD = 'e2e-Pass-83!x-long';
const run = Date.now().toString(36).slice(-5);
let browser, ann, ben, guest, group, direct;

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
/** Codec and size of the video that `page` receives from others and really decodes (more than `n` frames within `ms`). */
async function sees(page, codec, n = 20, ms = 10_000) {
    const frames = () => page.eval(`(async () => { const out = {}; for (const pc of window.__pcs) { const r = await pc.getStats(); r.forEach(s => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') out[s.id + s.ssrc] = { n: s.framesDecoded || 0, codec: r.get(s.codecId)?.mimeType, width: s.frameWidth } }) } return out })()`);
    const start = await frames();
    let now;
    for (const end = Date.now() + ms; Date.now() < end;) {
        await sleep(300);
        now = await frames();
        const good = Object.entries(now).find(([id, v]) => v.codec === codec && v.n - (start[id]?.n ?? 0) > n);
        if (good) return good[1];
    }
    await page.shot('failed');
    assert.fail(`${page.name} sees no ${codec} video: ${JSON.stringify(now)}`);
}
/** The box to write in of the chat on screen (a room's own chat stays in the page when closed). */
const BOX = `[...document.querySelectorAll('textarea')].find(t => t.offsetParent)`;
const openChat = async page => {
    if (!await page.eval(`!!${BOX}`)) await page.click(/^Chat/);
    await page.until(`${BOX}?.disabled === false`, 'the chat');
};
const say = async (page, text) => {
    await openChat(page);
    await page.type('textarea', text);
    await page.press('Enter', 13);
};
/** The "File" entry of the + menu: its hint, and whether it can be used. */
const fileEntry = async page => {
    await openChat(page);
    const plus = `[...document.querySelectorAll('[aria-label="Add a poll, card or file"]')].find(e => e.offsetParent)`;
    await page.eval(`${plus}.click()`);
    const item = `[...document.querySelectorAll('[role=menuitem]')].find(e => e.innerText.startsWith('File'))`;
    await page.until(`!!${item}`, 'the + menu');
    const entry = await page.eval(`({ on: !${item}.disabled, hint: ${item}.innerText.split('\\n').at(-1) })`);
    await page.eval(`${plus}.click()`);
    return entry;
};
const pasteFile = page => page.eval(`(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'pasted.png', { type: 'image/png' }));
    ${BOX}.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) })()`);
const leave = async page => {
    await page.click(/^Leave$/);
    await page.until(`!!document.querySelector('[role=dialog]')`, 'the leave dialog');
    await page.eval(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.innerText.trim() === 'Leave').click()`);
};

const friend = name => `[aria-label^="Open chat with ${name}${run}"]`;
/** Opens the 1:1 chat (`button`: which one to click) and waits for it. */
const openDirect = async (page, name, button = friend(name)) => {
    await page.click(button);
    await page.until(`!!document.querySelector('[aria-label="Call ${name}${run}"]') && ${BOX}?.disabled === false`, `the chat with ${name}`);
};
const zeroKnowledge = async (page, button) => {
    await page.click('[role=switch][aria-label="Zero knowledge"]');
    await page.shot(`zero-knowledge-${button.source.replace(/\W/g, '')}`);
    await page.eval(`[...document.querySelectorAll('[role=dialog] button')].find(b => ${button}.test(b.innerText)).click()`);
};
/** What the server has of a chat. */
const stored = async (page, id) => (await api(page, 'GET', `/api/groups/${id}/chat/messages`)).data.messages.length;
const eventually = async (check, what) => {
    for (let i = 0; i < 100; i++) {
        if (await check()) return;
        await sleep(100);
    }
    assert.fail(what);
};

/** How loud the voices are that reach the speakers (loudest moment in 3 s). */
const loudness = page => page.eval(`(async () => {
    const ctx = new AudioContext(), an = ctx.createAnalyser(), buf = new Float32Array(2048);
    ctx.createMediaStreamSource(window.__mix.stream).connect(an);
    let max = 0;
    for (let i = 0; i < 100; i++) {
        await new Promise(r => setTimeout(r, 30));
        an.getFloatTimeDomainData(buf);
        max = Math.max(max, Math.sqrt(buf.reduce((s, x) => s + x * x, 0) / buf.length));
    }
    await ctx.close();
    return max;
})()`);

before(async () => {
    browser = await launch({ shots: path.join(WORK_DIR, 'shots') });
    [ann, ben, guest] = await Promise.all(['ann', 'ben', 'guest'].map(n => browser.newPage(n)));
    // Ben's browser is like Firefox: an AudioContext cannot be sent to a chosen speaker.
    await ben.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `delete AudioContext.prototype.setSinkId;
        const make = AudioContext.prototype.createMediaStreamDestination;
        window.Audio = class extends Audio { constructor(...a) { super(...a); (window.__audios ??= []).push(this) } };
        AudioContext.prototype.createMediaStreamDestination = function () { return window.__mix = make.call(this) };` });
});
after(() => browser?.close());

test('sign up, become friends, share a group', async () => {
    await Promise.all([ann, ben].map(async page => {
        await page.goto(`${ORIGIN}/register`);
        for (const [i, value] of [page.name + run, PASSWORD, PASSWORD, INVITE_CODE].entries()) await page.type('form input', value, i);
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

test('a chat with a friend: from the friends list, with an unread badge', async () => {
    await Promise.all([ann, ben].map(p => p.goto(`${ORIGIN}/dashboard`)));
    await openDirect(ann, 'ben');
    await say(ann, 'hi ben');
    await ann.text('hi ben');
    for (const label of ['Chat settings', `Call ben${run}`, `Invite ben${run}`]) {
        assert.ok(await ann.eval(`!!document.querySelector('[aria-label="${label}"]')`), label);
    }
    await ben.until(`document.querySelector('.friends-sidebar__unread')?.innerText === '1'`, 'the unread badge');
    await ben.shot('direct-unread');
    await openDirect(ben, 'ann');
    await ben.text('hi ben');
    await ben.until(`!document.querySelector('.friends-sidebar__unread')`, 'no badge once read');
    await say(ben, 'hi ann');
    await ann.text('hi ann');
    await ann.shot('direct-chat');
    direct = (await api(ann, 'GET', '/api/groups')).data.directs[0].id;
    assert.equal(await stored(ann, direct), 2);
});

test('zero knowledge: a message waits for someone offline, then leaves the server', async () => {
    await ann.click('[aria-label="Chat settings"]');
    assert.ok(await ann.eval(`!!document.querySelector('aside[aria-label="Chat settings"] [aria-label="Remove ben${run}"]')`), 'removing the friend');
    await ann.shot('direct-settings');
    await zeroKnowledge(ann, /^Turn on$/);
    await Promise.all([ann.text('You turned zero knowledge on'), ben.text(`ann${run} turned zero knowledge on`)]);
    const held = async () => (await api(ann, 'GET', `/api/groups/${direct}/chat/held?after=0`)).data.messages.length;
    const empty = async () => await stored(ann, direct) + await held() === 0;
    await eventually(empty, 'the server still has messages both have received');

    await ben.goto('about:blank');
    await ann.click('[aria-label="Close chat settings"]');
    await say(ann, 'only for our devices');
    await eventually(async () => await held() === 1, 'the message does not wait for ben');
    await ben.goto(`${ORIGIN}/dashboard`);
    await ben.until(`document.querySelector('.friends-sidebar__unread')?.innerText === '1'`, 'the unread badge');
    await eventually(empty, 'the message is still on the server');
    await openDirect(ben, 'ann');
    for (const text of ['hi ben', 'hi ann', 'only for our devices']) await ben.text(text);
    await ann.goto(`${ORIGIN}/dashboard`);
    await openDirect(ann, 'ben');
    for (const text of ['hi ben', 'hi ann', 'only for our devices']) await ann.text(text);
    await ann.shot('zero-knowledge-chat');
});

test('a chat is exported, and imported on a device that has nothing', async () => {
    await ann.eval(`(() => { const make = URL.createObjectURL; URL.createObjectURL = b => { window.__saved = b; return make.call(URL, b) } })()`);
    const exported = async () => {
        await ann.click(/^Export$/);
        await ann.until(`!!window.__saved`, 'the exported file');
        const text = await ann.eval(`window.__saved.text().finally(() => { window.__saved = null })`);
        await ann.until(`!document.querySelector('[role=dialog]')`, 'the export dialog to close');
        return text;
    };
    await ann.click('[aria-label="Chat settings"]');
    await ann.click(/^Export chat/);
    await ann.type('[role=dialog] input[type=password]', 'file-Password-1');
    await ann.shot('export');
    const sealed = await exported();
    assert.equal(sealed.includes('only for our devices'), false);
    await ann.click(/^Export chat/);
    await ann.eval(`document.querySelectorAll('[role=dialog] input[type=radio]')[1].click()`);
    assert.match(await exported(), /hi ben[\s\S]*only for our devices/);

    // Ben's browser data is gone.
    await ben.goto(`${ORIGIN}/robots.txt`);
    await ben.eval(`new Promise(r => { const q = indexedDB.deleteDatabase('voxely-chats'); q.onsuccess = q.onerror = r })`);
    await ben.goto(`${ORIGIN}/dashboard`);
    await openDirect(ben, 'ann');
    assert.equal(await ben.has('only for our devices'), false);
    const file = path.join(WORK_DIR, 'backup.json');
    writeFileSync(file, sealed);
    await ben.click('[aria-label="Chat settings"]');
    await ben.chooseFile(file, '[aria-label="Chat backup file"]');
    await ben.type('[role=dialog] input[type=password]', 'file-Password-1');
    await ben.eval(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.innerText.trim() === 'Import').click()`);
    await ben.text('only for our devices');
    await ben.text('imported ·');
    await ben.shot('imported');

    await zeroKnowledge(ann, /^Turn off$/);
    await ben.text('turned zero knowledge off');
    await ann.click('[aria-label="Close chat settings"]');
    await say(ann, 'stored again');
    await ben.text('stored again');
    await eventually(async () => await stored(ann, direct) >= 1, 'the message is not stored');
});

test('two people join and hear each other', async () => {
    // For the numbers about the shared screen, below.
    await ann.eval(`(() => { const s = JSON.parse(localStorage.getItem('user-settings')); s.state.showDevInfo = true; localStorage.setItem('user-settings', JSON.stringify(s)) })()`);
    await ann.goto(`${ORIGIN}/room/${group}`);
    await joined(ann);
    assert.deepEqual(await fileEntry(ann), { on: false, hint: 'Nobody else is in the call yet' });
    await pasteFile(ann);
    await ann.text('File not sent. Nobody else is in the call yet.');
    await ann.shot('file-alone');
    await ben.goto(`${ORIGIN}/room/${group}`);
    await joined(ben);
    await Promise.all([tiles(ann, 2), tiles(ben, 2)]);
    await ann.until(`!document.body.innerText.includes('File not sent')`, 'the notice gone');
    assert.equal((await fileEntry(ann)).on, true, 'a file can be sent now');
    await ann.click('[aria-label="Close chat"]'); // the call's buttons have no labels next to it
    await Promise.all([hears(ann), hears(ben)]);
});

test('a shared screen arrives, and ends', async () => {
    await ann.click('button:has(+ div + [title="Screen share quality"])');
    await ben.until(`!!document.querySelector('[data-lk-source=screen_share] video')`, 'the shared screen');
    await sees(ben, 'video/VP9');
    const numbers = codec => ann.until(`/^\\d+×\\d+ ${codec}\\b.* · \\d+ fps captured, \\d+ sent/.test(document.querySelector('[data-stream-stats]')?.innerText)`, `numbers about the ${codec} stream`);
    await numbers('VP9');
    await ann.shot('screen-share');

    // Another mode while sharing: the same capture goes on, in another codec.
    await ann.eval(`(() => { const ask = navigator.mediaDevices.getDisplayMedia; window.__asked = 0;
        navigator.mediaDevices.getDisplayMedia = function (...a) { window.__asked++; return ask.apply(this, a) } })()`);
    await ann.click('[title="Screen share quality"]');
    await ann.click(/^Games and video/);
    // Chromium builds without H.264 send VP8 instead.
    const codec = await ann.eval(`RTCRtpSender.getCapabilities('video').codecs.some(c => c.mimeType === 'video/H264') ? 'video/H264' : 'video/VP8'`);
    await sees(ben, codec);
    await numbers(codec.slice(6));
    await ann.shot('screen-share-games');
    // Twice in a row ends in the mode chosen last.
    await ann.click(/^Text and details/);
    await ann.click(/^Games and video/);
    await sleep(1500);
    await sees(ben, codec);
    await ann.click(/^Text and details/);
    await sees(ben, 'video/VP9');
    assert.equal(await ann.eval('window.__asked'), 0, 'asked for the screen again');
    await ann.click('[title="Screen share quality"]');
    await ann.click('button:has(+ div + [title="Screen share quality"])');
    await ben.until(`!document.querySelector('[data-lk-source=screen_share]')`, 'the end of the share');
    await ann.click('[aria-label="Close stats"]');
});

test('the camera follows its quality setting: running, switched off, and before the first time', async () => {
    const camera = `[...document.querySelectorAll('button')].find(b => b.nextElementSibling?.nextElementSibling?.getAttribute('aria-label') === 'Camera options')`;
    const quality = async q => {
        await ann.click('[aria-label="Camera options"]');
        await ann.click(new RegExp(`^${q}$`));
        await ann.click('[aria-label="Camera options"]');
    };
    // What the encoder is set to, and whether a camera is open.
    const sends = (maxBitrate, width) => ann.until(`window.__pcs.flatMap(pc => pc.getSenders()).some(s => s.track?.kind === 'video' && s.track.readyState === 'live'
        && s.track.getSettings().width === ${width} && s.getParameters().encodings.some(e => e.maxBitrate === ${maxBitrate} && e.maxFramerate === 30))`, `the camera at ${width}, ${maxBitrate} bit/s`);
    const open = `window.__cameras.filter(t => t.readyState === 'live').length`;
    await ann.eval(`(() => { const ask = navigator.mediaDevices.getUserMedia; window.__cameras = []; window.__asked = [];
        navigator.mediaDevices.getUserMedia = async function (c) { if (c.video) window.__asked.push(c.video.deviceId); const s = await ask.call(this, c); window.__cameras.push(...s.getVideoTracks()); return s } })()`);
    await quality('720p');
    await sleep(500); // clicked faster than the page draws, the camera would start with 1080p and be restarted
    await ann.eval(`${camera}.click()`);
    await sends(1_500_000, 1280);
    await sees(ben, 'video/VP9');
    assert.equal(await ann.eval('window.__asked.length'), 1, 'restarted for nothing');
    await ann.click('[aria-label="Camera options"]');
    await ann.click(/^fake_device_0$/); // closes the menu
    await ann.until('window.__asked.length === 2', 'the chosen camera');
    await quality('1080p');
    await sends(4_000_000, 1920);
    assert.equal(await ann.eval(open), 1);
    await ann.eval(`${camera}.click()`);
    await ann.until(`${open} === 0`, 'the camera off');
    await quality('720p');
    await sleep(1000);
    assert.equal(await ann.eval(open), 0, 'the camera was opened again');
    await ann.eval(`${camera}.click()`);
    await sends(1_500_000, 1280);
    await sees(ben, 'video/VP9');
    const devices = (await ann.eval('window.__asked')).slice(1).map(d => JSON.stringify(d));
    assert.deepEqual(devices, devices.map(() => devices[0]), 'another camera');
    await quality('1080p');
    await sends(4_000_000, 1920);
    await ann.eval(`${camera}.click()`);
    await ann.until(`${open} === 0`, 'the camera off again');
});

test('background effects are loaded when chosen, and gone without one', async () => {
    const camera = `[...document.querySelectorAll('button')].find(b => b.nextElementSibling?.nextElementSibling?.getAttribute('aria-label') === 'Camera options')`;
    const loaded = `performance.getEntriesByType('resource').some(r => r.name.includes('/mediapipe-'))`;
    // The camera itself has the name of a device, the processor's picture has none.
    const sends = (what, direct) => ann.until(`window.__pcs.flatMap(pc => pc.getSenders()).some(s => s.track?.kind === 'video' && s.track.readyState === 'live' && /fake/.test(s.track.label) === ${direct})`, what, 30_000);
    // A small picture: a CI machine has no graphics card, and its processor hardly manages large ones.
    await ann.click('[aria-label="Camera options"]');
    await ann.click(/^360p$/);
    await ann.click('[aria-label="Camera options"]');
    await sleep(500);
    await ann.eval(`${camera}.click()`);
    await sends('the plain camera', true);
    await sees(ben, 'video/VP9');
    assert.equal(await ann.eval(loaded), false, 'loaded without an effect');
    await ann.click('[aria-label="Camera options"]');
    await ann.click(/^Background effects$/);
    await ann.click(/^Blur$/);
    await sends('the camera with the effect', false);
    assert.equal(await ann.eval(loaded), true);
    await sees(ben, 'video/VP9', 5, 45_000); // starting takes long there, too
    await ann.shot('blur');
    // Chosen while the camera is off, it is there when the camera comes on.
    await ann.click(/^None$/);
    await sends('the plain camera again', true);
    await sees(ben, 'video/VP9');
    await ann.eval(`${camera}.click()`);
    await sleep(500);
    await ann.click(/^Blur$/);
    await ann.eval(`${camera}.click()`);
    await sends('the effect after switching on', false);
    // Fast changes end with the last one.
    for (const effect of [/^None$/, /^Blur$/, /^None$/]) await ann.click(effect);
    await sends('the plain camera at the end', true);
    await sees(ben, 'video/VP9');
    await ann.eval(`${camera}.click()`);
    await ann.click('[aria-label="Close camera effects"]');
});

test('someone can be turned up above 100 %, also in Firefox', async () => {
    const volume = async percent => {
        await ben.eval(`(() => { const s = document.querySelector('input[type=range][aria-label^="Volume of"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(s, ${percent}); s.dispatchEvent(new Event('input', { bubbles: true })) })()`);
        await sleep(700);
        return loudness(ben);
    };
    await ben.click('[title="Adjust Volume"]');
    await ben.until(`!!document.querySelector('input[type=range][aria-label^="Volume of"]')`, 'the volume slider');
    const quiet = await volume(50), normal = await volume(100), loud = await volume(200);
    assert.ok(quiet > 0.001 && normal > quiet * 1.4 && loud > normal * 1.4, `50 %: ${quiet}, 100 %: ${normal}, 200 %: ${loud}`);
    assert.equal(await volume(0) < 0.001, true, 'still heard at 0 %');
    await volume(100);
    await ben.press('Escape', 27);
    const speaker = `window.__audios.find(a => a.srcObject === window.__mix.stream)`;
    assert.deepEqual(await ben.eval(`[${speaker}.paused, ${speaker}.muted, ${speaker}.volume]`), [false, false, 1]);
});

test('push-to-talk: muted, heard only while the key is held', async () => {
    const space = (page, type) => page.cdp('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    // A muted microphone still sends packets, with silence in them: listen.
    const quiet = async page => {
        await sleep(300);
        return await loudness(page) < 0.001;
    };
    await ann.click('[aria-label="Microphone options"]');
    await ann.click('[role=switch][aria-label="Push-to-talk"]');
    await ann.shot('push-to-talk');
    await ann.click('[aria-label="Microphone options"]');
    assert.ok(await quiet(ben), 'heard without the key');
    assert.equal(await ann.eval(`document.activeElement?.tagName`), 'BODY');
    await space(ann, 'rawKeyDown');
    await ann.until(`!!document.querySelector('[data-talking]')`, 'the microphone to show it');
    assert.equal(await quiet(ben), false, 'not heard with the key held');
    await space(ann, 'keyUp');
    await ann.until(`!document.querySelector('[data-talking]')`, 'muted again');
    assert.ok(await quiet(ben), 'still heard after letting go');
    await ann.click('[aria-label="Microphone options"]');
    await ann.click('[role=switch][aria-label="Push-to-talk"]');
    await ann.click('[aria-label="Microphone options"]');
    await ann.click(/^Microphone$/);
    assert.equal(await quiet(ben), false, 'not heard after switching it off');
});

test('group chat reaches the other side, both ways', async () => {
    await say(ann, 'hello from ann');
    await openChat(ben);
    await ben.text('hello from ann');
    await say(ben, 'hello from ben');
    await ann.text('hello from ben');
});

test('chatting with a friend during a call, next to it and with the call minimised', async () => {
    await openDirect(ann, 'ben', `[aria-label="Message ben${run}"]`);
    await say(ann, 'psst');
    await ann.shot('direct-in-call');
    assert.equal(await ann.eval('location.pathname'), `/room/${group}`);
    await ben.until(`document.querySelector('.friends-sidebar__unread')?.innerText === '1'`, 'the unread badge');
    await openDirect(ben, 'ann');
    await ben.until(`location.pathname === '/dashboard' && !!document.querySelector('[data-mini-call]')`, 'the minimised call');
    await ben.text('psst');
    await ben.until(`document.querySelector('[aria-label="Invite ann${run} to this call"]')?.disabled`, 'ann is in the call already');
    await ben.shot('direct-minimised');
    await pasteFile(ben);
    await ben.text('File not sent. Only in a call');
    await hears(ben);
    await ben.goto(`${ORIGIN}/room/${group}`);
    await joined(ben);
    await Promise.all([tiles(ann, 2), tiles(ben, 2)]);
});

test('zero knowledge works in groups too', async () => {
    await ann.click('[aria-label="Close chat"]');
    await openChat(ann);
    const count = await stored(ann, group);
    assert.ok(count >= 2);
    await ann.click('[aria-expanded].rounded-2xl[title*="settings"]');
    await zeroKnowledge(ann, /^Turn on$/);
    await openChat(ben);
    await ben.text(`ann${run} turned zero knowledge on`);
    await eventually(async () => await stored(ann, group) === 0, 'the server still has the group chat');
    await say(ben, 'just us');
    await openChat(ann);
    await ann.text('just us');
    await ann.text('hello from ann');
    await ann.shot('group-zero-knowledge');
    await ann.click('[aria-expanded].rounded-2xl[title*="settings"]');
    await zeroKnowledge(ann, /^Turn off$/);
    await ben.text('turned zero knowledge off');
    await say(ben, 'and back');
    await openChat(ann);
    await ann.text('and back');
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

test('a forgotten password: the admin makes a link, group chat goes on', async () => {
    execFileSync(VOXELY_BIN, ['admin', 'admins', 'allow', 'ann' + run]);
    await leave(ben);
    await ben.until(`location.pathname === '/dashboard'`, 'the dashboard');
    await ann.goto(`${ORIGIN}/admin`);
    const row = `[...document.querySelectorAll('tr')].find(r => r.innerText.includes('ben${run}'))?.querySelector('button')`;
    await ann.until(`!!${row}`, 'ben in the user list');
    await ann.eval(`${row}.click()`);
    await ann.click(/^Reset password/);
    await ann.shot('reset-ask');
    await ann.type('[role=dialog] input[type=password]', PASSWORD);
    await ann.click(/^Create link/);
    await ann.until(`!!document.querySelector('[aria-label="Reset link"]')?.value`, 'the reset link');
    await ann.shot('reset-link');
    const link = await ann.eval(`document.querySelector('[aria-label="Reset link"]').value`);

    // On another device: only the link is needed.
    const phone = await browser.newPage('ben-phone');
    const next = 'another-Pass-94?y-long';
    await phone.goto(link);
    await phone.text('ben' + run);
    await phone.type('#new-password', next);
    await phone.type('#confirm-password', next);
    await phone.shot('reset-form');
    await phone.click('button[type=submit]');
    await phone.until(`location.pathname === '/dashboard'`, 'the dashboard', 30_000);
    await ben.until(`location.pathname !== '/dashboard'`, 'being signed out');
    await phone.goto(link);
    await phone.text('no longer valid');

    await ann.goto(`${ORIGIN}/room/${group}`);
    await joined(ann);
    await phone.goto(`${ORIGIN}/room/${group}`);
    await joined(phone);
    await say(phone, 'back with a new password');
    await openChat(ann);
    await ann.text('back with a new password');
    await ann.text('hello from ann');
    assert.equal(await phone.has('hello from'), false, 'messages from before the reset');
    await say(ann, 'welcome back');
    await phone.text('welcome back');
    await phone.shot('reset-chat');
});

test('without the media server, joining ends in a clear message', async () => {
    process.kill(Number(LIVEKIT_PID), 'SIGKILL'); // asked nicely, it waits for running calls to end
    await sleep(500);
    await guest.goto(`${ORIGIN}/login`);
    const other = await browser.newPage('cat');
    await other.goto(`${ORIGIN}/`);
    assert.equal((await api(other, 'POST', '/api/auth/register', { name: 'cat' + run, password: PASSWORD, inviteCode: INVITE_CODE })).status, 201);
    const room = (await api(other, 'POST', '/api/rooms', {})).data.room.id;
    await other.goto(`${ORIGIN}/room/${room}`);
    await other.text('Connection Failed', 40_000);
    await other.text('Retry');
});

test('no page threw an error', () => {
    for (const p of browser.pages()) assert.deepEqual(p.exceptions, [], p.name);
});
