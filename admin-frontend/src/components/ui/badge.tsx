import { cn } from "@/lib/utils"
import { type VariantProps, cva } from "class-variance-authority"
import { HTMLAttributes } from "react"

const badgeVariants = cva("badge", {
    variants: {
        variant: {
            default: "",
            secondary: "secondary",
            destructive: "destructive",
            outline: "outline",
        },
    },
    defaultVariants: {
        variant: "default",
    },
})

export interface BadgeProps
    extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
    return <div className={cn(badgeVariants({ variant }), className)} {...props} />
}

export { Badge, badgeVariants }
