import * as React from "react"
import { cn } from "@/lib/utils"

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>

const Input = React.forwardRef<HTMLInputElement, InputProps>(
    ({ className, type, ...props }, ref) => {
        const attrs = {
            ...props,
            type,
            className: cn(
                "flex h-12 w-full rounded-card border border-gray-300 bg-surface px-4 py-2 text-sm text-text-main ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:border-transparent disabled:cursor-not-allowed disabled:opacity-50 transition-all",
                className as string | undefined
            ),
            ref,
        } as Record<string, unknown>
        return <input {...attrs} />
    }
)
Input.displayName = "Input"

export { Input }
