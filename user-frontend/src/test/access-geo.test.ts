import { describe, expect, it } from "vitest";
import {
	accessRegionKind,
	aggregateISPStats,
	aggregateRegionBuckets,
	analyzeAccessRegion,
	classifyAccessRegion,
	countryCodeFromRegion,
	enrichAccessRow,
	extractISP,
	type Flow,
	matchesAccessText,
	mergeFlowsByOrigin,
	normalizeAccessRegion,
	normalizeAccessRegionWithKind,
	normalizeProvinceCode,
	normalizeProvinceFull,
	OTHER_ISP,
	plot,
	provinces,
	resolveNodeProvince,
	sortEnrichedRows,
	summarizeAccessKinds,
} from "@/panel/access-geo";

describe("region normalization (Go-identical & idempotent)", () => {
	it("normalizes no-prefix and no-space Chinese variants into canonical buckets", () => {
		const cases: [string, string][] = [
			["广东省阳江市 电信", "中国 广东省 阳江市 电信"],
			["山东省济宁市 电信", "中国 山东省 济宁市 电信"],
			["广东省阳江市 联通", "中国 广东省 阳江市 联通"],
			["广东省 移动", "中国 广东省 移动"],
			["广东省广州市", "中国 广东省 广州市"],
			["北京市海淀区", "中国 北京市 海淀区"],
			["广东省阳江市电信", "中国 广东省 阳江市 电信"],
			["上海市上海市 联通", "中国 上海市 联通"],
			["重庆市重庆市 电信", "中国 重庆市 电信"],
			["内蒙古自治区呼和浩特市 移动", "中国 内蒙古 呼和浩特市 移动"],
			["广西壮族自治区南宁市 联通", "中国 广西 南宁市 联通"],
			["西藏自治区拉萨市 电信", "中国 西藏 拉萨市 电信"],
			["宁夏回族自治区银川市 电信", "中国 宁夏 银川市 电信"],
			["新疆维吾尔自治区乌鲁木齐市 电信", "中国 新疆 乌鲁木齐市 电信"],
			["香港特别行政区", "中国 香港特别行政区"],
			["澳门特别行政区", "中国 澳门特别行政区"],
			["台湾省", "中国 台湾省"],
			["中国移动", "中国 移动"],
			["中国香港", "中国 香港"],
			["中国大陆 辽宁", "中国 辽宁"],
			["广东深圳 电信", "中国 广东省 深圳 电信"],
			["黑龙江 哈尔滨 联通", "中国 黑龙江省 哈尔滨 联通"],
			["\t 中国  广东省   阳江市  电信 \n", "中国 广东省 阳江市 电信"],
			["广东省阳江市　电信", "中国 广东省 阳江市 电信"],
		];
		for (const [raw, want] of cases) {
			expect(normalizeAccessRegion(raw), raw).toBe(want);
			expect(classifyAccessRegion(raw), raw).toBe("cn");
			// Idempotent — never double-prefixes or re-splits already-normalized labels.
			expect(normalizeAccessRegion(want)).toBe(want);
			expect(classifyAccessRegion(want)).toBe("cn");
		}
	});

	it("preserves already-normalized China labels verbatim (zero regression)", () => {
		const normalized = [
			"中国 广东省 阳江市 电信",
			"中国 香港特别行政区",
			"中国 香港",
			"中国 澳门特别行政区",
			"中国 台湾省 台北市",
			"中国 广西 南宁市 移动",
			"中国 内蒙古 呼和浩特市 电信",
			"中国 宁夏 石嘴山市 电信",
			"中国 移动",
			"中国 阿里",
			"中国 腾讯云",
		];
		for (const s of normalized) {
			const once = normalizeAccessRegionWithKind(s);
			expect(once).toEqual({ region: s, kind: "cn" });
			expect(normalizeAccessRegionWithKind(once.region)).toEqual(once);
		}
	});

	it("covers all 34 province-level divisions and maps short codes", () => {
		const shortNames = provinces
			.filter((f) => f.code && f.d)
			.map((p) => p.code);
		expect(shortNames).toHaveLength(34);
		for (const short of shortNames) {
			const full = normalizeProvinceFull(short);
			expect(full).toBeTruthy();
			expect(normalizeProvinceCode(full)).toBe(short);
			expect(normalizeProvinceCode(`${short}阳江市 电信`)).toBe(short);
			const bare = normalizeAccessRegionWithKind(`${full}阳江市 电信`);
			expect(bare.kind).toBe("cn");
			expect(bare.region.startsWith("中国 ")).toBe(true);
			expect(normalizeAccessRegion(bare.region)).toBe(bare.region);
		}
	});

	it("keeps foreign strings untouched and never prefixes them with 中国", () => {
		const foreign = [
			"United States Oregon The Dalles Google",
			"Iran Tehran",
			"Australia New South Wales Sydney Linode",
			"Belgium Brussels-Capital Region Brussels Google",
			"Netherlands South Holland",
			"Türkiye Istanbul",
			"Romania București Bucharest",
			"美国",
			"日本",
			"新加坡",
			"德国马格德堡",
			"美国弗吉尼亚阿什本",
			"法国上法兰西鲁贝",
			"日本东京",
		];
		for (const raw of foreign) {
			expect(normalizeAccessRegion(raw)).toBe(raw);
			expect(classifyAccessRegion(raw)).toBe("foreign");
			expect(accessRegionKind(raw)).toBe("foreign");
		}
	});

	it("classifies private, failed, and empty labels cleanly", () => {
		const privates = [
			"内网 / 本机",
			"内网/本机",
			"内网本机",
			"内网IP",
			"本机",
			"局域网",
			"本地回环",
			"loopback",
			"localhost",
			"LOCALHOST",
			"LAN",
			"private",
			"Private",
		];
		for (const s of privates) {
			expect(classifyAccessRegion(s)).toBe("private");
			expect(normalizeAccessRegion(s)).toBe("内网 / 本机");
		}
		const faileds = [
			"ip有误或查询失败",
			"未知区域",
			"未知",
			"查询失败",
			"unknown",
			"Unknown",
			"UNKNOWN",
			"",
			"   ",
			"0",
			"null",
		];
		for (const s of faileds) {
			expect(classifyAccessRegion(s)).toBe("failed");
			expect(normalizeAccessRegion(s)).toBe("未知区域");
			expect(normalizeAccessRegion(normalizeAccessRegion(s))).toBe("未知区域");
		}
	});
});

