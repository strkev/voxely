import { badgeCount } from '@/lib/badge';
import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { MessageSquare, ChevronRight, ChevronDown, ShieldCheck, ShieldAlert, ShieldOff, Pin, Search, Timer, Trash2, X } from '@/lib/icons';
import { ChatSearchBar, searchableText } from '@/components/chat/ChatSearch';
import type { FileTransferInfo } from '@/lib/file-utils';
import { ChatMessage, TypingUser } from '@/components/room/RoomTopbar';
import { Mascot } from '@/components/voxy';
import { useFriendsListWidth, useRightPanelLayout, useWindowWidth } from '@/hooks/useRoomHooks';

// ── Extracted sub-components ──────────────────────────────────────────────────
import { MessageBubble } from '@/components/chat/MessageBubble';
import { FileBubble } from '@/components/chat/FileBubble';
import { TypingIndicatorBubble } from '@/components/chat/TypingIndicator';
import { ChatInput, type Compose } from '@/components/chat/ChatInput';
import { MessageMenu } from '@/components/chat/MessageMenu';
import { ReactionPicker } from '@/components/chat/Reactions';
import { CHAT_EDIT_WINDOW_MS, REPLY_EXCERPT, findMentions, newPoll, noticeText, type CardKind, type ChatCard, type ChatMention, type ChatNotice, type ChatReply } from '@/lib/chat-message';
import type { ChatExtras } from '@/lib/e2ee/group-chat';
import { CardComposer, type CardDraft } from '@/components/chat/cards/CardComposer';
import { usePathname } from '@/lib/router';
import { useCallStore } from '@/store/useCallStore';
import { CardActionsProvider, formatWhen, type CardActions } from '@/components/chat/cards/context';
import { PollComposer } from '@/components/chat/PollComposer';
import { previewText } from '@/components/chat/utils';
import { toast } from '@/lib/toast';

// ── Props ─────────────────────────────────────────────────────────────────────
interface ChatSidebarProps {
    roomId: string;
    currentUserId: string;
    messages: ChatMessage[];
    typingUsers?: TypingUser[];
    /** Group chat: resolves to whether the message was sent. */
    sendMessage: (text: string, extras?: ChatExtras) => void | Promise<boolean>;
    /** Own messages: new text (within 30 minutes) … */
    editMessage?: (id: string, text: string) => void;
    /** … or delete for everyone. */
    deleteMessage?: (id: string) => void;
    /** Pinned messages, most recently pinned first (shown at the top). */
    pinned?: ChatMessage[];
    /** Pin or unpin for everyone in the chat. */
    pinMessage?: (id: string, pinned: boolean) => void;
    /** Responds to a poll or card (null: takes the response back). */
    respond?: (messageId: string, data: Record<string, unknown> | null) => void;
    /** Reacts to a message with an emoji (null: takes it back). */
    react?: (messageId: string, emoji: string | null) => void;
    /** Who is who, for votes and cards. */
    nameOf?: (id: string) => string;
    /** Reminders for events and countdowns (group chat only). */
    reminders?: CardActions['reminders'];
    remind?: CardActions['remind'];
    /** Joins the group's voice room from an event (dashboard group chat). */
    onJoinRoom?: () => void;
    /** Cards that can be created here (polls always can). */
    cardKinds?: CardKind[];
    /** Names for "Who?" draws. */
    memberNames?: string[];
    /** Who can be mentioned with @ (the user may be in the list; left out). */
    mentionables?: ChatMention[];
    /** No file sending here: why (shown greyed out in the + menu). */
    fileUnavailable?: string;
    /** Makes sure a message is loaded (older pages), to jump to it. */
    ensureLoaded?: (id: string) => Promise<boolean>;
    /** Loads one older page (search); resolves to whether still older ones exist. */
    loadOlderPage?: () => Promise<boolean>;
    /** First unread message when the chat was opened: "New messages" goes above it. */
    unreadFrom?: string | null;
    /** Still finding out where unread messages start (no scroll to the bottom yet). */
    unreadPending?: boolean;
    sendTyping?: (isTyping: boolean) => void;
    connected: boolean;
    isOpen: boolean;
    onToggle: () => void;
    unreadCount: number;
    onRead: () => void;
    isDark: boolean;
    width?: number;
    onWidthChange?: (width: number) => void;
    forceCompact?: boolean;
    // File transfer
    fileTransfers?: Map<string, FileTransferInfo>;
    onSendFile?: (file: File) => void;
    maxFileSize?: number;
    // Stored history (group chat)
    title?: string;
    /** Messages are kept (group and 1:1 chat): different empty state and notes. */
    persistent?: boolean;
    /** Where they are kept (see storageNote). */
    storageNote?: string;
    /** Covers the dashboard next to the friends list, instead of a panel at the right. */
    fill?: boolean;
    /** A warning on top of the messages. */
    banner?: React.ReactNode;
    /** Replaces icon and title at the left of the header. */
    heading?: React.ReactNode;
    /** More buttons in the header. */
    headerActions?: React.ReactNode;
    /** Settings of this chat, over its right side. */
    sidePanel?: React.ReactNode;
    /** Shown instead of "Connecting…" when the chat cannot be used. */
    unavailableText?: string;
    hasOlder?: boolean;
    loadingOlder?: boolean;
    onLoadOlder?: () => void;
    /** Off where something else opens the panel (dashboard group chat). */
    showToggle?: boolean;
    /** Room: the shield in the header opens the encryption details (safety numbers). */
    onShowEncryption?: () => void;
    /** A safety number changed: the shield turns amber. */
    encryptionWarning?: boolean;
}

