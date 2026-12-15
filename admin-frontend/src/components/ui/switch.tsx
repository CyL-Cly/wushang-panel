import { cn } from "@/lib/utils"
import * as SwitchPrimitives from "@radix-ui/react-switch"
import { ComponentPropsWithoutRef, ComponentRef, forwardRef } from "react"

// 面板开关由 .switch 的 ::after 画滑块，不需要 Radix 的 Thumb。
const Switch = forwardRef<
    ComponentRef<typeof SwitchPrimitives.Root>,
    ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, ...props }, ref) => (
    <SwitchPrimitives.Root className={cn("switch", className)} {...props} ref={ref} />
))
Switch.displayName = SwitchPrimitives.Root.displayName

export { Switch }
