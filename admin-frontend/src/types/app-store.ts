export interface ModelAppStoreApp {
    id: number
    created_at?: string
    updated_at?: string
    slug: string
    name: string
    version: string
    category: string
    description: string
    homepage: string
    arch: string
    install_type: "script" | "command"
    install_command: string
    uninstall_command: string
    check_path: string
    service_name: string
    enabled: boolean
    sort_order: number
}

export interface ModelAppStoreAppForm {
    slug: string
    name: string
    version: string
    category?: string
    description?: string
    homepage?: string
    arch?: string
    install_type?: "script" | "command"
    install_command: string
    uninstall_command?: string
    check_path?: string
    service_name?: string
    enabled: boolean
    sort_order?: number
}
