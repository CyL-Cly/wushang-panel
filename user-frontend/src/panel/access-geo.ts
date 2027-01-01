import { centers as coordinates, world } from "virtual:world-map";

import china from "./china-paths.json";

export { world };

type Point = [number, number];
type Area = { code: string; d: string; point: Point };
const names = new Intl.DisplayNames(["zh-CN"], { type: "region" });
const namesEn = new Intl.DisplayNames(["en"], { type: "region" });
export function label(code: string) {
	return /^[A-Z]{2}$/.test(code) ? names.of(code) || code : code;
}
export function countryEnglishName(code: string): string {
	return /^[A-Z]{2}$/.test(code)
		? namesEn.of(code) || label(code)
		: label(code);
}
export const provinces: Area[] = /* @__PURE__ */ china.map(
	({ name, d, point }) => ({
		code: name,
		d,
		point: [point[0], point[1]],
	}),
);
const centers = /* @__PURE__ */ new Map<string, Point>(coordinates);
const provincial = /* @__PURE__ */ new Map<string, Point>(
	provinces.map((f) => [f.code, f.point] as [string, Point]),
);
const shapes = /* @__PURE__ */ new Set<string>(world.map((f) => f.code));

export type NodeLocation = {
	id: number;
	place?: string;
	province?: string;
	name: string;
};
export type Flow = {
	server_id: number;
	country: string;
	province?: string;
	visits: number;
	unique_ips?: number;
	region?: string;
	region_kind?: string;
};
export const colors = ["#a8eade", "#60d9c0", "#22bdaa", "#098b85", "#03635e"];
export function heat(count: number, peak: number) {
	if (!count) return undefined;
	const level = Math.round(
		(Math.log1p(count) / Math.log1p(peak)) * (colors.length - 1),
	);
	return colors[level];
}

// Canonical province table shared with dashboard/pkg/geoip NormalizeAccessRegion so
// already-normalized backend labels and raw Agent labels converge on one key.
export const PRIVATE_REGION_LABEL = "内网 / 本机";
export const FAILED_REGION_LABEL = "未知区域";
export const OTHER_ISP = "其他";

export type RegionKind = "cn" | "foreign" | "private" | "failed";

type AccessProvince = {
	canonical: string;
	short: string;
	aliases: string[];
};

const ACCESS_PROVINCES: AccessProvince[] = [
	{ canonical: "北京市", short: "北京", aliases: ["北京市", "北京"] },
	{ canonical: "天津市", short: "天津", aliases: ["天津市", "天津"] },
	{ canonical: "河北省", short: "河北", aliases: ["河北省", "河北"] },
	{ canonical: "山西省", short: "山西", aliases: ["山西省", "山西"] },
	{ canonical: "内蒙古", short: "内蒙古", aliases: ["内蒙古自治区", "内蒙古"] },
	{ canonical: "辽宁省", short: "辽宁", aliases: ["辽宁省", "辽宁"] },
	{ canonical: "吉林省", short: "吉林", aliases: ["吉林省", "吉林"] },
	{ canonical: "黑龙江省", short: "黑龙江", aliases: ["黑龙江省", "黑龙江"] },
	{ canonical: "上海市", short: "上海", aliases: ["上海市", "上海"] },
	{ canonical: "江苏省", short: "江苏", aliases: ["江苏省", "江苏"] },
	{ canonical: "浙江省", short: "浙江", aliases: ["浙江省", "浙江"] },
	{ canonical: "安徽省", short: "安徽", aliases: ["安徽省", "安徽"] },
	{ canonical: "福建省", short: "福建", aliases: ["福建省", "福建"] },
	{ canonical: "江西省", short: "江西", aliases: ["江西省", "江西"] },
	{ canonical: "山东省", short: "山东", aliases: ["山东省", "山东"] },
	{ canonical: "河南省", short: "河南", aliases: ["河南省", "河南"] },
	{ canonical: "湖北省", short: "湖北", aliases: ["湖北省", "湖北"] },
	{ canonical: "湖南省", short: "湖南", aliases: ["湖南省", "湖南"] },
	{ canonical: "广东省", short: "广东", aliases: ["广东省", "广东"] },
	{
		canonical: "广西",
		short: "广西",
		aliases: ["广西壮族自治区", "广西"],
	},
	{ canonical: "海南省", short: "海南", aliases: ["海南省", "海南"] },
	{ canonical: "重庆市", short: "重庆", aliases: ["重庆市", "重庆"] },
	{ canonical: "四川省", short: "四川", aliases: ["四川省", "四川"] },
	{ canonical: "贵州省", short: "贵州", aliases: ["贵州省", "贵州"] },
	{ canonical: "云南省", short: "云南", aliases: ["云南省", "云南"] },
	{ canonical: "西藏", short: "西藏", aliases: ["西藏自治区", "西藏"] },
	{ canonical: "陕西省", short: "陕西", aliases: ["陕西省", "陕西"] },
	{ canonical: "甘肃省", short: "甘肃", aliases: ["甘肃省", "甘肃"] },
	{ canonical: "青海省", short: "青海", aliases: ["青海省", "青海"] },
	{ canonical: "宁夏", short: "宁夏", aliases: ["宁夏回族自治区", "宁夏"] },
	{
		canonical: "新疆",
		short: "新疆",
		aliases: ["新疆维吾尔自治区", "新疆"],
	},
	{ canonical: "台湾省", short: "台湾", aliases: ["台湾省", "台湾"] },
	{
		canonical: "香港特别行政区",
		short: "香港",
		aliases: ["香港特别行政区", "香港"],
	},
	{
		canonical: "澳门特别行政区",
		short: "澳门",
		aliases: ["澳门特别行政区", "澳门"],
	},
];

