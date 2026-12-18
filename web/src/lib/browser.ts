/**
 * WebKit: Safari, web apps added to the Dock or Home Screen, and every browser
 * on iPhone and iPad (they all use WebKit there, Chrome included).
 */
export const IS_WEBKIT = typeof navigator !== 'undefined'
    && /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent);

/** iPhone and iPad; iPads ask for desktop pages and pass as a Mac with touch. */
export const IS_IOS = typeof navigator !== 'undefined'
    && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