/** Icon buttons in the chat's header. */
export const headerButton = 'w-8 h-8 max-sm:w-9 max-sm:h-9 inline-flex items-center justify-center rounded-lg transition-colors hover:bg-tint disabled:opacity-35 disabled:cursor-not-allowed';

function NoticeIcon({ notice }: { notice: ChatNotice }) {
    const icon = 'w-3.5 h-3.5 shrink-0';
    if (notice.type === 'expiry') return <Timer className={icon} />;
    if (notice.type === 'purge') return <Trash2 className={icon} />;
    return notice.on ? <ShieldCheck className={`${icon} text-success`} /> : <ShieldOff className={icon} />;
}

const noticeTime = (at: Date) => (at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : formatWhen(at.getTime()));

/** Corner of the minimised call, if there is one. */
function useMiniCallCorner() {
    const inCall = useCallStore(s => !!s.activeRoomId);
    const corner = useCallStore(s => s.corner);
    const path = usePathname();
    return inCall && !path.startsWith('/room/') ? corner : null;
}

const NO_MENTIONABLES: ChatMention[] = [];

// ── ChatSidebar ───────────────────────────────────────────────────────────────
export function ChatSidebar({
    currentUserId,
    messages,
    typingUsers = [],
    sendMessage,
    editMessage,
    deleteMessage,
    pinned = [],
    pinMessage,
    respond,
    react,
    nameOf,
    reminders,
    remind,
    onJoinRoom,
    cardKinds = [],
    memberNames = [],
    mentionables: allMentionables = NO_MENTIONABLES,
    fileUnavailable,
    ensureLoaded,
    loadOlderPage,
    unreadFrom = null,
    unreadPending = false,
    sendTyping,
    connected,
    isOpen,
    onToggle,
    unreadCount,
    onRead,
    isDark,
    width = 320,
    onWidthChange,
    forceCompact = false,
    fileTransfers,
    onSendFile,
    maxFileSize = 50 * 1024 * 1024,
    title = 'Call Chat',
    persistent = false,
    storageNote = '',
    fill = false,
    banner,
    heading,
    headerActions,
    sidePanel,
    unavailableText,
    hasOlder = false,
    loadingOlder = false,
    onLoadOlder,
    showToggle = true,
    onShowEncryption,
    encryptionWarning = false,
}: ChatSidebarProps) {
    const [mounted, setMounted] = useState(false);
    const mentionables = React.useMemo(() => allMentionables.filter(m => m.id !== currentUserId), [allMentionables, currentUserId]);

    useEffect(() => {
        const t = setTimeout(() => setMounted(true), 0);
        return () => clearTimeout(t);
    }, []);

    const bottomRef = useRef<HTMLDivElement>(null);
    const messagesContainerRef = useRef<HTMLDivElement>(null);
    const [isAtBottom, setIsAtBottom] = useState(true);
    const [isResizing, setIsResizing] = useState(false);
    // Too wide for the room to fit next to it → the chat takes the whole width.
    const panel = useRightPanelLayout(width);
    const listWidth = useFriendsListWidth();
    // Wide: a readable column in the middle.
    const column = fill ? 'px-[max(0.75rem,calc((100%-48rem)/2))]' : 'px-3';
    // The minimised call floats over the dashboard: keep messages clear of it.
    const windowWidth = useWindowWidth(1200);
    const chatWidth = fill ? windowWidth - listWidth : panel.width;
    const miniCall = useMiniCallCorner();
    const clearance = !miniCall ? undefined
        : fill && chatWidth >= 860 ? { [miniCall.h === 'right' ? 'paddingRight' : 'paddingLeft']: 352 }
            : miniCall.v === 'bottom' && (fill || miniCall.h === 'right') ? { paddingBottom: 212 } : undefined;
    /** Name and buttons do not fit next to each other. */
    const narrow = !!heading && chatWidth < 480;

    useEffect(() => {
        if (!isResizing) return;

        const handleMouseMove = (e: MouseEvent) => {
            if (!onWidthChange) return;
            const newWidth = window.innerWidth - e.clientX;
            const clampedWidth = Math.min(
                window.innerWidth,
                Math.max(320, Math.min(newWidth, window.innerWidth))
            );
            onWidthChange(clampedWidth);
        };

        const handleMouseUp = () => {
            setIsResizing(false);
        };

        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);

        // Prevent body text selection while resizing
        document.body.style.userSelect = 'none';

        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
            document.body.style.userSelect = '';
        };
    }, [isResizing, onWidthChange]);

    // Handle window resize to keep sidebar width in bounds
    useEffect(() => {
        if (typeof window === 'undefined' || !onWidthChange) return;

        const handleResizeWindow = () => {
            if (width > window.innerWidth) {
                onWidthChange(window.innerWidth);
            }
        };

        window.addEventListener('resize', handleResizeWindow);
        return () => window.removeEventListener('resize', handleResizeWindow);
    }, [width, onWidthChange]);

    // Track whether user is scrolled to bottom
    const handleScroll = useCallback(() => {
        const el = messagesContainerRef.current;
        if (!el) return;
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        setIsAtBottom(atBottom);
    }, []);

    // Auto-scroll only if user is at bottom, and only when something new
    // arrives at the end: the list is rebuilt often (in a call on every
    // participant update), which must not pull a jump back down.
    // Reacting to isAtBottom itself would undo a jump: its first scroll step
    // is still "at the bottom" and would pull the view straight back.
    const jumping = useRef(false);
    const atBottomRef = useRef(isAtBottom);
    atBottomRef.current = isAtBottom;
    const lastKey = `${messages.length}:${messages[messages.length - 1]?.id ?? ''}:${typingUsers.length}`;
    // Something just sent here always comes into view, wherever the chat was.
    const lastOwn = messages[messages.length - 1]?.userId === currentUserId;
    // The new message may still grow while the scroll runs (a card renders,
    // its responses load): follow the end for a moment, until the user scrolls.
    // Opening with unread messages: start at "New messages", not at the end.
    const unreadShown = useRef<string | null>(null);
    const unreadFirst = !!unreadFrom && unreadShown.current !== unreadFrom;
    useEffect(() => {
        const el = messagesContainerRef.current;
        if (!el || !isOpen || jumping.current || unreadPending || unreadFirst) return;
        if (!atBottomRef.current && !lastOwn) return;
        let target = -1;
        let raf = 0;
        const until = performance.now() + 2000;
        const stop = () => cancelAnimationFrame(raf);
        const follow = () => {
            const end = el.scrollHeight - el.clientHeight;
            if (end !== target) {
                target = end;
                el.scrollTo({ top: end, behavior: 'smooth' });
            }
            if (performance.now() < until) raf = requestAnimationFrame(follow);
        };
        follow();
        el.addEventListener('wheel', stop, { passive: true });
        el.addEventListener('touchstart', stop, { passive: true });
        return () => {
            stop();
            el.removeEventListener('wheel', stop);
            el.removeEventListener('touchstart', stop);
        };
    }, [lastKey, isOpen, unreadPending]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!isOpen) {
            unreadShown.current = null;
            return;
        }
        if (!unreadFrom || unreadShown.current === unreadFrom) return;
        unreadShown.current = unreadFrom;
        jumping.current = true;
        let raf = requestAnimationFrame(() => {
            raf = requestAnimationFrame(() => {
                const el = messagesContainerRef.current;
                const line = document.getElementById('chat-unread-line');
                if (el && line) {
                    el.scrollTo({ top: Math.max(0, line.offsetTop - 8), behavior: 'instant' });
                    setIsAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
                }
                jumping.current = false;
            });
        });
        return () => {
            cancelAnimationFrame(raf);
            jumping.current = false;
        };
    }, [unreadFrom, isOpen]);

    // Wheel and touch stay in the panel: the page behind (the dashboard)
    // must not scroll when the chat is too short to scroll or at its end.
    useEffect(() => {
        const panel = panelRef.current;
        if (!panel || !isOpen) return;
        const onWheel = (e: WheelEvent) => {
            let node = e.target as HTMLElement | null;
            while (node && node !== panel) {
                const { overflowY } = getComputedStyle(node);
                if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
                    const up = e.deltaY < 0;
                    const canScroll = up ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight - 1;
                    if (canScroll) return; // this element scrolls: fine
                }
                node = node.parentElement;
            }
            e.preventDefault();
        };
        panel.addEventListener('wheel', onWheel, { passive: false });
        return () => panel.removeEventListener('wheel', onWheel);
    }, [isOpen, mounted]);

    // Mark as read when panel opens
    useEffect(() => {
        if (isOpen && unreadCount > 0) onRead();
    }, [isOpen, onRead, unreadCount]);

    // Merge text messages with file transfer messages for display
    const mergedMessages = React.useMemo(() => {
        if (!fileTransfers || fileTransfers.size === 0) return messages;

        // Convert file transfers into ChatMessage-like objects
        const fileMessages: ChatMessage[] = [];
        fileTransfers.forEach((transfer) => {
            fileMessages.push({
                id: `file-${transfer.transferId}`,
                userId: transfer.senderId,
                name: transfer.senderName,
                text: '',
                timestamp: transfer.timestamp,
                fileTransfer: {
                    transferId: transfer.transferId,
                    fileName: transfer.fileName,
                    fileSize: transfer.fileSize,
                    blobUrl: transfer.blobUrl,
                    progress: transfer.progress,
                    status: transfer.status,
                    error: transfer.error,
                },
            });
        });

        // Merge and sort by timestamp
        return [...messages, ...fileMessages].sort(
            (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
        );
    }, [messages, fileTransfers]);

    // Keep the view in place when older messages are put on top.
    const anchorRef = useRef<number | null>(null);
    const loadOlder = () => {
        const el = messagesContainerRef.current;
        if (el) anchorRef.current = el.scrollHeight - el.scrollTop;
        onLoadOlder?.();
    };
    useLayoutEffect(() => {
        const el = messagesContainerRef.current;
        if (el && anchorRef.current !== null) {
            el.scrollTop = el.scrollHeight - anchorRef.current;
            anchorRef.current = null;
        }
    }, [mergedMessages]);

    // Replying to or editing a message (shown above the input).
    const [compose, setCompose] = useState<Compose | null>(null);
    const byId = React.useMemo(() => new Map(messages.map(m => [m.id, m])), [messages]);
    // The message went away meanwhile (deleted): nothing to reply to or edit.
    const composeTarget = compose ? byId.get(compose.msg.id) : undefined;
    useEffect(() => {
        if (compose && (!composeTarget || composeTarget.deleted)) setCompose(null);
    }, [compose, composeTarget]);

    /** false: not sent, the text goes back into the box. */
    const submit = useCallback(async (text: string): Promise<boolean> => {
        if (compose?.mode === 'edit') {
            if (text !== compose.msg.text) editMessage?.(compose.msg.id, text);
            setCompose(null);
            return true;
        }
        const reply: ChatReply | undefined = compose?.mode === 'reply'
            ? { id: compose.msg.id, senderId: compose.msg.userId, name: compose.msg.name, text: previewText(compose.msg).slice(0, REPLY_EXCERPT) }
            : undefined;
        const mentions = findMentions(text, mentionables, currentUserId);
        setCompose(null);
        const sent = await sendMessage(text, reply || mentions.length ? { ...(reply ? { reply } : {}), ...(mentions.length ? { mentions } : {}) } : undefined) !== false;
        if (!sent && reply) setCompose(c => c ?? compose);
        return sent;
    }, [compose, editMessage, sendMessage, mentionables, currentUserId]);

    // Creating a poll or card (from the + menu or a /command); null: closed.
    const [pollDraft, setPollDraft] = useState<string | undefined>(undefined);
    const [cardDraft, setCardDraft] = useState<CardDraft | null>(null);
    const replyTo = useCallback((): ChatReply | undefined => (compose?.mode === 'reply'
        ? { id: compose.msg.id, senderId: compose.msg.userId, name: compose.msg.name, text: previewText(compose.msg).slice(0, REPLY_EXCERPT) }
        : undefined), [compose]);
    const sendPoll = useCallback((question: string, options: string[], multi: boolean) => {
        sendMessage(question, { reply: replyTo(), poll: newPoll(options, multi) });
        setCompose(null);
    }, [replyTo, sendMessage]);
    const sendCard = useCallback((title: string, card: ChatCard) => {
        sendMessage(title, { reply: replyTo(), card });
        setCompose(null);
    }, [replyTo, sendMessage]);
    const closeCard = useCallback(() => setCardDraft(null), []);
    const closePoll = useCallback(() => setPollDraft(undefined), []);
    const createCard = useCallback((kind: 'poll' | CardKind, opts: { title?: string; mode?: CardDraft['mode'] } = {}) => {
        if (kind === 'poll') setPollDraft(opts.title ?? '');
        else setCardDraft({ kind, ...opts });
    }, []);
    const vote = useCallback((id: string, options: string[]) => respond?.(id, options.length ? { options } : null), [respond]);
    const createEvent = useCallback(async (title: string, at: number, place?: string, going?: string[]) =>
        (await sendMessage(title, { card: { kind: 'event', at, ...(place ? { place } : {}), ...(going?.length ? { going } : {}) } })) === true, [sendMessage]);
    const cardActions = React.useMemo<CardActions>(() => ({
        myId: currentUserId,
        nameOf: nameOf ?? (() => 'Someone'),
        respond: connected ? respond : undefined,
        remind: connected ? remind : undefined,
        reminders,
        createEvent: connected && persistent ? createEvent : undefined,
        onJoinRoom,
    }), [currentUserId, nameOf, connected, respond, remind, reminders, persistent, createEvent, onJoinRoom]);

    // Jump to a quoted message and mark it for a moment.
    const [highlightId, setHighlightId] = useState<string | null>(null);
    useEffect(() => {
        if (!highlightId) return;
        const t = setTimeout(() => setHighlightId(null), 2000);
        return () => clearTimeout(t);
    }, [highlightId]);
    const jumpTo = useCallback(async (id: string) => {
        // No auto-scroll to the bottom while jumping (older pages may load).
        jumping.current = true;
        setIsAtBottom(false);
        try {
            if (!document.getElementById(`chat-msg-${id}`) && !(await ensureLoaded?.(id))) {
                toast.error('This message is no longer in the chat', { id: 'chat-jump' });
                return;
            }
            // After loading older pages, wait for them to be drawn.
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            document.getElementById(`chat-msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            setHighlightId(id);
        } finally {
            jumping.current = false;
        }
    }, [ensureLoaded]);

    // ── Search (in the decrypted messages; older pages load on demand) ──────
    const [searchOpen, setSearchOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [hitId, setHitId] = useState<string | null>(null);
    const [searchStatus, setSearchStatus] = useState<'idle' | 'searching' | 'none-older'>('idle');
    const needle = searchOpen ? query.trim().toLowerCase() : '';
    const hitsOf = useCallback((list: ChatMessage[]) => needle.length < 2
        ? []
        : list.filter(m => searchableText(m).toLowerCase().includes(needle)).map(m => m.id).reverse(), [needle]);
    const hits = React.useMemo(() => hitsOf(mergedMessages), [hitsOf, mergedMessages]);
    const hitIndex = hitId ? hits.indexOf(hitId) : -1;
    const listRef = useRef(mergedMessages);
    listRef.current = mergedMessages;
    // A new term: show the newest hit (after a short pause in typing).
    useEffect(() => {
        setSearchStatus('idle');
        setHitId(null);
        if (needle.length < 2) return;
        const t = setTimeout(() => {
            const first = hitsOf(listRef.current)[0];
            if (first) {
                setHitId(first);
                void jumpTo(first);
            }
        }, 250);
        return () => clearTimeout(t);
    }, [needle]); // eslint-disable-line react-hooks/exhaustive-deps
    const showHit = useCallback((id: string) => {
        setHitId(id);
        void jumpTo(id);
    }, [jumpTo]);
    const olderHit = useCallback(async () => {
        if (needle.length < 2 || searchStatus === 'searching') return;
        if (hitIndex + 1 < hits.length) {
            showHit(hits[hitIndex + 1]);
            return;
        }
        if (!loadOlderPage || !hasOlder) {
            setSearchStatus('none-older');
            return;
        }
        // Load older pages until another hit turns up (or the history ends).
        setSearchStatus('searching');
        const known = hits.length;
        try {
            for (let i = 0; i < 20; i++) {
                const more = await loadOlderPage();
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                const now = hitsOf(listRef.current);
                if (now.length > known) {
                    setSearchStatus('idle');
                    showHit(now[known]);
                    return;
                }
                if (!more) break;
            }
            setSearchStatus('none-older');
        } catch {
            setSearchStatus('idle');
            toast.error('Older messages could not be loaded', { id: 'chat-search' });
        }
    }, [needle, searchStatus, hitIndex, hits, loadOlderPage, hasOlder, hitsOf, showHit]);
    const newerHit = useCallback(() => {
        if (hitIndex > 0) {
            setSearchStatus('idle');
            showHit(hits[hitIndex - 1]);
        }
    }, [hitIndex, hits, showHit]);
    const closeSearch = useCallback(() => {
        setSearchOpen(false);
        setQuery('');
    }, []);

    // Pins: the bar shows one at a time; a click jumps there and moves on to the next.
    const pinnedIds = React.useMemo(() => new Set(pinned.map(p => p.id)), [pinned]);
    const [pinIndex, setPinIndex] = useState(0);
    const shownPin = pinned.length ? pinned[pinIndex % pinned.length] : undefined;
    const shownPinMsg = shownPin ? (byId.get(shownPin.id) ?? shownPin) : undefined;

    // The actions menu of one message (long press, right click).
    const panelRef = useRef<HTMLDivElement>(null);
    /** Below the header: what menus over the messages are placed in. */
    const bodyRef = useRef<HTMLDivElement>(null);
    const [menu, setMenu] = useState<{ msg: ChatMessage; rect: DOMRect; source: HTMLElement } | null>(null);
    const closeMenu = useCallback(() => setMenu(null), []);
    const openMenu = useCallback((msg: ChatMessage, bubble: HTMLElement) => {
        // Nothing to do with a deleted message, or with someone else's unreadable one.
        if (msg.deleted || (msg.undecryptable && msg.userId !== currentUserId)) return;
        setMenu({ msg, rect: bubble.getBoundingClientRect(), source: bubble });
    }, [currentUserId]);
    // The emoji picker of one message (the smile next to it).
    const [picker, setPicker] = useState<{ id: string; bubble: HTMLElement } | null>(null);
    const closePicker = useCallback(() => setPicker(null), []);
    const openPicker = useCallback((msg: ChatMessage, bubble: HTMLElement) => setPicker({ id: msg.id, bubble }), []);
    const canReact = (m: ChatMessage) => connected && !!react && !m.deleted && !m.undecryptable && !m.imported;
    // Gone meanwhile (e.g. the list changed): close.
    useEffect(() => {
        if (menu && !byId.has(menu.msg.id)) setMenu(null);
        if (picker && !byId.has(picker.id)) setPicker(null);
    }, [menu, picker, byId]);

    const menuMsg = menu ? (byId.get(menu.msg.id) ?? menu.msg) : null;
    const menuOwn = !!menuMsg && menuMsg.userId === currentUserId;
    const menuUsable = !!menuMsg && !menuMsg.deleted && !menuMsg.undecryptable;

    const scrollToBottom = () => {
        bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    };

    return (
        <>
            {/* ── Toggle button (top bar) ──────────────────────────────────── */}
            {showToggle && <button
                onClick={onToggle}
                aria-label={isOpen ? 'Close chat' : 'Open chat'}
                title={isOpen ? 'Close chat' : 'Open chat'}
                className="relative flex items-center bg-glass hover:bg-surface border border-glass-line hover:border-primary/40 text-text-main hover:text-primary rounded-2xl px-3 py-2.5 sm:px-4 sm:py-2.5 text-sm font-medium transition-all duration-150 backdrop-blur-md shadow-sm"
            >
                <MessageSquare className="w-4 h-4" />
                <span className={`topbar-btn-inner ${forceCompact ? 'topbar-btn-inner--compact' : ''}`}>Chat</span>
                {/* Unread badge */}
                {unreadCount > 0 && !isOpen && (
                    <span className="absolute -top-1.5 -right-1.5 min-w-[18px] min-h-[18px] bg-primary text-white text-xs font-bold rounded-full flex items-center justify-center px-1 shadow-sm animate-pulse-soft z-50">
                        {badgeCount(unreadCount)}
                    </span>
                )}
            </button>}

            {/* ── Sidebar panel ─────────────────────────────────────────────── */}
            {mounted && typeof document !== 'undefined' ? createPortal(
                <CardActionsProvider value={cardActions}>
                    <div
                        ref={panelRef}
                        className={`
                            fixed top-(--header-height) right-0 bottom-0 z-(--z-panel)
                            flex flex-col overscroll-contain
                            bg-background ${fill ? '' : 'border-l border-line-subtle'}
                            ${isOpen ? 'flex' : 'hidden'}
                        `}
                        style={fill ? { left: listWidth } : { width: panel.full ? '100%' : `${panel.width}px` }}
                    >
                        {/* Drag Handle (at full width it sits on the left edge, so the chat can be dragged narrower again) */}
                        {!fill && <div
                            className={`hidden sm:block absolute top-0 left-0 bottom-0 w-1.5 cursor-col-resize hover:bg-primary/30 active:bg-primary/50 z-10 transition-colors ${panel.full ? '' : '-ml-1.5'}`}
                            onMouseDown={(e) => {
                                e.preventDefault();
                                setIsResizing(true);
                            }}
                        />}
                        {/* Header */}
                        <div className={`px-4 border-b shrink-0 border-line-subtle bg-surface ${heading ? 'py-2' : 'py-3'}`}>
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                                {heading ?? <>
                                    <MessageSquare className="w-4 h-4 shrink-0 text-primary" />
                                    <span className="font-semibold text-sm text-text-main truncate">{title}</span>
                                </>}
                                {/* Connection indicator; in a call it opens the encryption details. A 1:1 chat only warns. */}
                                {heading && !encryptionWarning ? null : onShowEncryption ? (
                                    <button
                                        onClick={onShowEncryption}
                                        title={encryptionWarning ? 'A safety number changed – check it' : connected ? 'End-to-end encrypted – show safety numbers' : 'Encryption starting – show details'}
                                        aria-label={encryptionWarning ? 'Encryption details: a safety number changed' : 'Encryption details'}
                                        className={`p-1 -m-1 rounded-lg flex items-center justify-center transition-colors hover:bg-tint ${encryptionWarning ? 'text-warning' : connected ? 'text-success' : 'text-danger'}`}
                                    >
                                        {encryptionWarning || !connected ? <ShieldAlert className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
                                    </button>
                                ) : connected ? (
                                    <span title={persistent ? `End-to-end encrypted. ${storageNote}` : 'e2e encryption active'} className="flex items-center justify-center">
                                        <ShieldCheck className="w-4 h-4 text-success hover:opacity-80 transition-colors" />
                                    </span>
                                ) : (
                                    <span title="Chat encryption starting or failed" className="flex items-center justify-center">
                                        <ShieldAlert className="w-4 h-4 text-danger hover:text-danger transition-colors" />
                                    </span>
                                )}
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                            {!narrow && headerActions}
                            {connected && (
                                <button
                                    onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
                                    aria-label="Search in chat"
                                    aria-pressed={searchOpen}
                                    title="Search in chat"
                                    className={`${headerButton} ${searchOpen ? 'text-primary' : 'text-text-muted hover:text-text-main'}`}
                                >
                                    <Search className="w-4 h-4" />
                                </button>
                            )}
                            <button
                                onClick={onToggle}
                                aria-label="Close chat"
                                title="Close chat"
                                className={`${headerButton} text-text-muted hover:text-text-main`}
                            >
                                {fill ? <X className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                            </button>
                            </div>
                        </div>
                        {narrow && headerActions && <div className="flex items-center justify-end gap-1 pt-1 -mb-1">{headerActions}</div>}
                        </div>

                        <div ref={bodyRef} className="relative flex-1 min-h-0 flex flex-col">
                        {connected && searchOpen && (
                            <ChatSearchBar
                                query={query}
                                onQuery={setQuery}
                                position={hitIndex + 1}
                                count={hits.length}
                                more={persistent && hasOlder && !!loadOlderPage}
                                status={searchStatus}
                                onOlder={() => void olderHit()}
                                onNewer={newerHit}
                                onClose={closeSearch}
                            />
                        )}

                        {banner}

                        {/* Pinned messages */}
                        {connected && shownPin && shownPinMsg && (
                            <button
                                type="button"
                                onClick={() => {
                                    void jumpTo(shownPin.id);
                                    setPinIndex(i => (i + 1) % pinned.length);
                                }}
                                title={pinned.length > 1 ? 'Show this message – the next click shows the next pin' : 'Show this message'}
                                className="shrink-0 flex items-center gap-3 px-4 py-2 border-b border-line-subtle bg-surface hover:bg-tint transition-colors text-left"
                            >
                                {/* One mark per pin, the shown one filled */}
                                {pinned.length > 1 && (
                                    <span className="flex flex-col gap-0.5 self-stretch py-0.5" aria-hidden>
                                        {pinned.map((p, i) => (
                                            <span key={p.id} className={`w-0.5 flex-1 rounded-full ${i === pinIndex % pinned.length ? 'bg-primary' : 'bg-line'}`} />
                                        ))}
                                    </span>
                                )}
                                <Pin className="w-4 h-4 text-primary shrink-0" />
                                <span className="min-w-0 flex-1">
                                    <span className="block text-xs font-semibold text-primary">
                                        {pinned.length > 1 ? `Pinned message ${(pinIndex % pinned.length) + 1} of ${pinned.length}` : 'Pinned message'}
                                    </span>
                                    <span className="block text-xs text-text-muted truncate">
                                        <span className="font-medium text-text-main">{shownPinMsg.userId === currentUserId ? 'You' : shownPinMsg.name}:</span>{' '}
                                        {shownPinMsg.undecryptable ? 'This message could not be decrypted.' : previewText(shownPinMsg)}
                                    </span>
                                </span>
                            </button>
                        )}

                        {/* Messages */}
                        <div
                            ref={messagesContainerRef}
                            onScroll={handleScroll}
                            data-chat-scroll
                            className={`flex-1 overflow-y-auto overscroll-contain ${column} py-4 space-y-3 scroll-smooth relative`}
                            style={clearance}
                        >
                            {!connected && unavailableText ? (
                                <div className="h-full flex flex-col items-center justify-center text-center text-text-muted px-4">
                                    <ShieldAlert className="w-8 h-8 text-danger mb-3" />
                                    <p className="text-sm font-medium">Chat unavailable</p>
                                    <p className="text-xs opacity-80 mt-1">{unavailableText}</p>
                                </div>
                            ) : !connected ? (
                                <div className="h-full flex flex-col items-center justify-center text-center text-text-muted">
                                    <div className="h-40 flex items-center justify-center">
                                        <Mascot
                                            state="locking"
                                            trigger="always"
                                            message="Connecting to secure chat..."
                                            className="scale-[0.5]"
                                        />
                                    </div>
                                    <p className="text-sm font-medium">Connecting...</p>
                                    <p className="text-xs opacity-60">Establishing a secure connection.</p>
                                </div>
                            ) : mergedMessages.length === 0 ? (
                                <div className="h-full flex flex-col items-center justify-center text-center text-text-muted">
                                    <div className="h-40 flex items-center justify-center">
                                        <Mascot
                                            state="typing"
                                            trigger="always"
                                            message="No messages yet. Why not say hello?"
                                            className="scale-[0.5]"
                                        />
                                    </div>
                                    <p className="text-sm font-medium">No messages yet</p>
                                    <p className="text-xs opacity-60">Be the first to say something!</p>
                                    {persistent && (
                                        <p className="text-xs opacity-60 mt-3 max-w-[16rem]">
                                            {storageNote}
                                        </p>
                                    )}
                                </div>
                            ) : (
                                <>
                                {persistent && (hasOlder ? (
                                    <div className="flex justify-center">
                                        <button
                                            onClick={loadOlder}
                                            disabled={loadingOlder}
                                            className="text-xs font-medium px-3 py-1.5 rounded-full border border-line-subtle bg-surface text-text-muted hover:text-primary hover:border-primary/40 transition-colors disabled:opacity-60"
                                        >
                                            {loadingOlder ? 'Loading…' : 'Load earlier messages'}
                                        </button>
                                    </div>
                                ) : (
                                    <p className="text-center text-xs text-text-muted opacity-70 px-4">
                                        Start of the history you can read. {storageNote}
                                    </p>
                                ))}
                                {mergedMessages.map(msg => (
                                    <React.Fragment key={msg.id}>
                                    {msg.id === unreadFrom && (
                                        <div id="chat-unread-line" role="separator" aria-label="New messages" className="flex items-center gap-3 px-1 py-1">
                                            <span className="flex-1 h-px bg-primary/40" />
                                            <span className="text-[11px] font-semibold uppercase tracking-wide text-primary">New messages</span>
                                            <span className="flex-1 h-px bg-primary/40" />
                                        </div>
                                    )}
                                    {msg.notice ? (
                                        <p id={`chat-msg-${msg.id}`} role="note" className="flex justify-center px-4 py-1">
                                            <span className="inline-flex items-center gap-2 rounded-2xl bg-tint px-3 py-1.5 text-xs text-text-muted text-center">
                                                <NoticeIcon notice={msg.notice} />
                                                <span>
                                                    {msg.userId === currentUserId ? 'You' : msg.name} {noticeText(msg.notice)} · {noticeTime(new Date(msg.timestamp))}
                                                </span>
                                            </span>
                                        </p>
                                    ) : msg.fileTransfer ? (
                                        <FileBubble
                                            key={msg.id}
                                            transfer={{
                                                transferId: msg.fileTransfer.transferId as string,
                                                fileName: msg.fileTransfer.fileName as string,
                                                fileSize: msg.fileTransfer.fileSize as number,
                                                blobUrl: msg.fileTransfer.blobUrl as string | undefined,
                                                progress: msg.fileTransfer.progress as number,
                                                status: msg.fileTransfer.status as FileTransferInfo['status'],
                                                error: msg.fileTransfer.error as string | undefined,
                                                senderId: msg.userId,
                                                senderName: msg.name,
                                                timestamp: msg.timestamp,
                                            }}
                                            isOwn={msg.userId === currentUserId}
                                            isDark={isDark}
                                        />
                                    ) : (
                                        <MessageBubble
                                            key={msg.id}
                                            query={needle.length >= 2 ? needle : undefined}
                                            msg={msg}
                                            isOwn={msg.userId === currentUserId}
                                            currentUserId={currentUserId}
                                            quoted={msg.reply ? byId.get(msg.reply.id) : undefined}
                                            pinned={pinnedIds.has(msg.id)}
                                            onOpenMenu={connected && !msg.deleted && !(msg.undecryptable && msg.userId !== currentUserId) ? openMenu : undefined}
                                            onOpenReactions={canReact(msg) ? openPicker : undefined}
                                            onReact={canReact(msg) ? react : undefined}
                                            menuOpen={menu?.msg.id === msg.id}
                                            onJumpTo={jumpTo}
                                            onVote={connected && respond && !msg.imported ? vote : undefined}
                                            highlighted={highlightId === msg.id}
                                        />
                                    )}
                                    </React.Fragment>
                                ))}
                                </>
                            )}

                            {/* Typing Indicator */}
                            <TypingIndicatorBubble typingUsers={typingUsers} />

                            <div ref={bottomRef} />

                            {/* Scroll to bottom button */}
                            {!isAtBottom && messages.length > 0 && (
                                <button
                                    onClick={scrollToBottom}
                                    aria-label="Scroll to latest messages"
                                    className="sticky bottom-2 left-1/2 -translate-x-1/2 w-8 h-8 rounded-full bg-primary text-white shadow-lg flex items-center justify-center hover:bg-primary-hover transition-colors z-10"
                                >
                                    <ChevronDown className="w-4 h-4" />
                                </button>
                            )}
                        </div>

                        {picker && react && bodyRef.current && (
                            <ReactionPicker
                                anchor={picker.bubble}
                                container={bodyRef.current}
                                mine={byId.get(picker.id)?.reactions?.find(r => r.mine)?.emoji}
                                onPick={emoji => react(picker.id, emoji)}
                                onClose={closePicker}
                            />
                        )}
                        {menu && menuMsg && bodyRef.current && (
                            <MessageMenu
                                msg={menuMsg}
                                isOwn={menuOwn}
                                currentUserId={currentUserId}
                                quoted={menuMsg.reply ? byId.get(menuMsg.reply.id) : undefined}
                                pinned={pinnedIds.has(menuMsg.id)}
                                anchor={menu.rect}
                                source={menu.source}
                                container={bodyRef.current}
                                onClose={closeMenu}
                                onReply={menuUsable ? () => setCompose({ mode: 'reply', msg: menuMsg }) : undefined}
                                onCopy={menuUsable ? () => {
                                    const c = menuMsg.card?.card;
                                    const text = menuMsg.poll
                                        ? [menuMsg.text, ...menuMsg.poll.options.map(o => `• ${o.text}`)].join('\n')
                                        : c?.kind === 'checklist'
                                            ? [menuMsg.text, ...c.items.map(i => `• ${i.text}`)].join('\n')
                                            : c?.kind === 'when'
                                            ? [menuMsg.text, ...c.options.map(o => `• ${formatWhen(o.at)}`)].join('\n')
                                            : c ? previewText(menuMsg) : menuMsg.text;
                                    navigator.clipboard.writeText(text).then(
                                        () => toast.success('Copied', { id: 'chat-copy' }),
                                        () => toast.error('Could not copy', { id: 'chat-copy' }),
                                    );
                                } : undefined}
                                onEdit={menuOwn && menuUsable && !menuMsg.imported && !menuMsg.poll && !menuMsg.card && editMessage && Date.now() - new Date(menuMsg.timestamp).getTime() < CHAT_EDIT_WINDOW_MS
                                    ? () => setCompose({ mode: 'edit', msg: menuMsg })
                                    : undefined}
                                onPin={menuUsable && !menuMsg.imported && pinMessage ? () => pinMessage(menuMsg.id, !pinnedIds.has(menuMsg.id)) : undefined}
                                onReact={canReact(menuMsg) && react ? emoji => react(menuMsg.id, emoji) : undefined}
                                onDelete={menuOwn && !menuMsg.deleted && !menuMsg.imported && deleteMessage ? () => deleteMessage(menuMsg.id) : undefined}
                            />
                        )}

                        {pollDraft !== undefined && (
                            <PollComposer initialQuestion={pollDraft} onSend={sendPoll} onClose={closePoll} />
                        )}
                        {cardDraft && (
                            <CardComposer draft={cardDraft} memberNames={memberNames} onSend={sendCard} onClose={closeCard} />
                        )}

                        {/* Input area — extracted component */}
                        <ChatInput
                            className={column}
                            connected={connected}
                            isDark={isDark}
                            sendMessage={submit}
                            sendTyping={sendTyping}
                            compose={compose}
                            onCreateCard={createCard}
                            cardKinds={cardKinds}
                            fileUnavailable={fileUnavailable}
                            mentionables={mentionables}
                            onCancelCompose={() => setCompose(null)}
                            currentUserId={currentUserId}
                            onSendFile={onSendFile}
                            maxFileSize={maxFileSize}
                        />
                        {sidePanel}
                        </div>
                    </div>
                </CardActionsProvider>,
                document.body
            ) : null}
        </>
    );
}
