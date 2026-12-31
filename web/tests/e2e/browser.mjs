/**
 * Drives a headless Chrome over the DevTools protocol, with Node only (no
 * npm). Every page gets its own profile, like a person on their own device.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const sleep = ms => new Promise(r => setTimeout(r, ms));

function chromePath() {
    const found = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        .find(p => p && existsSync(p));
    if (!found) throw new Error('Chrome not found (set CHROME=/path/to/chrome)');
    return found;
}

/** `net`: the pages' addresses start with it (test files run side by side). */
export async function launch({ shots, net = '192.0.2' }) {
    const profile = mkdtempSync(path.join(tmpdir(), 'voxely-e2e-'));
    const proc = spawn(chromePath(), [
        '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--mute-audio',
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
        // A computer with a mouse, also on a CI machine without one (the app hides push-to-talk on phones).
        '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const url = await new Promise((resolve, reject) => {
        let err = '';
        proc.stderr.on('data', d => {
            err += d;
            const m = /ws:\/\/\S+/.exec(err);
            if (m) resolve(m[0]);
        });
        proc.on('exit', code => reject(new Error(`Chrome exited (${code}): ${err.slice(-500)}`)));
    });
    const ws = new WebSocket(url);
    await new Promise(r => (ws.onopen = r));

    let lastId = 0;
    const waiting = new Map();
    const pages = new Map();
    let people = 0;
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
        waiting.set(++lastId, { resolve, reject });
        ws.send(JSON.stringify({ id: lastId, method, params, sessionId }));
    });
    ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.id) {
            const w = waiting.get(m.id);
            waiting.delete(m.id);
            if (m.error) w.reject(new Error(m.error.message));
            else w.resolve(m.result);
        } else if (m.method === 'Page.javascriptDialogOpening') {
            // "Leave this page?" during a call
            send('Page.handleJavaScriptDialog', { accept: true }, m.sessionId).catch(() => {});
        } else if (m.method === 'Runtime.exceptionThrown') {
            const d = m.params.exceptionDetails;
            pages.get(m.sessionId)?.exceptions.push(d.exception?.description ?? d.text);
        }
    };

    async function newPage(name) {
        const { browserContextId } = await send('Target.createBrowserContext');
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const cdp = (method, params) => send(method, params, sessionId);
        await cdp('Runtime.enable');
        await cdp('Page.enable');
        await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        // Everyone has an address of their own (the server limits requests per address).
        await cdp('Network.enable');
        await cdp('Network.setExtraHTTPHeaders', { headers: { 'X-Forwarded-For': `${net}.${++people}` } });
        // Lets the tests ask WebRTC what really arrived.
        await cdp('Page.addScriptToEvaluateOnNewDocument', {
            source: 'window.__pcs=[];window.RTCPeerConnection=class extends RTCPeerConnection{constructor(...a){super(...a);window.__pcs.push(this)}};',
        });

        const page = {
            name,
            exceptions: [],
            cdp,
            async eval(expression) {
                const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
                if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
                return r.result.value;
            },
            async goto(to) {
                await cdp('Page.navigate', { url: to });
                await sleep(300);
            },
            async until(expression, what, ms = 15_000) {
                const end = Date.now() + ms;
                while (Date.now() < end) {
                    if (await page.eval(expression).catch(() => false)) return;
                    await sleep(100);
                }
                await Promise.all([...pages.values()].map(p => p.shot('failed')));
                const seen = await page.eval('location.pathname + "\\n" + document.body.innerText.slice(0, 800)').catch(String);
                throw new Error(`${name}: waited ${ms / 1000} s for: ${what}\n--- the page shows ---\n${seen}`);
            },
            text: (t, ms) => page.until(`document.body.innerText.includes(${JSON.stringify(t)})`, `the text "${t}"`, ms),
            has: t => page.eval(`document.body.innerText.includes(${JSON.stringify(t)})`),
            /** Clicks the first visible match of a selector, or of a button's text or label (a RegExp). */
            async click(target) {
                const el = target instanceof RegExp
                    ? `[...document.querySelectorAll('button,a')].find(e => ${target}.test(e.innerText.trim() || e.ariaLabel || '') && e.offsetParent)`
                    : `[...document.querySelectorAll(${JSON.stringify(target)})].find(e => e.offsetParent)`;
                await page.until(`!!${el}`, `something to click: ${target}`);
                await page.eval(`${el}.click()`);
            },
            async type(selector, text, index = 0) {
                const el = `[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => e.offsetParent)[${index}]`;
                await page.until(`!!${el} && !${el}.disabled`, `the field ${selector}`);
                await page.eval(`${el}.focus()`);
                await cdp('Input.insertText', { text });
            },
            async press(key, code) {
                await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, text: key === 'Enter' ? '\r' : undefined });
                await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
            },
            async chooseFile(file, selector = 'input[type=file]') {
                await page.until(`!!document.querySelector(${JSON.stringify(selector)})`, 'the file input');
                const { root } = await cdp('DOM.getDocument', {});
                const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector });
                await cdp('DOM.setFileInputFiles', { nodeId, files: [file] });
            },
            /** Allows notifications, and returns an eval() for the page's service worker. */
            async serviceWorker() {
                await send('Browser.grantPermissions', { permissions: ['notifications'], browserContextId });
                await page.until('navigator.serviceWorker.ready.then(r => !!r.active)', 'the service worker');
                const { targetInfos } = await send('Target.getTargets', { filter: [{ type: 'service_worker' }] });
                const worker = targetInfos.find(t => t.browserContextId === browserContextId && t.url.endsWith('/sw.js')); // Chrome has some of its own
                const { sessionId: id } = await send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
                return async expression => {
                    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, id);
                    if (r.exceptionDetails) throw new Error(`${name}, service worker: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
                    return r.result.value;
                };
            },
            /** Stops the page's JavaScript; its connections stay open, as in a frozen tab. */
            async freeze() {
                await cdp('Debugger.enable');
                const paused = cdp('Runtime.evaluate', { expression: 'debugger' });
                paused.catch(() => {});
                await sleep(300);
                return async () => {
                    await cdp('Debugger.resume');
                    await paused;
                    await cdp('Debugger.disable');
                };
            },
            async shot(label) {
                mkdirSync(shots, { recursive: true });
                const r = await Promise.race([cdp('Page.captureScreenshot'), sleep(3000)]).catch(() => null);
                if (r) writeFileSync(path.join(shots, `${name}-${label}.png`), Buffer.from(r.data, 'base64'));
            },
        };
        pages.set(sessionId, page);
        return page;
    }

    return {
        newPage,
        pages: () => [...pages.values()],
        async close() {
            const gone = new Promise(r => proc.once('exit', r));
            proc.kill();
            await gone;
            // Chrome's crash handler and updater live on and hold this pipe: Node would wait for them.
            proc.stderr.destroy();
            ws.close();
            // They may still write to the profile, too: what is left of it is in the temporary directory.
            try {
                rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
            } catch (err) {
                console.warn('profile not removed:', err.message);
            }
        },
    };
}
