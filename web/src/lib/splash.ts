// The loading screen of the installed app (#vx-splash, styles/splash.css)
// goes as soon as the app has drawn something of its own.

let done = false;

export function hideSplash() {
    if (done) return;
    done = true;
    performance.mark?.('vx-splash-hidden'); // when it went, for measuring
    const el = document.getElementById('vx-splash');
    if (!el) return;
    el.classList.add('vx-splash-out');
    setTimeout(() => el.remove(), 200);
}