const PROVINCE_ALIASES = ACCESS_PROVINCES.flatMap((p) =>
	p.aliases.map((alias) => ({ alias, province: p })),
).sort((a, b) => {
	if (a.alias.length !== b.alias.length) return b.alias.length - a.alias.length;
	return a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0;
});

const PROVINCE_BY_FULL = new Map(ACCESS_PROVINCES.map((p) => [p.canonical, p]));
const PROVINCE_BY_SHORT = new Map(ACCESS_PROVINCES.map((p) => [p.short, p]));

const FAILED_EXACT = new Set([
	"",
	"0",
	"-",
	"--",
	"---",
	"na",
	"n/a",
	"null",
	"nil",
	"none",
	"unknown",
	"unknown ip",
	"unknown location",
	"unknown ip address",
	"invalid",
	"invalid ip",
	"failed",
	"failure",
	"error",
	"lookup failed",
	"query failed",
	"reserved",
	"保留",
	"保留地址",
	"未知",
	"未知区域",
	"未知地区",
	"未知地址",
	"未知归属地",
	"未知地点",
	"ip有误或查询失败",
	"查询失败",
	"ip查询失败",
	"归属地查询失败",
	"查询失败或无数据",
	"ip有误",
	"无效ip",
	"无效的ip",
	"地址查询失败",
]);

const PRIVATE_EXACT = new Set([
	"loopback",
	"localhost",
	"local",
	"private",
	"private ip",
	"private address",
	"private network",
	"lan",
	"lan ip",
	"intranet",
	"internal",
]);

const PRIVATE_LABELS = new Set([
	"内网 / 本机",
	"内网/本机",
	"内网 - 本机",
	"内网-本机",
	"内网 本机",
	"内网本机",
	"本机",
	"本机地址",
	"本机 IP",
	"本机IP",
	"本地",
	"本地地址",
	"本地回环",
	"回环",
	"回环地址",
	"局域网",
	"局域网地址",
	"本地局域网",
	"私有地址",
	"私有IP",
]);

const CHINA_ISP_SUFFIXES = ["电信", "联通", "移动", "铁通", "教育网"];

function cleanRegionSpace(raw: string): string {
	return raw
		.split(/[\s\p{Cc}\u200b\ufeff]+/u)
		.filter(Boolean)
		.join(" ");
}

function trimChinaSeparatorsLeft(s: string): string {
	let i = 0;
	while (i < s.length) {
		const ch = s[i];
		if (
			ch === " " ||
			ch === "-" ||
			ch === "|" ||
			ch === "/" ||
			ch === "_" ||
			ch === "·"
		) {
			i += 1;
		} else break;
	}
	return s.slice(i);
}

