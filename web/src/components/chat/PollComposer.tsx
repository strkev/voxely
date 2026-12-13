import React, { useEffect, useRef, useState } from 'react';
import { ChartColumn, X } from '@/lib/icons';
import { POLL_MAX_OPTIONS, POLL_MIN_OPTIONS, POLL_OPTION_MAX, POLL_QUESTION_MAX } from '@/lib/chat-message';

interface PollComposerProps {
    /** From "/poll Where do we play?". */
    initialQuestion?: string;
    onSend: (question: string, options: string[], multi: boolean) => void;
    onClose: () => void;
}

/**
 * Creating a poll, over the blurred chat: a question, 2–12 options (a new
 * empty field appears once the last one is filled), and whether several
 * answers are allowed.
 */
export function PollComposer({ initialQuestion = '', onSend, onClose }: PollComposerProps) {
    const [question, setQuestion] = useState(initialQuestion.slice(0, POLL_QUESTION_MAX));
    const [options, setOptions] = useState<string[]>(['', '']);
    const [multi, setMulti] = useState(false);
    const [shown, setShown] = useState(false);
    const optionRefs = useRef<(HTMLInputElement | null)[]>([]);
    const questionRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        // Take the focus from the chat box (autoFocus is not reliable here).
        questionRef.current?.focus();
        const raf = requestAnimationFrame(() => setShown(true));
        // Capture: Escape closes only this, not the chat panel behind it.
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            onClose();
        };
        window.addEventListener('keydown', onKey, true);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);

    const setOption = (i: number, value: string) => {
        setOptions(prev => {
            const next = [...prev];
            next[i] = value.slice(0, POLL_OPTION_MAX);
            // Always one empty field at the end, up to the limit …
            if (next[next.length - 1].trim() && next.length < POLL_MAX_OPTIONS) next.push('');
            // … and not more than one.
            while (next.length > POLL_MIN_OPTIONS && !next[next.length - 1].trim() && !next[next.length - 2].trim()) next.pop();
            return next;
        });
    };
    const removeOption = (i: number) => setOptions(prev => (prev.length > POLL_MIN_OPTIONS ? prev.filter((_, j) => j !== i) : prev));

    const filled = options.map(o => o.trim()).filter(Boolean);
    const duplicates = new Set(filled.map(o => o.toLowerCase())).size !== filled.length;
    const valid = question.trim().length > 0 && filled.length >= POLL_MIN_OPTIONS && !duplicates;

    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!valid) return;
        onSend(question.trim(), filled, multi);
        onClose();
    };

    return (
        <div className="absolute inset-0 z-30 flex items-end sm:items-center justify-center p-3" role="dialog" aria-label="Create a poll">
            <div onClick={onClose} className={`absolute inset-0 bg-black/30 backdrop-blur-md transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`} />
            <form
                onSubmit={submit}
                className={`
                    relative w-full max-w-sm max-h-full flex flex-col rounded-3xl bg-surface border border-line-subtle shadow-2xl
                    transition-all duration-200 ${shown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-3'}
                `}
            >
                <div className="flex items-center gap-2 px-5 pt-4 pb-3">
                    <ChartColumn className="w-4 h-4 text-primary" />
                    <h2 className="flex-1 text-sm font-semibold text-text-main">New poll</h2>
                    <button type="button" onClick={onClose} aria-label="Close" className="w-7 h-7 -mr-1 flex items-center justify-center rounded-full text-text-muted hover:text-text-main hover:bg-tint">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="px-5 pb-4 overflow-y-auto space-y-4">
                    <label className="block">
                        <span className="block text-xs font-medium text-text-muted mb-1.5">Question</span>
                        <input
                            ref={questionRef}
                            value={question}
                            onChange={e => setQuestion(e.currentTarget.value.slice(0, POLL_QUESTION_MAX))}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    optionRefs.current[0]?.focus();
                                }
                            }}
                            placeholder="Ask something…"
                            className="w-full rounded-xl bg-background border border-line px-3 py-2 text-sm text-text-main outline-none focus:border-primary/50 placeholder:text-text-muted"
                        />
                    </label>

                    <div>
                        <span className="block text-xs font-medium text-text-muted mb-1.5">Options</span>
                        <div className="space-y-2">
                            {options.map((o, i) => (
                                <div key={i} className="flex items-center gap-2">
                                    <input
                                        ref={el => { optionRefs.current[i] = el; }}
                                        value={o}
                                        onChange={e => setOption(i, e.currentTarget.value)}
                                        onKeyDown={e => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                const next = optionRefs.current[i + 1];
                                                if (next) next.focus();
                                                else if (valid) submit(e);
                                            }
                                        }}
                                        placeholder={`Option ${i + 1}`}
                                        className="flex-1 min-w-0 rounded-xl bg-background border border-line px-3 py-2 text-sm text-text-main outline-none focus:border-primary/50 placeholder:text-text-muted"
                                    />
                                    {options.length > POLL_MIN_OPTIONS && o.trim() && (
                                        <button type="button" onClick={() => removeOption(i)} aria-label={`Remove option ${i + 1}`} className="w-7 h-7 shrink-0 flex items-center justify-center rounded-full text-text-muted hover:text-danger hover:bg-tint">
                                            <X className="w-3.5 h-3.5" />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>
                        {duplicates && <p className="text-xs text-danger mt-1.5">Each option can only appear once.</p>}
                    </div>

                    <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                        <span className="text-sm text-text-main">Allow multiple answers</span>
                        <span className="relative inline-flex">
                            <input type="checkbox" checked={multi} onChange={e => setMulti(e.currentTarget.checked)} className="peer sr-only" />
                            <span className="w-10 h-6 rounded-full bg-tint-strong peer-checked:bg-primary transition-colors" />
                            <span className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
                        </span>
                    </label>
                </div>

                <div className="flex gap-2 px-5 py-4 border-t border-line-subtle">
                    <button type="button" onClick={onClose} className="flex-1 rounded-xl px-4 py-2.5 text-sm font-medium text-text-main bg-tint hover:bg-tint-strong transition-colors">
                        Cancel
                    </button>
                    <button type="submit" disabled={!valid} className="flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold text-white bg-primary hover:brightness-95 disabled:opacity-40 disabled:cursor-not-allowed transition-all">
                        Send poll
                    </button>
                </div>
            </form>
        </div>
    );
}
