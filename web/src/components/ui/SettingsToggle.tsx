import React from 'react';

interface SettingsToggleProps {
    label: string;
    description?: string;
    value: boolean;
    onChange: () => void;
    icon?: React.ElementType;
    disabled?: boolean;
    /** Long description: over the whole width, below label and switch. No hover effect. */
    stacked?: boolean;
}

export const SettingsToggle: React.FC<SettingsToggleProps> = ({
    label,
    description,
    value,
    onChange,
    icon: Icon,
    disabled = false,
    stacked = false,
}) => {
    return (
        <div className={`p-4 bg-surface-2 rounded-2xl border border-line-subtle ${stacked ? '' : 'transition-all hover:bg-surface-3/20'}`}>
        <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
                {Icon && (
                    <div className="w-10 h-10 shrink-0 rounded-2xl bg-surface flex items-center justify-center shadow-sm">
                        <Icon className="w-5 h-5 text-primary" />
                    </div>
                )}
                <div className="min-w-0">
                    <h4 className="text-sm font-bold text-text-main">{label}</h4>
                    {description && !stacked && <p className="text-xs text-text-muted">{description}</p>}
                </div>
            </div>
            <button
                type="button"
                role="switch"
                aria-checked={value}
                aria-label={label}
                disabled={disabled}
                onClick={onChange}
                className={`relative w-11 h-6 rounded-full transition-colors duration-200 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${value ? 'bg-primary' : 'bg-surface-4'}`}
            >
                <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform duration-200 ${value ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
        </div>
        {description && stacked && <p className="mt-3 text-xs leading-relaxed text-text-muted">{description}</p>}
        </div>
    );
};