function normalizeChinaPrefixRegion(s: string): string {
	let rest = trimChinaSeparatorsLeft(s.slice(2));
	if (rest.startsWith("大陆")) {
		const after = rest.slice(2);
		if (
			after === "" ||
			after.startsWith(" ") ||
			(after.length > 0 && "-|/_".includes(after[0])) ||
			after.startsWith("·")
		) {
			rest = trimChinaSeparatorsLeft(after);
		}
	}
	if (rest === "") return "中国";
	if (rest.includes("|") || rest.includes("/") || rest.includes("_")) {
		const fields = rest.split(/[|/_]+/).filter((part) => part !== "");
		if (!fields.length) return "中国";
		rest = fields.join(" ");
	}
	return s === `中国 ${rest}` ? s : `中国 ${rest}`;
}

function isProvinceAliasToken(tok: string, p: AccessProvince): boolean {
	return tok === p.canonical || p.aliases.includes(tok);
}

function splitTrailingISPSuffix(
	tok: string,
): { city: string; isp: string } | undefined {
	for (const suffix of CHINA_ISP_SUFFIXES) {
		if (tok.length > suffix.length && tok.endsWith(suffix)) {
			return { city: tok.slice(0, tok.length - suffix.length), isp: suffix };
		}
	}
	return undefined;
}

function formatBareChinaProvince(rem: string, p: AccessProvince): string {
	const out: string[] = [p.canonical];
	const appendToken = (tok: string) => {
		if (tok && !out.includes(tok)) out.push(tok);
	};
	const fields = rem.split(" ").filter(Boolean);
	if (fields.length > 0) {
		let start = 0;
		// City/district glued to the province ("广东省阳江市 电信") or glued ISP
		// ("广东省阳江市电信") — split once and dedupe municipality repeats.
		if (rem[0] !== " ") {
			const f0 = fields[0];
			start = 1;
			if (!isProvinceAliasToken(f0, p)) {
				const split = splitTrailingISPSuffix(f0);
				if (split) {
					appendToken(split.city);
					appendToken(split.isp);
				} else {
					appendToken(f0);
				}
			}
		}
		for (let i = start; i < fields.length; i += 1) {
			appendToken(fields[i]);
		}
	}
	return `中国 ${out.join(" ")}`;
}

function computeRegionKind(s: string, lower: string): RegionKind {
	if (
		FAILED_EXACT.has(lower) ||
		lower.includes("查询失败") ||
		lower.includes("ip有误") ||
		lower.startsWith("unknown") ||
		lower.startsWith("query failed") ||
		lower.startsWith("lookup failed")
	) {
		return "failed";
	}
	if (
		PRIVATE_EXACT.has(lower) ||
		s.startsWith("内网") ||
		PRIVATE_LABELS.has(s)
	) {
		return "private";
	}
	if (s.startsWith("中国")) return "cn";
	if (s === "" || s.charCodeAt(0) < 128) return "foreign";
	for (const pa of PROVINCE_ALIASES) {
		if (s.startsWith(pa.alias)) return "cn";
	}
	return "foreign";
}

export function normalizeAccessRegionWithKind(raw?: string | null): {
	region: string;
	kind: RegionKind;
} {
	const s = cleanRegionSpace(raw ?? "");
	const lower = s.toLowerCase();
	const kind = computeRegionKind(s, lower);
	if (kind === "failed") return { region: FAILED_REGION_LABEL, kind };
	if (kind === "private") return { region: PRIVATE_REGION_LABEL, kind };
	if (kind === "cn") {
		if (s.startsWith("中国")) {
			return { region: normalizeChinaPrefixRegion(s), kind };
		}
		for (const pa of PROVINCE_ALIASES) {
			if (s.startsWith(pa.alias)) {
				return {
					region: formatBareChinaProvince(
						s.slice(pa.alias.length),
						pa.province,
					),
					kind,
				};
			}
		}
	}
	return { region: s, kind };
}

export function normalizeAccessRegion(raw?: string | null): string {
	return normalizeAccessRegionWithKind(raw).region;
}

export function classifyAccessRegion(raw?: string | null): RegionKind {
	const s = cleanRegionSpace(raw ?? "");
	return computeRegionKind(s, s.toLowerCase());
}

export const accessRegionKind = classifyAccessRegion;

