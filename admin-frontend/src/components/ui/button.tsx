import { cn } from "@/lib/utils"
import { Slot } from "@radix-ui/react-slot"
import { type VariantProps, cva } from "class-variance-authority"
import { ButtonHTMLAttributes, forwardRef } from "react"

// 外观由 src/panel/panel.css 与 skin.css 提供：基础按钮 = 面板按钮，
// default = 主按钮，destructive = 危险，ghost = 无边框，link = 文字链接。
const buttonVariants = cva("btn", {
    variants: {
        variant: {
            default: "primary",
            destructive: "danger",
            outline: "",
            secondary: "",
            ghost: "plain",
            link: "link",
        },
        size: {
            default: "",
            sm: "sm",
            lg: "lg",
            icon: "icon",
        },
    },
    defaultVariants: {
        variant: "default",
        size: "default",
    },
})

export interface ButtonProps
    extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
    asChild?: boolean
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
    ({ className, variant, size, asChild = false, ...props }, ref) => {
        const Comp = asChild ? Slot : "button"
        return (
            <Comp
                className={cn(buttonVariants({ variant, size }), className)}
                ref={ref}
                {...props}
            />
        )
    },
)
Button.displayName = "Button"

export { Button, buttonVariants }
