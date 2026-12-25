import type {
	LoginUserResponse,
	MetricPeriod,
	MetricType,
	MonitorResponse,
	ServerGroupResponse,
	ServerMetricSeriesResponse,
	ServerMetricsResponse,
	ServiceResponse,
	SettingResponse,
} from "@/types/nezha-api";

let lastestRefreshTokenAt = 0;
let sessionExpiresAt = 0;
let refreshFailures = 0;
let refreshInFlight = false;

// Renew ahead of the server-side expiry; a failed attempt only backs off
// exponentially instead of silencing renewal for a full hour.
const REFRESH_LEAD_MS = 10 * 60 * 1000;
const REFRESH_MIN_RETRY_MS = 60 * 1000;
const REFRESH_MAX_RETRY_MS = 15 * 60 * 1000;
const REFRESH_FALLBACK_INTERVAL_MS = 60 * 60 * 1000;

const noteSessionExpiry = (expire: unknown) => {
	if (typeof expire !== "string") {
		return;
	}
	const at = Date.parse(expire);
	if (!Number.isNaN(at)) {
		sessionExpiresAt = at;
	}
};

const shouldRefresh = (now: number): boolean => {
	if (refreshInFlight) {
		return false;
	}
	if (refreshFailures > 0) {
		const delay = Math.min(
			REFRESH_MIN_RETRY_MS * 2 ** (refreshFailures - 1),
			REFRESH_MAX_RETRY_MS,
		);
		if (now - lastestRefreshTokenAt < delay) {
			return false;
		}
	}
	if (sessionExpiresAt > 0) {
		return now >= sessionExpiresAt - REFRESH_LEAD_MS;
	}
	return now - lastestRefreshTokenAt >= REFRESH_FALLBACK_INTERVAL_MS;
};

const triggerAutoRefresh = () => {
	if (!document.cookie) {
		return;
	}
	const now = Date.now();
	if (!shouldRefresh(now)) {
		return;
	}

	refreshInFlight = true;
	lastestRefreshTokenAt = now;
	const csrfToken = getCsrfToken();
	void (async () => {
		try {
			const response = await fetch("/api/v1/refresh-token", {
				method: "POST",
				headers: {
					"X-CSRF-Token": csrfToken,
				},
			});
			if (!response.ok) {
				throw new Error(`refresh failed (${response.status})`);
			}
			const body = (await response.json().catch(() => null)) as
				| { success?: boolean; error?: string; data?: { expire?: string } }
				| null;
			if (body && body.success === false) {
				throw new Error(body.error || "refresh failed");
			}
			noteSessionExpiry(body?.data?.expire);
			refreshFailures = 0;
		} catch {
			refreshFailures += 1;
		} finally {
			refreshInFlight = false;
			lastestRefreshTokenAt = Date.now();
		}
	})();
};

const getCookieValue = (name: string): string | undefined => {
	const cookie = document.cookie
		.split("; ")
		.find((item) => item.startsWith(`${name}=`));

	if (!cookie) {
		return undefined;
	}

	return decodeURIComponent(cookie.split("=").slice(1).join("="));
};

export const getCsrfToken = (): string => {
	return getCookieValue("nz-csrf") || "";
};

export const fetchServerGroup = async (): Promise<ServerGroupResponse> => {
	const response = await fetch("/api/v1/server-group");
	const data = await response.json();
	if (data.error) {
		throw new Error(data.error);
	}
	return data;
};

export const fetchLoginUser = async (): Promise<LoginUserResponse> => {
	const response = await fetch("/api/v1/profile");
	const data = await response.json();
	if (data.error) {
		throw new Error(data.error);
	}

	// auto refresh token
	triggerAutoRefresh();

	return data;
};

export type MonitorPeriod = "1d" | "7d" | "30d";

export const fetchMonitor = async (
	server_id: number,
	period?: MonitorPeriod,
): Promise<MonitorResponse> => {
	const query = period ? `?period=${period}` : "";
	const response = await fetch(`/api/v1/server/${server_id}/service${query}`);
	const data = await response.json();
	if (data.error) {
		throw new Error(data.error);
	}
	return data;
};

export const fetchService = async (): Promise<ServiceResponse> => {
	const response = await fetch("/api/v1/service");
	const data = await response.json();
	if (data.error) {
		throw new Error(data.error);
	}
	return data;
};

export const fetchSetting = async (): Promise<SettingResponse> => {
	const response = await fetch("/api/v1/setting");
	const data = await response.json();
	if (data.error) {
		throw new Error(data.error);
	}
	return data;
};

export const fetchServerMetrics = async (
	server_id: number,
	metric: MetricType,
	period?: MetricPeriod,
): Promise<ServerMetricsResponse> => {
	const query = period
		? `?metric=${metric}&period=${period}`
		: `?metric=${metric}`;
	const response = await fetch(`/api/v1/server/${server_id}/metrics${query}`);
	const data = await response.json();
	if (data.error) {
		throw new Error(data.error);
	}
	return data;
};

export const fetchServerTemperatures = async (
	server_id: number,
	period?: MetricPeriod,
): Promise<ServerMetricSeriesResponse> => {
	const query = period ? `?period=${period}` : "";
	const response = await fetch(
		`/api/v1/server/${server_id}/temperatures${query}`,
	);
	const data = await response.json();
	if (data.error) {
		throw new Error(data.error);
	}
	return data;
};