// Short map code ("广东", "香港") for any full/short province or raw label.
export function normalizeProvinceCode(
	value?: string | null,
): string | undefined {
	if (!value) return undefined;
	const cleaned = cleanRegionSpace(value);
	if (!cleaned) return undefined;
	const direct =
		PROVINCE_BY_SHORT.get(cleaned) ?? PROVINCE_BY_FULL.get(cleaned);
	if (direct) return direct.short;
	if (cleaned.startsWith("中国")) {
		const rest = normalizeChinaPrefixRegion(cleaned).slice(2).trim();
		const first = rest.split(" ")[0] ?? "";
		for (const pa of PROVINCE_ALIASES) {
			if (first === pa.alias || first === pa.province.canonical) {
				return pa.province.short;
			}
		}
	}
	for (const pa of PROVINCE_ALIASES) {
		if (cleaned.startsWith(pa.alias)) return pa.province.short;
	}
	return undefined;
}

export function normalizeProvinceFull(
	value?: string | null,
): string | undefined {
	const short = normalizeProvinceCode(value);
	return short
		? ACCESS_PROVINCES.find((p) => p.short === short)?.canonical
		: undefined;
}

const ISP_RULES: [string, RegExp][] = [
	["中华电信", /中华电信|chunghwa/i],
	["澳门电讯", /澳门电讯|\bctm\b/i],
	["电讯盈科", /电讯盈科|pccw/i],
	["台湾固网", /台湾固网/],
	["铁通", /铁通/],
	["电信", /电信/],
	["联通", /联通/],
	["移动", /移动/],
	["教育网", /教育网|教育科研|cernet/i],
	["广电", /广电|华数|有线电视/],
	["阿里云", /阿里|alibaba|aliyun/i],
	["腾讯云", /腾讯|tencent/i],
	["华为云", /华为|huawei/i],
	["Google", /google|谷歌/i],
	["Cloudflare", /cloudflare/i],
	["Linode", /linode|akamai/i],
	["AWS", /\baws\b|amazon|亚马逊/i],
	["Microsoft", /microsoft|微软|azure/i],
	["Apple", /\bapple\b|苹果/i],
	["Facebook", /facebook|\bmeta\b/i],
	["Viettel", /viettel/i],
	["OVH", /\bovh\b/i],
	["Hetzner", /hetzner/i],
	["DigitalOcean", /digitalocean/i],
	["Vultr", /vultr/i],
	["Oracle", /oracle/i],
	["Zenlayer", /zenlayer/i],
	["FDCservers", /fdcservers/i],
];

const ORG_HINT =
	/(网络|数据|通信|信息|科技|云|宽带|集团|通讯|corp|ltd|llc|inc|limited|communications|network|company|srl|gmbh|idc)/i;
const CORP_SUFFIX =
	/\s*(?:Corporation|Corp\.?|Co\.,?\s*Ltd\.?|Limited|Ltd\.?|LLC|Inc\.?|Company|Communications|SRL|GmbH)\.?$/i;

export function extractISP(raw?: string | null, kind?: RegionKind): string {
	const s = cleanRegionSpace(raw ?? "");
	const resolvedKind = kind ?? classifyAccessRegion(s);
	if (resolvedKind === "private" || resolvedKind === "failed" || !s) {
		return OTHER_ISP;
	}
	for (const [tag, re] of ISP_RULES) {
		if (re.test(s)) return tag;
	}
	const tokens = s.split(" ");
	const last = tokens[tokens.length - 1] ?? "";
	if (ORG_HINT.test(s)) {
		// Keep an organization suffix out of provider tags (e.g. "Microsoft Corporation"
		// already matched above; "Cogent Communications" -> "Cogent").
		let candidate = last;
		if (CORP_SUFFIX.test(last) && tokens.length >= 2) {
			candidate = tokens[tokens.length - 2] ?? last;
		}
		const cleanedCandidate = candidate.replace(/\.(com|net|org)$/i, "").trim();
		if (cleanedCandidate.length >= 2 && cleanedCandidate.length <= 20) {
			return cleanedCandidate;
		}
		if (ORG_HINT.test(last) && last.length <= 20) return last;
	}
	return OTHER_ISP;
}

// ISO 3166-1 alpha-2 codes kept independent from map geometry so non-map callers
// (AccessIPs) do not pull world/china SVG paths into their bundle.
const ISO_ALPHA2_CODES =
	"AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
		" ",
	);
