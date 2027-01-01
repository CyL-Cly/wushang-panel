import { useEffect, useState } from "react"

export function useAccessFilters() {
    const [input, setInput] = useState("")
    const [filters, setFilters] = useState({ query: "", page: 1 })
    const query = input.trim()
    const pending = query !== filters.query

    // Commit the query and reset pagination together so typing on page N
    // never requests page 1 of the previous search.
    useEffect(() => {
        if (!pending) return
        const timer = window.setTimeout(() => setFilters({ query, page: 1 }), 300)
        return () => window.clearTimeout(timer)
    }, [pending, query])

    function applyQuery(value: string) {
        setInput(value)
        setFilters({ query: value.trim(), page: 1 })
    }

    return {
        input,
        setInput,
        pending,
        filters,
        applyQuery,
        setPage: (page: number) => setFilters((current) => ({ ...current, page })),
    }
}
