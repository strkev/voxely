import { toast } from '@/lib/toast';

export interface RoomToastMessage { id?: string; name: string; text: string }

/**
 * Short notice at the top of the room (chat message, file, system hint).
 * Only the newest is shown; a click opens the chat, or the settings for
 * system notices.
 */
export function showRoomToast(msg: RoomToastMessage, actions: { openChat: () => void; openSettings: () => void }) {
    // Remove all current toasts so only the newest one is visible instantly
    toast.remove();
    
    toast.custom((t) => (
        <div
            className={`${t.visible ? 'animate-in slide-in-from-top-4 fade-in' : 'animate-out fade-out zoom-out-95'
                } duration-300 max-w-[300px] w-full bg-surface backdrop-blur-xl border border-line shadow-2xl rounded-2xl p-4 pointer-events-auto flex items-start flex-col gap-1 transition-all text-left cursor-pointer hover:border-primary/40`}
            onClick={() => {
                toast.dismiss(t.id);
                if (msg.name === 'System') {
                    actions.openSettings();
                } else {
                    actions.openChat();
                }
            }}
        >
            <div className="flex items-center gap-2">
                <span className="flex h-2 w-2 rounded-full bg-primary animate-pulse" />
                <span className="text-xs font-bold text-text-main truncate">{msg.name}</span>
            </div>
            <p className="text-sm text-text-muted line-clamp-2 leading-relaxed break-words w-full">
                {msg.text}
            </p>
        </div>
    ), { id: msg.id || Date.now().toString(), duration: 1500, position: 'top-center' });
}
