import { FetcherMethod, csrfHeaders } from "./api"

export async function v2<T>(
    path: string,
    body?: unknown,
    method = body === undefined ? FetcherMethod.GET : FetcherMethod.POST,
): Promise<T> {
    const url = "/api/v2/" + path
    const response = await fetch(url, {
        method,
        cache: "no-store",
        headers: { "Content-Type": "application/json", ...csrfHeaders(method, url) },
        body: JSON.stringify(body),
    })
    if (!response.ok)
        throw new Error(
            (
                {
                    401: "会话已失效，请重新登录",
                    403: "权限不足，请检查登录状态和 HTTPS",
                    409: "对象已变化或请求重复",
                    503: "设备离线",
                } as Record<number, string>
            )[response.status] ?? `请求失败 (${response.status})`,
        )
    return response.status === 204 ? (undefined as T) : response.json()
}
