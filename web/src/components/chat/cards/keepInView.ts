import { useEffect, type RefObject } from 'react';

/** Scrolls the chat just enough that the message `el` belongs to is fully visible again – if it was on screen. */
export function keepInView(el: HTMLElement) {
    const scroller = el.closest<HTMLElement>('[data-chat-scroll]');
    if (!scroller) return; // e.g. the copy in the message menu
    const bubble = el.closest<HTMLElement>('[id^="chat-msg-"]') ?? el;
    const r = bubble.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const margin = 12;
    if (r.top >= box.bottom || r.bottom <= box.bottom - margin) return; // off screen, or fits
    // Down far enough for the bottom, never so far that the top leaves.
    const by = Math.min(r.bottom - box.bottom + margin, r.top - box.top - margin);
    if (by > 0) scroller.scrollBy({ top: by, behavior: 'smooth' });
}

/**
 * A card that grows (a roll lands, responses load, an item is added) scrolls
 * the chat just enough to be fully visible again – if it was on screen.
 */
export function useKeepInView(ref: RefObject<HTMLElement | null>) {
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        let lastHeight = el.offsetHeight;
        const ro = new ResizeObserver(() => {
            const h = el.offsetHeight;
            const grew = h > lastHeight;
            lastHeight = h;
            if (grew) keepInView(el);
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref]);
}
