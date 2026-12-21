export function Logo({ size = 38 }: { size?: number }) {
    return (
        <img
            src="/dashboard/logo.svg"
            alt="Wushang"
            width={size}
            height={size}
            className="shrink-0"
        />
    )
}
