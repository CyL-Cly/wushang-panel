import { Toaster as Sonner } from "sonner"

type ToasterProps = React.ComponentProps<typeof Sonner>

// 外观由 skin.css 的 [data-sonner-toast] 规则提供（随 body.app 的深浅色变量）。
const Toaster = ({ ...props }: ToasterProps) => {
    return <Sonner className="toaster group" {...props} />
}

export { Toaster }
