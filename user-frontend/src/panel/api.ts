import { getCsrfToken } from "@/lib/nezha-api";
export async function request<T>(
	path: string,
	method = "GET",
	body?: unknown,
): Promise<T> {
	const response = await fetch(`/api/${path}`, {
		method,
		headers: {
			"Content-Type": "application/json",
			"X-CSRF-Token": getCsrfToken(),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (response.status === 204) return undefined as T;
	const result = await response.json();
	if (!response.ok || result.success === false || result.error)
		throw new Error(result.error || "操作失败，请检查登录状态和权限");
	// The dashboard omits empty collections from successful responses.
	return result.data ?? (path === "v1/overview" ? {} : []);
}
