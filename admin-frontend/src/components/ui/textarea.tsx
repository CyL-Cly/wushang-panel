import { cn } from "@/lib/utils"
import { ComponentProps, forwardRef } from "react"

const Textarea = forwardRef<HTMLTextAreaElement, ComponentProps<"textarea">>(
    ({ className, ...props }, ref) => {
        return <textarea className={cn(className)} ref={ref} {...props} />
    },
)
Textarea.displayName = "Textarea"

export { Textarea }
