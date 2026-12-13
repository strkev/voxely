import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { X } from '@/lib/icons';

/**
 * The one dialog shell of the app: portal, dimmed backdrop, stacking layer,
 * focus trap, Escape and backdrop click to close, scroll lock and the shared
 * open animation. Content and panel size stay with the caller.
 *
 *   <Modal title="Create group" onClose={close}>…</Modal>      standard header + close button
 *   <Modal label="Incoming call" onClose={undefined}>…</Modal> not dismissable, own layout
 */

export type ModalLayer = 'modal' | 'nested' | 'call' | 'blocking';

const LAYER_CLASS: Record<ModalLayer, string> = {
    modal: 'z-(--z-modal)',
    nested: 'z-(--z-modal-nested)',
    call: 'z-(--z-call)',
    blocking: 'z-(--z-blocking)',
};

export interface ModalProps {
    /** Close request (Escape, backdrop, close button). Leave undefined for a dialog the user must answer. */
    onClose?: () => void;
    /** Shows the standard header with this title and a close button, and names the dialog. */
    title?: React.ReactNode;
    /** Accessible name when there is no visible title. */
    label?: string;
    /** id of an element inside the dialog that names it (instead of title/label). */
    labelledBy?: string;
    layer?: ModalLayer;
    /** Classes for the panel: width, height, padding, background. */
    className?: string;
    /** Classes for the backdrop, e.g. a stronger blur. */
    backdropClassName?: string;
    /** Close on a click on the backdrop (default: true when onClose is set). */
    closeOnBackdrop?: boolean;
    /** Element to focus first; default: the first focusable element, else the panel. */
    initialFocus?: React.RefObject<HTMLElement | null>;
    children: React.ReactNode;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Open dialogs, innermost last: only the top one reacts to Escape and traps Tab.
const stack: symbol[] = [];
let scrollLocks = 0;
let savedOverflow = '';

function lockScroll() {
    if (scrollLocks++ === 0) {
        savedOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
    }
}

function unlockScroll() {
    if (--scrollLocks === 0) document.documentElement.style.overflow = savedOverflow;
}

export function Modal({
    onClose,
    title,
    label,
    labelledBy,
    layer = 'modal',
    className,
    backdropClassName,
    closeOnBackdrop,
    initialFocus,
    children,
}: ModalProps) {
    const panelRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    // A press that starts inside the panel and ends on the backdrop (text selection) must not close.
    const pressStartedOnBackdrop = useRef(false);

    useEffect(() => {
        const me = Symbol('modal');
        stack.push(me);
        lockScroll();
        const previouslyFocused = document.activeElement as HTMLElement | null;

        // autoFocus does not fire inside portals: focus by hand once mounted.
        // Children's effects run first: keep focus a child has already placed inside.
        const panel = panelRef.current;
        if (!panel?.contains(document.activeElement)) {
            const target = initialFocus?.current ?? panel?.querySelector<HTMLElement>('[autofocus]') ?? panel?.querySelector<HTMLElement>(FOCUSABLE) ?? panel;
            target?.focus({ preventScroll: true });
        }

        const onKeyDown = (e: KeyboardEvent) => {
            if (stack[stack.length - 1] !== me) return;
            // A menu or popover open inside the dialog closes first (it handles Escape itself).
            if (e.key === 'Escape' && document.querySelector('[data-popover-open]')) return;
            if (e.key === 'Escape') {
                // Even a dialog that cannot be dismissed keeps Escape from the page behind it.
                e.stopPropagation();
                onCloseRef.current?.();
                return;
            }
            if (e.key !== 'Tab' || !panel) return;
            const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.offsetParent !== null);
            if (items.length === 0) { e.preventDefault(); panel.focus(); return; }
            const first = items[0];
            const last = items[items.length - 1];
            const active = document.activeElement;
            if (e.shiftKey && (active === first || !panel.contains(active))) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && (active === last || !panel.contains(active))) { e.preventDefault(); first.focus(); }
        };
        // Capture phase on window: runs before page handlers (e.g. the room's
        // Escape that closes side panels), so Escape closes only the dialog.
        window.addEventListener('keydown', onKeyDown, true);

        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            stack.splice(stack.indexOf(me), 1);
            unlockScroll();
            if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
        };
    }, []);

    if (typeof document === 'undefined') return null;

    const backdropCloses = closeOnBackdrop ?? !!onClose;

    return createPortal(
        <div
            className={cn(
                'modal-backdrop fixed inset-0 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm overscroll-contain',
                LAYER_CLASS[layer],
                backdropClassName,
            )}
            onMouseDown={e => { pressStartedOnBackdrop.current = e.target === e.currentTarget; }}
            onClick={e => {
                if (backdropCloses && pressStartedOnBackdrop.current && e.target === e.currentTarget) onClose?.();
                pressStartedOnBackdrop.current = false;
            }}
        >
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-label={title ? undefined : label}
                aria-labelledby={title ? titleId : labelledBy}
                tabIndex={-1}
                className={cn(
                    'modal-panel bg-raised border border-line-subtle rounded-3xl shadow-xl w-full max-w-md max-h-[calc(100dvh-2rem)] flex flex-col',
                    className,
                )}
            >
                {title !== undefined && (
                    <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3 shrink-0">
                        <h2 id={titleId} className="text-lg font-semibold text-text-main truncate">{title}</h2>
                        {onClose && <ModalCloseButton onClick={onClose} />}
                    </div>
                )}
                {children}
            </div>
        </div>,
        document.body,
    );
}

/** Body of a dialog with a standard header: padded and scrollable. */
export function ModalBody({ className, children }: { className?: string; children: React.ReactNode }) {
    return <div className={cn('px-5 pb-5 min-h-0 overflow-y-auto overscroll-contain', className)}>{children}</div>;
}

export function ModalCloseButton({ onClick, className }: { onClick: () => void; className?: string }) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-label="Close"
            className={cn('p-1.5 rounded-lg text-text-muted hover:bg-tint hover:text-text-main transition-colors', className)}
        >
            <X className="w-4 h-4" />
        </button>
    );
}
