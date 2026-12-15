import { cn } from "@/lib/utils"
import * as LabelPrimitive from "@radix-ui/react-label"
import { ComponentPropsWithoutRef, ComponentRef, forwardRef } from "react"

const Label = forwardRef<
    ComponentRef<typeof LabelPrimitive.Root>,
    ComponentPropsWithoutRef<typeof LabelPrimitive.Root>
>(({ className, ...props }, ref) => (
    <LabelPrimitive.Root ref={ref} className={cn("label", className)} {...props} />
))
Label.displayName = LabelPrimitive.Root.displayName

export { Label }