describe("P2-06 country/province attribution guards", () => {
	it("never attributes a stale province to foreign flows or nodes", () => {
		const flows = [
			{ server_id: 1, country: "US", province: "广东", visits: 9999 },
			{ server_id: 1, country: "DE", province: "北京市", visits: 500 },
			{ server_id: 1, country: "CN", province: "广东省", visits: 40 },
			{ server_id: 1, country: "cn", province: "广东", visits: 10 },
		];
		const detail = plot([{ id: 1, place: "CN", name: "a" }], flows, true);
		expect(detail.counts.get("广东")).toBe(50);
		expect(detail.total).toBe(50);
		expect(detail.counts.has("US")).toBe(false);
		expect(
			resolveNodeProvince({ id: 2, place: "US", province: "广东", name: "b" }),
		).toBeUndefined();
		expect(
			resolveNodeProvince({
				id: 3,
				place: "CN",
				province: "广东省",
				name: "c",
			}),
		).toBe("广东");

		const info = analyzeAccessRegion("United States California");
		expect(info.countryCode).toBe("US");
		expect(info.province).toBeUndefined();
		expect(info.provinceCode).toBeUndefined();
		expect(countryCodeFromRegion("德国马格德堡")).toBe("DE");
		expect(countryCodeFromRegion("Iran Tehran")).toBe("IR");
		expect(countryCodeFromRegion("中国 广东省 阳江市 电信")).toBe("CN");
	});

	it("extracts province and city only for CN regions with a province", () => {
		const gd = analyzeAccessRegion("广东省阳江市 电信");
		expect(gd.province).toBe("广东省");
		expect(gd.provinceCode).toBe("广东");
		expect(gd.city).toBe("阳江市");
		const cnOnly = analyzeAccessRegion("中国 移动");
		expect(cnOnly.kind).toBe("cn");
		expect(cnOnly.countryCode).toBe("CN");
		expect(cnOnly.provinceCode).toBeUndefined();
	});

	it("merges cross-server flows by normalized origin and guards foreign provinces", () => {
		const flows: Flow[] = [
			{
				server_id: 1,
				country: "CN",
				province: "广东",
				visits: 600,
				unique_ips: 10,
			},
			{
				server_id: 2,
				country: "CN",
				province: "广东省",
				visits: 138420,
				unique_ips: 20,
			},
			{
				server_id: 2,
				country: "US",
				province: "广东",
				visits: 5000,
				unique_ips: 50,
			},
			{
				server_id: 3,
				country: "us",
				province: "北京",
				visits: 100,
				unique_ips: 5,
			},
		];
		const mergedCN = mergeFlowsByOrigin(flows, true);
		expect(mergedCN).toHaveLength(1);
		expect(mergedCN[0]).toMatchObject({
			code: "广东",
			province: "广东",
			visits: 139020,
			ips: 30,
		});
		expect(mergedCN[0].servers).toHaveLength(2);
		const world = mergeFlowsByOrigin(flows, false);
		expect(world.map((w) => w.code)).toEqual(["CN", "US"]);
		expect(world[0].visits).toBe(139020);
		expect(world[1].visits).toBe(5100);
	});
});