const countryPrefixMap = new Map<string, string>();
for (const code of ISO_ALPHA2_CODES) {
	if (!/^[A-Z]{2}$/.test(code)) continue;
	const zh = names.of(code);
	const en = namesEn.of(code);
	if (zh) countryPrefixMap.set(zh.toLowerCase(), code);
	if (en) countryPrefixMap.set(en.toLowerCase(), code);
}
const EXTRA_COUNTRY_ALIASES: [string, string][] = [
	["中国", "CN"],
	["中国大陆", "CN"],
	["中华人民共和国", "CN"],
	["china", "CN"],
	["香港", "HK"],
	["hong kong", "HK"],
	["澳门", "MO"],
	["macao", "MO"],
	["macau", "MO"],
	["台湾", "TW"],
	["taiwan", "TW"],
	["韩国", "KR"],
	["korea", "KR"],
	["south korea", "KR"],
	["朝鲜", "KP"],
	["north korea", "KP"],
	["俄罗斯", "RU"],
	["russia", "RU"],
	["turkey", "TR"],
	["türkiye", "TR"],
	["vietnam", "VN"],
	["viet nam", "VN"],
	["伊朗", "IR"],
	["iran", "IR"],
];
for (const [alias, code] of EXTRA_COUNTRY_ALIASES) {
	countryPrefixMap.set(alias.toLowerCase(), code);
}
const COUNTRY_PREFIXES = [...countryPrefixMap.entries()].sort((a, b) => {
	if (a[0].length !== b[0].length) return b[0].length - a[0].length;
	return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
});

export function countryCodeFromRegion(
	raw?: string | null,
	kind?: RegionKind,
): string | undefined {
	const { region, kind: resolvedKind } = normalizeAccessRegionWithKind(raw);
	const k = kind ?? resolvedKind;
	if (k === "private" || k === "failed") return undefined;
	if (k === "cn") return "CN";
	const lower = region.toLowerCase();
	for (const [prefix, code] of COUNTRY_PREFIXES) {
		if (!lower.startsWith(prefix)) continue;
		const next = lower[prefix.length];
		// English prefixes must end at a word boundary; Chinese prefixes can be
		// directly glued to the province/city ("德国马格德堡").
		if (next !== undefined && /[a-z0-9]/i.test(next)) continue;
		return code;
	}
	return undefined;
}

export type RegionInfo = {
	region: string;
	kind: RegionKind;
	countryCode?: string;
	countryLabel?: string;
	province?: string;
	provinceCode?: string;
	city?: string;
	isp: string;
};

export function analyzeAccessRegion(raw?: string | null): RegionInfo {
	const { region, kind } = normalizeAccessRegionWithKind(raw);
	const countryCode = countryCodeFromRegion(region, kind);
	const isp = extractISP(region, kind);
	const info: RegionInfo = {
		region,
		kind,
		countryCode,
		isp,
		...(countryCode ? { countryLabel: label(countryCode) } : {}),
	};
	// P2-06: a province is only attached to China (CN), never to foreign or
	// unlocated traffic, so stale provinces cannot leak across country changes.
	if (kind !== "cn" || countryCode !== "CN") return info;
	const rest = region.startsWith("中国") ? region.slice(2).trim() : region;
	const tokens = rest.split(" ").filter(Boolean);
	const first = tokens[0] ?? "";
	for (const pa of PROVINCE_ALIASES) {
		if (first === pa.alias || first === pa.province.canonical) {
			info.province = pa.province.canonical;
			info.provinceCode = pa.province.short;
			const second = tokens[1];
			if (
				second &&
				!ACCESS_PROVINCES.some((p) => isProvinceAliasToken(second, p)) &&
				extractISP(second, "cn") === OTHER_ISP
			) {
				info.city = second;
			}
			break;
		}
	}
	return info;
}

// A province is only meaningful while the node is still in China: a stale
// province from a previous IP must never pin an overseas node to a Chinese
// province after its country changed.
export function resolveChinaProvince(node: NodeLocation): string | undefined {
	const place = node.place?.toUpperCase();
	if (place === "CN") {
		const code = normalizeProvinceCode(node.province);
		return code && provincial.has(code) ? code : undefined;
	}
	switch (place) {
		case "HK":
			return "香港";
		case "MO":
			return "澳门";
		case "TW":
			return "台湾";
		default:
			return undefined;
	}
}

export const resolveNodeProvince = resolveChinaProvince;

export type AccessRow = {
	ip: string;
	region: string;
	visits: number;
	last_seen?: number;
	first_seen?: number;
	region_kind?: string;
};

