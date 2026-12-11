import React from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight } from '@/lib/icons';
import { useRightPanelLayout } from '@/hooks/useRoomHooks';
import { useUIStore } from '@/store/useUIStore';

/**
 * A panel on the right of the room, in the chat's place and at its width
 * (one of them at a time). Takes the whole width when the room would get too
 * narrow next to it.
 */
export function RightPanel({
    label,
    icon,
    title,
    closeLabel,
    onClose,
    children,
}: {
    label: string;
    icon: React.ReactNode;
    title: React.ReactNode;
    closeLabel: string;
    onClose: () => void;
    children: React.ReactNode;
}) {
    const width = useUIStore(s => s.chatSidebarWidth);
    const panel = useRightPanelLayout(width);
    if (typeof document === 'undefined') return null;

    return createPortal(
        <aside
            aria-label={label}
            className="fixed top-(--header-height) right-0 bottom-0 z-(--z-panel) flex flex-col bg-background border-l border-line-subtle"
            style={{ width: panel.full ? '100%' : `${panel.width}px` }}
        >
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b shrink-0 border-line-subtle bg-surface">
                <div className="flex items-center gap-2 min-w-0">
                    {icon}
                    <span className="font-semibold text-sm text-text-main truncate">{title}</span>
                </div>
                <button onClick={onClose} aria-label={closeLabel} className="shrink-0 p-1 rounded-lg text-text-muted transition-colors hover:bg-tint hover:text-text-main">
                    <ChevronRight className="w-4 h-4" />
                </button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4">{children}</div>
        </aside>,
        document.body,
    );
}
