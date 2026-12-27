// openwrt-dashboard-v1 的接口响应类型。字段名与后端 JSON 一致（snake_case）。

export interface OpenWrtMount {
	mount: string;
	device: string;
	filesystem: string;
	total: number;
	used: number;
	free: number;
}

export interface OpenWrtSystem {
	model: string;
	hostname: string;
	firmware: string;
	kernel: string;
	uptime: number;
	cpu: number;
	cpu_cores: number[];
	load1: number;
	load5: number;
	load15: number;
	temperature?: number;
	mem_total: number;
	mem_used: number;
	mem_free: number;
	mem_cache: number;
	mounts: OpenWrtMount[];
}

export interface OpenWrtInterface {
	name: string;
	label: string;
	kind: string;
	up: boolean;
	mac: string;
	ipv4: string[];
	ipv6: string[];
	rx_rate: number;
	tx_rate: number;
	rx_total: number;
	tx_total: number;
	link: string;
	peer: string;
}

export interface OpenWrtRadio {
	name: string;
	band: string;
	ssid: string;
	encryption: string;
	up: boolean;
	channel: number;
	width: number;
	tx_power: number;
	noise?: number;
	airtime?: number;
	clients: number;
	rx_rate: number;
	tx_rate: number;
	rx_total: number;
	tx_total: number;
	standard: string;
}

export interface OpenWrtClient {
	day?: OpenWrtDay;
	mac: string;
	name: string;
	ip: string;
	ipv6: string[];
	kind: string;
	online: boolean;
	radio: string;
	band: string;
	ssid: string;
	port: string;
	connection: string;
	signal?: number | null;
	noise?: number | null;
	link_rate?: number | null;
	rx_rate?: number | null;
	tx_rate?: number | null;
	rx_total?: number | null;
	tx_total?: number | null;
	retries?: number | null;
	quality?: number | null;
	retry_ratio?: number | null;
	retry_rate?: number | null;
	online_since: number;
	last_seen: number;
	first_seen: number;
	today_online_seconds: number;
	today_unknown_seconds: number;
}

export interface OpenWrtSeriesPoint {
	name: string;
	rx_rate: number;
	tx_rate: number;
}

export interface OpenWrtSample {
	cpu?: number;
	at: number;
	rx_rate: number;
	tx_rate: number;
	radios?: OpenWrtSeriesPoint[];
	interfaces?: OpenWrtSeriesPoint[];
}

export interface OpenWrtAlert {
	key: string;
	level: string;
	target?: string;
	value?: number;
}

// 采集缺口：兼容后端 OpenWrtGap（started_at/ended_at）与简写 start/end 字段。
export interface OpenWrtGap {
	id?: number;
	started_at?: number;
	ended_at?: number;
	start?: number;
	end?: number;
	duration?: number;
}

export interface OpenWrtDashboardData {
	now?: number;
	server_id: number;
	available: boolean;
	complete: boolean;
	error?: string;
	live: boolean;
	at: number;
	coverage_from: number;
	covered_until: number;
	system?: OpenWrtSystem;
	interfaces: OpenWrtInterface[];
	radios: OpenWrtRadio[];
	rx_rate: number;
	tx_rate: number;
	gateway: string;
	wan_ip: string;
	internet: boolean;
	online_clients: number;
	offline_clients: number;
	clients: OpenWrtClient[];
	samples: OpenWrtSample[];
	alerts: OpenWrtAlert[];
	gaps?: OpenWrtGap[];
	timezone: string;
	retention_days: number;
}

export interface OpenWrtClientList {
	server_id: number;
	total: number;
	clients: OpenWrtClient[];
	timezone: string;
}

export type OpenWrtSegmentKind = "online" | "offline" | "unknown";

export interface OpenWrtSegment {
	start: number;
	end: number;
	kind: OpenWrtSegmentKind;
}

export interface OpenWrtDaySummary {
	date: string;
	day_start: number;
	day_end: number;
	online_seconds: number;
	unknown_seconds: number;
	offline_seconds: number;
	online_rate: number;
}

export interface OpenWrtDay {
	date: string;
	day_start: number;
	day_end: number;
	segments: OpenWrtSegment[];
	summary: OpenWrtDaySummary;
}

export interface OpenWrtTimeline {
	samples?: {
		at: number;
		signal?: number;
		rx_rate?: number;
		tx_rate?: number;
	}[];
	server_id: number;
	mac: string;
	client?: OpenWrtClient;
	timezone: string;
	days: OpenWrtDay[];
	retention_days: number;
}