export type EnrichedRow = {
	ip: string;
	rawRegion: string;
	region: string;
	kind: RegionKind;
	pending: boolean;
	isp: string;
	info: RegionInfo;
	visits: number;
	lastSeen: number;
};

const enrichCache = new WeakMap<AccessRow, EnrichedRow>();

export function enrichAccessRow(row: AccessRow): EnrichedRow {
	const cached = enrichCache.get(row);
	if (cached) return cached;
	const info = analyzeAccessRegion(row.region);
	const pending = row.region.trim() === "" && !row.region_kind;
	const enriched: EnrichedRow = {
		ip: row.ip,
		rawRegion: row.region,
		region: info.region,
		kind: row.region_kind
			? ["cn", "foreign", "private", "failed"].includes(row.region_kind)
				? (row.region_kind as RegionKind)
				: info.kind
			: info.kind,
		pending,
		isp: info.isp,
		info,
		visits: row.visits,
		lastSeen: row.last_seen ?? 0,
	};
	enrichCache.set(row, enriched);
	return enriched;
}

export type KindSummary = { rows: number; visits: number; ips: number };

export function summarizeAccessKinds(rows: readonly AccessRow[]): {
	cn: KindSummary;
	foreign: KindSummary;
	private: KindSummary;
	failed: KindSummary;
	pending: KindSummary;
} {
	const groups = {
		cn: { rows: 0, visits: 0, ips: new Set<string>() },
		foreign: { rows: 0, visits: 0, ips: new Set<string>() },
		private: { rows: 0, visits: 0, ips: new Set<string>() },
		failed: { rows: 0, visits: 0, ips: new Set<string>() },
		pending: { rows: 0, visits: 0, ips: new Set<string>() },
	};
	for (const row of rows) {
		const e = enrichAccessRow(row);
		const bucket = e.pending
			? groups.pending
			: e.kind === "private"
				? groups.private
				: e.kind === "failed"
					? groups.failed
					: e.kind === "cn"
						? groups.cn
						: groups.foreign;
		bucket.rows += 1;
		bucket.visits += row.visits;
		bucket.ips.add(row.ip);
	}
	const finish = (g: {
		rows: number;
		visits: number;
		ips: Set<string>;
	}): KindSummary => ({
		rows: g.rows,
		visits: g.visits,
		ips: g.ips.size,
	});
	return {
		cn: finish(groups.cn),
		foreign: finish(groups.foreign),
		private: finish(groups.private),
		failed: finish(groups.failed),
		pending: finish(groups.pending),
	};
}

export type RegionBucket = {
	key: string;
	label: string;
	kind: RegionKind;
	visits: number;
	ips: number;
	rows: number;
	isp: string;
	province?: string;
	provinceCode?: string;
	countryCode?: string;
	lastSeen: number;
};

export function aggregateRegionBuckets(
	rows: readonly AccessRow[],
	options?: { includeNonGeo?: boolean },
): RegionBucket[] {
	const groups = new Map<
		string,
		{
			info: RegionInfo;
			kind: RegionKind;
			visits: number;
			ips: Set<string>;
			rows: number;
			lastSeen: number;
			ispVotes: Map<string, number>;
		}
	>();
	for (const row of rows) {
		const e = enrichAccessRow(row);
		if (e.kind !== "cn" && e.kind !== "foreign" && !options?.includeNonGeo) {
			continue;
		}
		let g = groups.get(e.region);
		if (!g) {
			g = {
				info: e.info,
				kind: e.kind,
				visits: 0,
				ips: new Set<string>(),
				rows: 0,
				lastSeen: 0,
				ispVotes: new Map<string, number>(),
			};
			groups.set(e.region, g);
		}
		g.visits += row.visits;
		g.ips.add(row.ip);
		g.rows += 1;
		g.lastSeen = Math.max(g.lastSeen, e.lastSeen);
		if (e.kind === "cn" || e.kind === "foreign") {
			g.ispVotes.set(e.isp, (g.ispVotes.get(e.isp) ?? 0) + row.visits);
		}
	}
	return [...groups.entries()]
		.map(([key, g]): RegionBucket => {
			let topIsp = g.info.isp;
			let topVotes = -1;
			for (const [isp, votes] of g.ispVotes) {
				if (votes > topVotes) {
					topVotes = votes;
					topIsp = isp;
				}
			}
			return {
				key,
				label: key,
				kind: g.kind,
				visits: g.visits,
				ips: g.ips.size,
				rows: g.rows,
				isp: topIsp,
				...(g.info.province ? { province: g.info.province } : {}),
				...(g.info.provinceCode ? { provinceCode: g.info.provinceCode } : {}),
				...(g.info.countryCode ? { countryCode: g.info.countryCode } : {}),
				lastSeen: g.lastSeen,
			};
		})
		.sort((a, b) => b.visits - a.visits || a.key.localeCompare(b.key, "zh-CN"));
}

