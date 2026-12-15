export function Logo({ size = 38 }: { size?: number }) {
    return (
        <svg width={size} height={size} viewBox="0 0 40 40" aria-label="Wushang">
            <defs>
                <linearGradient id="brand" x1="0" y1="0" x2=".8" y2="1">
                    <stop stopColor="#52b4ff" />
                    <stop offset="1" stopColor="#1455ef" />
                </linearGradient>
            </defs>
            <rect width="40" height="40" rx="12" fill="url(#brand)" />
            <path
                d="M7.4 13 13 27 20 13 26.8 27 32.6 13"
                fill="none"
                stroke="white"
                strokeWidth="4.1"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    )
}
