import React from 'react';
import { toast } from '@/lib/toast';
import { useUIStore } from '@/store/useUIStore';
import { navigate } from '@/lib/router';

/** A reminder of an event or countdown went off (see realtime "chat:reminder"). */
export function showReminderToast(d: { groupId: string; groupName: string; messageId: string; kind: string }) {
    const text = d.kind === 'countdown' ? 'A countdown has ended' : 'An event starts soon';
    toast(
        <button
            type="button"
            className="text-left"
            onClick={() => {
                toast.dismiss(`reminder-${d.messageId}`);
                // In a call the chat is one click away; elsewhere open the group's chat.
                if (location.pathname.startsWith('/room/')) return;
                if (location.pathname === '/dashboard') useUIStore.getState().setGroupChatId(d.groupId);
                else navigate(`/dashboard?chat=${d.groupId}`);
            }}
        >
            <span className="block font-semibold">⏰ {d.groupName}</span>
            <span className="block text-sm">{text} – open the chat</span>
        </button>,
        { id: `reminder-${d.messageId}`, duration: 12_000 },
    );
}

/** Someone mentioned the user in a group chat that is not on screen (realtime "chat:mention"). */
export function showMentionToast(d: { groupId: string; groupName: string; senderName: string }) {
    const id = `mention-${d.groupId}`;
    toast(
        <button
            type="button"
            className="text-left"
            onClick={() => {
                toast.dismiss(id);
                if (location.pathname.startsWith('/room/')) return;
                if (location.pathname === '/dashboard') useUIStore.getState().setGroupChatId(d.groupId);
                else navigate(`/dashboard?chat=${d.groupId}`);
            }}
        >
            <span className="block font-semibold">@ {d.groupName}</span>
            <span className="block text-sm">{d.senderName} mentioned you – open the chat</span>
        </button>,
        { id, duration: 10_000 },
    );
}