export type ISPStat = {
	isp: string;
	visits: number;
	ips: number;
	share: number;
};

export function aggregateISPStats(rows: readonly AccessRow[]): ISPStat[] {
	const groups = new Map<string, { visits: number; ips: Set<string> }>();
	let total = 0;
	for (const row of rows) {
		const e = enrichAccessRow(row);
		if (e.kind !== "cn" && e.kind !== "foreign") continue;
		let g = groups.get(e.isp);
		if (!g) {
			g = { visits: 0, ips: new Set<string>() };
			groups.set(e.isp, g);
		}
		g.visits += row.visits;
		g.ips.add(row.ip);
		total += row.visits;
	}
	return [...groups.entries()]
		.map(([isp, g]) => ({
			isp,
			visits: g.visits,
			ips: g.ips.size,
			share: total > 0 ? g.visits / total : 0,
		}))
		.sort((a, b) => b.visits - a.visits || a.isp.localeCompare(b.isp, "zh-CN"));
}

export type AccessSortKey = "visits" | "recent" | "region";
export const ACCESS_SORT_OPTIONS: { key: AccessSortKey; label: string }[] = [
	{ key: "visits", label: "访问最多" },
	{ key: "recent", label: "最近活跃" },
	{ key: "region", label: "地区排序" },
];

export function matchesAccessText(row: EnrichedRow, query: string): boolean {
	const q = query.trim().toLowerCase();
	if (!q) return true;
	const compactQ = q.replace(/\s+/g, "");
	return (
		row.ip.toLowerCase().includes(q) ||
		row.region.toLowerCase().includes(q) ||
		row.rawRegion.toLowerCase().includes(q) ||
		row.isp.toLowerCase().includes(q) ||
		(compactQ !== "" &&
			row.region.replace(/\s+/g, "").toLowerCase().includes(compactQ))
	);
}

export function sortEnrichedRows(
	rows: readonly EnrichedRow[],
	sort: AccessSortKey,
): EnrichedRow[] {
	const next = [...rows];
	if (sort === "recent") {
		next.sort((a, b) => b.lastSeen - a.lastSeen || b.visits - a.visits);
	} else if (sort === "region") {
		next.sort(
			(a, b) =>
				a.region.localeCompare(b.region, "zh-CN") || b.visits - a.visits,
		);
	} else {
		next.sort((a, b) => b.visits - a.visits || a.ip.localeCompare(b.ip));
	}
	return next;
}

export type OriginBucket = {
	code: string;
	country: string;
	province?: string;
	label: string;
	visits: number;
	ips: number;
	servers: { serverId: number; visits: number }[];
};

// Merge flows per normalized country/province key across servers and guard P2-06:
// province is only used when the flow's normalized country is CN.
export function mergeFlowsByOrigin(
	flows: readonly Flow[],
	detail: boolean,
): OriginBucket[] {
	const groups = new Map<
		string,
		{
			code: string;
			country: string;
			province?: string;
			visits: number;
			ips: number;
			servers: Map<number, number>;
		}
	>();
	for (const flow of flows) {
		const country = flow.country?.toUpperCase() ?? "";
		if (!country) continue;
		let code = country;
		let province: string | undefined;
		if (detail) {
			if (country !== "CN") continue;
			province = normalizeProvinceCode(flow.province);
			if (!province || !provincial.has(province)) continue;
			code = province;
		}
		let g = groups.get(code);
		if (!g) {
			g = {
				code,
				country: detail ? "CN" : country,
				...(province ? { province } : {}),
				visits: 0,
				ips: 0,
				servers: new Map<number, number>(),
			};
			groups.set(code, g);
		}
		g.visits += flow.visits;
		g.ips += flow.unique_ips ?? 0;
		g.servers.set(
			flow.server_id,
			(g.servers.get(flow.server_id) ?? 0) + flow.visits,
		);
	}
	return [...groups.values()]
		.map((g) => ({
			code: g.code,
			country: g.country,
			...(g.province ? { province: g.province } : {}),
			label: detail ? g.code : label(g.code),
			visits: g.visits,
			ips: g.ips,
			servers: [...g.servers.entries()]
				.map(([serverId, visits]) => ({ serverId, visits }))
				.sort((a, b) => b.visits - a.visits || a.serverId - b.serverId),
		}))
		.sort((a, b) => b.visits - a.visits || a.code.localeCompare(b.code));
}

