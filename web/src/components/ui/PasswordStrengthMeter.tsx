import React from 'react';
import { passwordStrength, type StrengthLevel } from '@/lib/password-strength';

const LABEL: Record<StrengthLevel, string> = { weak: 'Weak', medium: 'Medium', strong: 'Strong' };
const COLOR: Record<StrengthLevel, string> = { weak: 'bg-danger', medium: 'bg-amber-500', strong: 'bg-success' };
const TEXT: Record<StrengthLevel, string> = { weak: 'text-danger', medium: 'text-amber-600 dark:text-amber-400', strong: 'text-success' };

/**
 * Strength bar under a new-password field. Weak passwords are not accepted
 * (see isAcceptablePassword); the check runs only in the browser.
 */
export function PasswordStrengthMeter({ password, userInputs = [], id }: { password: string; userInputs?: string[]; id?: string }) {
    if (!password) return null;
    const s = passwordStrength(password, userInputs);
    const segments = s.level === 'strong' ? 3 : s.level === 'medium' ? 2 : 1;
    return (
        <div id={id} className="mt-2 px-1" aria-live="polite">
            <div className="flex gap-1" aria-hidden="true">
                {[0, 1, 2].map(i => (
                    <span key={i} className={`h-1.5 flex-1 rounded-full transition-colors ${i < segments ? COLOR[s.level] : 'bg-surface-3'}`} />
                ))}
            </div>
            <p className="mt-1.5 text-xs text-text-muted">
                <span className={`font-semibold ${TEXT[s.level]}`}>{LABEL[s.level]}</span>
                {s.hint && <> · {s.hint}</>}
            </p>
        </div>
    );
}
