import { ModelAppStoreApp, ModelAppStoreAppForm } from "@/types"

import { FetcherMethod, fetcher } from "./api"

export const listAppStoreApps = async (): Promise<ModelAppStoreApp[]> => {
    return fetcher<ModelAppStoreApp[]>(FetcherMethod.GET, "/api/v1/app-store", null)
}

export const createAppStoreApp = async (data: ModelAppStoreAppForm): Promise<number> => {
    return fetcher<number>(FetcherMethod.POST, "/api/v1/app-store", data)
}

export const updateAppStoreApp = async (
    id: number,
    data: ModelAppStoreAppForm,
): Promise<void> => {
    return fetcher<void>(FetcherMethod.PATCH, `/api/v1/app-store/${id}`, data)
}

export const deleteAppStoreApps = async (ids: number[]): Promise<void> => {
    return fetcher<void>(FetcherMethod.POST, "/api/v1/batch-delete/app-store", ids)
}