describe("ISP extraction & real-data bucket merging", () => {
	it("extracts clean ISP/provider tags with 其他 fallback", () => {
		const cases: [string, string][] = [
			["中国 广东省 阳江市 电信", "电信"],
			["中国电信 广东", "电信"],
			["广东省阳江市 联通", "联通"],
			["中国 广东省 肇庆市 移动", "移动"],
			["中国 辽宁省 大连市 中移铁通", "铁通"],
			["辽宁省大连市 铁通", "铁通"],
			["中国 教育网 北京", "教育网"],
			["中国 浙江省 杭州市 华数传媒", "广电"],
			["中国 香港特别行政区 阿里", "阿里云"],
			["中国 北京市 腾讯", "腾讯云"],
			["United States Oregon The Dalles Google", "Google"],
			["中国 台湾省 台北市 Google", "Google"],
			["Australia New South Wales Sydney Linode", "Linode"],
			["United States Virginia Ashburn Amazon", "AWS"],
			["United States Washington Kent Cloudflare", "Cloudflare"],
			["United States Illinois Microsoft Corporation", "Microsoft"],
			["内网 / 本机", OTHER_ISP],
			["ip有误或查询失败", OTHER_ISP],
			["Iran Tehran", OTHER_ISP],
			["Netherlands South Holland", OTHER_ISP],
		];
		for (const [raw, want] of cases) {
			expect(extractISP(raw), raw).toBe(want);
		}
	});

	it("merges '广东省阳江市 电信' (163,137) + '中国 广东省 阳江市 电信' (575,283) = 738,420", () => {
		const rows = [
			{
				ip: "113.73.10.1",
				region: "中国 广东省 阳江市 电信",
				visits: 575283,
				last_seen: 100,
			},
			{
				ip: "113.73.10.2",
				region: "广东省阳江市 电信",
				visits: 163137,
				last_seen: 120,
			},
			{ ip: "192.168.1.1", region: "内网 / 本机", visits: 9594, last_seen: 90 },
			{
				ip: "203.0.113.9",
				region: "ip有误或查询失败",
				visits: 13707,
				last_seen: 95,
			},
			{
				ip: "8.8.8.8",
				region: "United States Oregon The Dalles Google",
				visits: 128725,
				last_seen: 110,
			},
		];
		const buckets = aggregateRegionBuckets(rows);
		// Private & failed never pollute top geographic rankings.
		expect(buckets.map((b) => b.kind).sort()).toEqual(["cn", "foreign"]);
		expect(buckets[0]).toMatchObject({
			key: "中国 广东省 阳江市 电信",
			visits: 738420,
			ips: 2,
			rows: 2,
			isp: "电信",
		});
		expect(buckets.some((b) => b.key === "广东省阳江市 电信")).toBe(false);

		const summary = summarizeAccessKinds(rows);
		expect(summary.private).toMatchObject({ rows: 1, visits: 9594, ips: 1 });
		expect(summary.failed).toMatchObject({ rows: 1, visits: 13707, ips: 1 });
		expect(summary.cn.visits).toBe(738420);
		expect(summary.foreign.visits).toBe(128725);

		// Distinct IP counting stays accurate when the same IP appears in both raw shards.
		const withSharedIP = aggregateRegionBuckets([
			...rows,
			{ ip: "113.73.10.1", region: "广东省阳江市 电信", visits: 10 },
		]);
		expect(withSharedIP[0].visits).toBe(738430);
		expect(withSharedIP[0].ips).toBe(2);

		// Non-geo buckets are still inspectable on demand.
		const allBuckets = aggregateRegionBuckets(rows, { includeNonGeo: true });
		expect(
			allBuckets.some((b) => b.key === "内网 / 本机" && b.kind === "private"),
		).toBe(true);
		expect(
			allBuckets.some((b) => b.key === "未知区域" && b.kind === "failed"),
		).toBe(true);
	});

	it("aggregates ISP share excluding private/failed and supports search/sort", () => {
		const rows = [
			{
				ip: "1.1.1.1",
				region: "中国 广东省 阳江市 电信",
				visits: 300,
				last_seen: 10,
			},
			{ ip: "1.1.1.2", region: "广东省 移动", visits: 100, last_seen: 30 },
			{
				ip: "8.8.8.8",
				region: "United States Google",
				visits: 100,
				last_seen: 20,
			},
			{ ip: "10.0.0.1", region: "内网 / 本机", visits: 9999, last_seen: 99 },
		];
		const isps = aggregateISPStats(rows);
		expect(isps.map((i) => i.isp)).toEqual(["电信", "移动", "Google"]);
		expect(isps.reduce((sum, i) => sum + i.share, 0)).toBeCloseTo(1, 6);
		expect(isps[0].share).toBeCloseTo(0.6, 6);

		const enriched = rows.map(enrichAccessRow);
		expect(
			enriched.filter((e) => matchesAccessText(e, "电信")).map((e) => e.ip),
		).toEqual(["1.1.1.1"]);
		expect(
			enriched
				.filter((e) => matchesAccessText(e, "广东省阳江"))
				.map((e) => e.ip),
		).toEqual(["1.1.1.1"]);
		expect(
			enriched.filter((e) => matchesAccessText(e, "google")).map((e) => e.ip),
		).toEqual(["8.8.8.8"]);
		expect(sortEnrichedRows(enriched, "recent")[0].ip).toBe("10.0.0.1");
		expect(
			sortEnrichedRows(
				enriched.filter((e) => e.kind !== "private"),
				"visits",
			)[0].ip,
		).toBe("1.1.1.1");
	});
});