function arc([x, y]: Point, [u, v]: Point) {
	const length = Math.hypot(x - u, y - v);
	if (length < 10)
		return `M${x} ${y} C${x - 55} ${y - 44} ${u + 55} ${v - 44} ${u} ${v}`;
	const cy = Math.max(3, (y + v) / 2 - Math.min(145, length * 0.38));
	return `M${x} ${y} Q${(x + u) / 2 + (v - y) * 0.23} ${cy} ${u} ${v}`;
}
export function plot(nodes: NodeLocation[], flows: Flow[], detail: boolean) {
	const counts = new Map<string, number>();
	const locations = new Map<number, string>();
	const targets = new Map<string, { servers: string[]; visits: number }>();
	const routes = new Map<
		string,
		{ from: string; to: string; visits: number }
	>();
	for (const node of nodes) {
		const code = detail
			? resolveChinaProvince(node) || node.place?.toUpperCase()
			: node.place?.toUpperCase();
		if (!code) continue;
		if (
			detail ? !provincial.has(code) && !centers.has(code) : !centers.has(code)
		)
			continue;
		locations.set(node.id, code);
		const dest = targets.get(code) ?? { servers: [], visits: 0 };
		dest.servers.push(node.name);
		targets.set(code, dest);
	}
	let total = 0;
	let uniqueIPs: number | null = 0;
	for (const row of flows) {
		const country = row.country?.toUpperCase() ?? "";
		const from = detail
			? country === "CN"
				? normalizeProvinceCode(row.province)
				: undefined
			: country || undefined;
		if (!from) continue;
		total += row.visits;
		// Older responses can omit this count. A partial sum would underreport it.
		if (row.unique_ips == null) uniqueIPs = null;
		else if (uniqueIPs !== null) uniqueIPs += row.unique_ips;
		counts.set(from, (counts.get(from) ?? 0) + row.visits);
		const to = locations.get(row.server_id);
		if (!to) continue;
		const target = targets.get(to);
		if (target) target.visits += row.visits;
		const key = `${from}:${to}`;
		const line = routes.get(key) ?? { from, to, visits: 0 };
		line.visits += row.visits;
		routes.set(key, line);
	}
	const points = detail ? provincial : centers;
	const pins = new Map<string, Point>();
	const externalPins = new Set<string>();
	const ranked = [...targets.entries()].sort(
		(a, b) => b[1].visits - a[1].visits,
	);
	if (detail) {
		const external: Array<[string, { servers: string[]; visits: number }]> = [];
		for (const entry of ranked) {
			const [key, t] = entry;
			const p = provincial.get(key);
			if (p) {
				pins.set(key, p);
			} else if (t.visits > 0) {
				external.push(entry);
			}
		}
		const shownExternal = external.slice(0, 6);
		shownExternal.forEach(([iso], i) => {
			pins.set(iso, [610, 200 + (i - (shownExternal.length - 1) / 2) * 48]);
			externalPins.add(iso);
		});
	} else {
		for (const [iso] of ranked) {
			const p = centers.get(iso);
			if (p) pins.set(iso, p);
		}
	}
	const lines = [...routes.values()]
		.sort((a, b) => b.visits - a.visits)
		.flatMap((route) => {
			const a = points.get(route.from),
				b = pins.get(route.to);
			return a && b ? [{ ...route, d: arc(a, b) }] : [];
		})
		.slice(0, 32);
	const origins = [...counts.keys()].flatMap((code) => {
		const point = points.get(code);
		return point ? [{ code, point, tiny: !detail && !shapes.has(code) }] : [];
	});
	return {
		counts,
		total,
		uniqueIPs,
		peak: Math.max(1, ...counts.values()),
		targets,
		pins,
		externalPins,
		lines,
		origins,
	};
}
