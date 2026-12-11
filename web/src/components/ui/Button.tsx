import * as React from "react"
import { cn } from "@/lib/utils"

/**
 * The app's button. Pick a variant for the meaning and a size for the place:
 *
 *   variant  primary        main action (brand red)
 *            secondary      neutral action next to a primary one (Cancel, Back)
 *            outline        quiet bordered action on a page
 *            ghost          toolbar / inline action without a frame
 *            danger         destructive confirm (Delete, Leave)
 *            danger-outline destructive action that still asks first
 *
 *   size     md, compact    dialogs, settings, panels (rounded-xl corners)
 *            default, sm, lg, icon   pages and dashboard cards (pill shape)
 */
export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger" | "danger-outline";
export type ButtonSize = "default" | "sm" | "lg" | "icon" | "md" | "compact";

export interface ButtonProps
    extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    size?: ButtonSize;
}

const VARIANTS: Record<ButtonVariant, string> = {
    primary: "bg-primary text-white font-semibold hover:bg-primary-hover",
    secondary: "border border-line bg-surface text-text-main font-medium hover:bg-surface-2",
    outline: "border border-line bg-transparent text-text-main font-medium hover:bg-surface-2",
    ghost: "text-text-muted font-medium hover:bg-tint hover:text-text-main",
    danger: "bg-danger-strong text-white font-semibold hover:bg-danger-strong-hover",
    "danger-outline": "border border-danger-line bg-surface text-danger font-medium hover:border-danger",
};

const SIZES: Record<ButtonSize, string> = {
    md: "h-11 px-4 text-sm rounded-xl",
    compact: "h-9 px-3 text-xs rounded-xl",
    default: "h-12 px-8 text-sm rounded-full",
    sm: "h-10 px-4 text-xs rounded-full",
    lg: "h-14 px-10 text-base rounded-full",
    icon: "h-12 w-12 rounded-full",
};

/** Filled pill buttons on pages carry the soft brand glow. */
const GLOW = "shadow-active-speaker";

export function buttonClasses(variant: ButtonVariant = "primary", size: ButtonSize = "default", className?: string) {
    const pill = size === "default" || size === "lg";
    return cn(
        "inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50",
        VARIANTS[variant],
        SIZES[size],
        pill && (variant === "primary" || variant === "danger") && GLOW,
        className,
    );
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
    ({ className, variant = "primary", size = "default", type = "button", ...props }, ref) => {
        return (
            <button
                ref={ref}
                type={type}
                className={buttonClasses(variant, size, className as string | undefined)}
                {...props}
            />
        )
    }
)
Button.displayName = "Button"

export { Button }
