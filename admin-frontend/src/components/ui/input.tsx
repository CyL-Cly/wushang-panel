import { cn } from "@/lib/utils"
import { InputHTMLAttributes, forwardRef } from "react"

export type InputProps = InputHTMLAttributes<HTMLInputElement>

// 外观来自 panel.css 的 input 规则；这里只透传类名。
const Input = forwardRef<HTMLInputElement, InputProps>(({ className, type, ...props }, ref) => {
    return <input type={type} className={cn(className)} ref={ref} {...props} />
})
Input.displayName = "Input"

export { Input }
