import { fireEvent, render, screen } from "@testing-library/react";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketContext } from "@/context/websocket-context";
import zhCN from "@/locales/zh-CN/translation.json";
import { Overview, Servers, speed } from "@/panel/dashboard";
import { type Machine, machine } from "@/panel/data";
import {
	detectPlatform,
	formatOfflineDuration,
	parseLastActive,
	sortStorageKey,
} from "@/panel/ServerGrid";
import type { NezhaServer } from "@/types/nezha-api";

vi.unmock("react-i18next");
beforeAll(async () => {
	await i18n.use(initReactI18next).init({
		lng: "zh-CN",
		resources: { "zh-CN": { translation: zhCN } },
	});
});

const list = Array.from(
	{ length: 51 },
	(_, i) =>
		({
			id: i + 1,
			name: `node-${i + 1}`,
			os: "Linux",
			chip: i === 50 ? "arm64" : "x64",
			groups: i > 47 ? ["edge"] : [],
			offline: false,
		}) as Machine,
);
const props = {
	list,
	active: [],
	fields: [],
	customize: vi.fn(),
	open: vi.fn(),
};

it("distinguishes a pending snapshot from an empty server list", () => {
	const view = render(<Servers {...props} list={[]} loading />);
	expect(screen.getByRole("status")).toHaveTextContent("正在连接服务器");
	expect(view.container.querySelector(".empty")).toBeNull();
	view.rerender(<Servers {...props} list={[]} />);
	expect(view.container.querySelector(".empty")).toBeVisible();
});

it("limits mounted cards and searches the entire fleet from any page", () => {
	const { container } = render(<Servers {...props} />);
	expect(container.querySelectorAll(".card")).toHaveLength(24);
	expect(screen.queryByText("node-51")).toBeNull();
	fireEvent.click(screen.getByLabelText("下一页"));
	expect(screen.getByText("node-25")).toBeVisible();
	fireEvent.change(screen.getByLabelText("搜索服务器"), {
		target: { value: " ARM64 " },
	});
	expect(screen.getByText("node-51")).toBeVisible();
	expect(screen.queryByLabelText("下一页")).toBeNull();
	fireEvent.click(screen.getByText("node-51"));
	expect(props.open).toHaveBeenCalledWith(list[50], {
		group: "全部",
		query: " ARM64 ",
		status: "",
		page: 1,
	});
	fireEvent.change(screen.getByLabelText("搜索服务器"), {
		target: { value: "" },
	});
	expect(screen.getByText("node-1")).toBeVisible();
	fireEvent.click(screen.getByText("edge"));
	expect(container.querySelectorAll(".card")).toHaveLength(3);
});

it("keeps the page during updates and clamps it when servers disappear", () => {
	const view = render(<Servers {...props} />);
	fireEvent.change(screen.getByLabelText("服务器页码"), {
		target: { value: "3" },
	});
	view.rerender(<Servers {...props} list={[...list]} />);
	expect(screen.getByLabelText("下一页")).toBeDisabled();
	expect(screen.getByText("node-49")).toBeVisible();
	view.rerender(<Servers {...props} list={list.slice(0, 27)} />);
	expect(screen.getByLabelText("服务器页码")).toHaveValue("2");
	expect(screen.getByText("node-27")).toBeVisible();
	fireEvent.click(screen.getByLabelText("上一页"));
	expect(screen.getByLabelText("上一页")).toBeDisabled();
});

vi.mock("@/panel/AccessMap", () => ({ default: () => null }));
it("weights online usage by capacity, includes offline traffic and skips missing samples", async () => {
	const first = {
		...list[0],
		cpu: 40,
		mem: 10,
		ram: 1,
		storage: 60,
		disk: 0,
		up: 1,
		down: 2,
		traffic: 1,
		day: 1,
		sample: 100,
	};
	const second = { ...first, id: 2, cpu: 60, mem: 50, ram: 3, traffic: 2 };
	const offline = {
		...first,
		id: 3,
		cpu: 100,
		mem: 100,
		offline: true,
		up: 0,
		down: 0,
	};
	const view = render(<Overview list={[]} privileged={false} />);
	expect(view.container.querySelector(".netstat b")).toHaveTextContent("—");
	view.rerender(
		<Overview list={[first, second, offline]} privileged={false} />,
	);
	const values = Array.from(
		view.container.querySelectorAll(".gauge b"),
		(node) => node.textContent,
	);
	expect(values).toEqual(["50.0%", "40.0%", "—"]);
	expect(view.container.querySelector(".totals")).toHaveTextContent("4.0 GB");
	expect(view.container.querySelector(".wave polygon")).toBeNull();
	view.rerender(
		<Overview list={[{ ...first, sample: 200 }]} privileged={false} />,
	);
	expect(view.container.querySelector(".wave polygon")).toBeInTheDocument();
	view.rerender(<Overview list={[offline]} privileged={false} />);
	expect(view.container.querySelector(".usage .wave polygon")).toBeNull();
	await screen.findByText("资源使用率");
});

const cardNames = (container: HTMLElement) =>
	Array.from(container.querySelectorAll(".card strong")).map(
		(el) => el.textContent,
	);

describe("platform detection and offline duration helpers", () => {
	it("detects OpenWrt, Windows and Linux from os or platform hints", () => {
		expect(detectPlatform("OpenWrt 23.05.3")).toBe("OpenWrt");
		expect(detectPlatform("—", "openwrt")).toBe("OpenWrt");
		expect(detectPlatform("linux", "openwrt")).toBe("OpenWrt");
		expect(detectPlatform("ImmortalWrt 21.02")).toBe("OpenWrt");
		expect(detectPlatform("Microsoft Windows 10 Pro")).toBe("Windows");
		expect(detectPlatform("—", "windows")).toBe("Windows");
		expect(detectPlatform("Ubuntu 22.04")).toBe("Linux");
		expect(detectPlatform("debian 12")).toBe("Linux");
		expect(detectPlatform("CentOS Stream 9")).toBe("Linux");
		expect(detectPlatform("openEuler 24.03 LTS")).toBe("Linux");
		expect(detectPlatform("linux")).toBe("Linux");
		expect(detectPlatform("—")).toBeNull();
		expect(detectPlatform(undefined, undefined)).toBeNull();
		expect(detectPlatform("")).toBeNull();
	});

	it("parses last_active formats and formats compact offline durations", () => {
		const now = Date.parse("2025-12-28T13:00:00+08:00");
		expect(formatOfflineDuration("2025-12-26T13:00:00+08:00", now)).toBe(
			"已离线 2天",
		);
		expect(formatOfflineDuration(now - (4 * 60 + 20) * 60000, now)).toBe(
			"已离线 4小时",
		);
		expect(formatOfflineDuration(now - 12 * 60000, now)).toBe("已离线 12分钟");
		expect(formatOfflineDuration(now - 20 * 1000, now)).toBe("刚刚离线");
		expect(formatOfflineDuration(now + 60000, now)).toBe("刚刚离线");
		expect(formatOfflineDuration(new Date(now - 3 * 3600000), now)).toBe(
			"已离线 3小时",
		);
		expect(formatOfflineDuration(Math.floor((now - 7200000) / 1000), now)).toBe(
			"已离线 2小时",
		);
		expect(parseLastActive("2025-12-26T13:00:00+08:00")).toBe(
			Date.parse("2025-12-26T13:00:00+08:00"),
		);
		expect(formatOfflineDuration(undefined, now)).toBe("");
		expect(formatOfflineDuration("not-a-date", now)).toBe("");
		expect(formatOfflineDuration(0, now)).toBe("");
	});
});

describe("fleet badges, bandwidth summary and sort persistence", () => {
	const now = Date.parse("2025-12-28T13:00:00+08:00");
	const rawServers = [
		{
			id: 1,
			name: "edge-router",
			public_note: "",
			last_active: new Date(now - 2 * 86400000).toISOString(),
			online: false,
			host: { platform: "openwrt", platform_version: "23.05" },
			state: { cpu: 0 },
		},
		{
			id: 2,
			name: "ucloudhk",
			public_note: "",
			last_active: new Date(now).toISOString(),
			online: true,
			host: { platform: "ubuntu", platform_version: "22.04" },
			state: { cpu: 70 },
		},
		{
			id: 3,
			name: "win-pc",
			public_note: "",
			last_active: new Date(now).toISOString(),
			online: true,
			host: { platform: "Microsoft Windows 10 Pro", platform_version: "" },
			state: { cpu: 20 },
		},
	] as unknown as NezhaServer[];

	it("shows platform badges, offline duration from websocket last_active and online rates", () => {
		vi.useFakeTimers({ now });
		const onlineRouter = machine(rawServers[1], true, [], undefined, now);
		const onlineWin = machine(rawServers[2], true, [], undefined, now);
		const offlineRouter = machine(rawServers[0], false, [], undefined, now);
		const wsValue = {
			lastData: { now, servers: rawServers },
			connected: true,
			messageHistory: [],
			reconnect: vi.fn(),
			needReconnect: false,
			setNeedReconnect: vi.fn(),
		};
		const list = [onlineRouter, offlineRouter, onlineWin].map((m) => ({
			...m,
			up: m.offline ? 9 : 2,
			down: m.offline ? 9 : 3,
		}));
		const { container } = render(
			<WebSocketContext.Provider value={wsValue}>
				<Servers
					list={list}
					fields={[]}
					active={[]}
					open={vi.fn()}
					customize={vi.fn()}
				/>
			</WebSocketContext.Provider>,
		);
		expect(screen.getByText("已离线 2天")).toBeVisible();
		expect(
			container
				.querySelector('.card[data-offline="true"] .state')
				?.getAttribute("title"),
		).toContain("最后在线");
		const badges = Array.from(
			container.querySelectorAll(".card .platform-badge"),
			(el) => el.textContent,
		);
		expect(badges).toEqual(
			expect.arrayContaining(["OpenWrt", "Linux", "Windows"]),
		);
		const rates = container.querySelector(".fleet-rates");
		expect(rates?.querySelectorAll("span")[0]).toHaveTextContent(speed(3 + 3));
		expect(rates?.querySelectorAll("span")[1]).toHaveTextContent(speed(2 + 2));
		const jump = screen.getByRole("button", {
			name: "快速定位 1 台离线服务器",
		});
		expect(jump).toHaveTextContent("离线 1");

		fireEvent.change(screen.getByLabelText("搜索服务器"), {
			target: { value: "ucloudhk" },
		});
		fireEvent.click(jump);
		expect(screen.getByLabelText("搜索服务器")).toHaveValue("");
		expect(screen.getByText("edge-router")).toBeVisible();
		expect(screen.queryByText("ucloudhk")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "OpenWrt 1" }));
		fireEvent.change(screen.getByLabelText("搜索服务器"), {
			target: { value: "no-match" },
		});
		expect(screen.getByText("没有匹配的服务器")).toBeVisible();
		fireEvent.click(
			screen.getByRole("button", { name: "快速定位 2 台在线服务器" }),
		);
		expect(screen.getByLabelText("搜索服务器")).toHaveValue("");
		expect(screen.queryByText("edge-router")).toBeNull();
		expect(screen.getByText("ucloudhk")).toBeVisible();
		expect(screen.getByText("win-pc")).toBeVisible();
		expect(container.querySelector(".server-grid-wrap")).toHaveFocus();
	});

	it("sorts by CPU, memory, speed and natural name, persisting choice in localStorage", () => {
		const base = {
			offline: false,
			os: "Ubuntu 22.04",
			chip: "x64",
			groups: [],
		};
		const items = [
			{ ...base, id: 1, name: "node-10", cpu: 30, mem: 40, up: 1, down: 1 },
			{ ...base, id: 2, name: "node-2", cpu: 85, mem: 20, up: 0.5, down: 0.5 },
			{ ...base, id: 3, name: "alpha", cpu: 50, mem: 90, up: 2, down: 3 },
			{
				...base,
				id: 4,
				name: "offline-heavy",
				offline: true,
				cpu: 99,
				mem: 99,
				up: 0,
				down: 0,
			},
		] as unknown as Machine[];

		const first = render(
			<Servers
				list={items}
				fields={[]}
				active={[]}
				open={vi.fn()}
				customize={vi.fn()}
			/>,
		);
		expect(cardNames(first.container)).toEqual([
			"node-10",
			"node-2",
			"alpha",
			"offline-heavy",
		]);
		const sortSelect = screen.getByLabelText("排序方式");
		fireEvent.change(sortSelect, { target: { value: "cpu" } });
		expect(cardNames(first.container)).toEqual([
			"node-2",
			"alpha",
			"node-10",
			"offline-heavy",
		]);
		expect(localStorage.getItem(sortStorageKey)).toBe('"cpu"');

		fireEvent.change(sortSelect, { target: { value: "mem" } });
		expect(cardNames(first.container)).toEqual([
			"alpha",
			"node-10",
			"node-2",
			"offline-heavy",
		]);
		fireEvent.change(sortSelect, { target: { value: "net" } });
		expect(cardNames(first.container)).toEqual([
			"alpha",
			"node-10",
			"node-2",
			"offline-heavy",
		]);
		fireEvent.change(sortSelect, { target: { value: "name" } });
		expect(cardNames(first.container)).toEqual([
			"alpha",
			"node-2",
			"node-10",
			"offline-heavy",
		]);
		fireEvent.change(sortSelect, { target: { value: "default" } });
		expect(cardNames(first.container)[0]).toBe("node-10");

		fireEvent.change(sortSelect, { target: { value: "cpu" } });
		first.unmount();
		const second = render(
			<Servers
				list={items}
				fields={[]}
				active={[]}
				open={vi.fn()}
				customize={vi.fn()}
			/>,
		);
		expect(screen.getByLabelText("排序方式")).toHaveValue("cpu");
		expect(cardNames(second.container)).toEqual([
			"node-2",
			"alpha",
			"node-10",
			"offline-heavy",
		]);
	});

	it("falls back safely when localStorage has invalid values or throws", () => {
		localStorage.setItem(sortStorageKey, "{corrupted");
		const invalid = render(
			<Servers
				list={[]}
				fields={[]}
				active={[]}
				open={vi.fn()}
				customize={vi.fn()}
			/>,
		);
		expect(screen.getByLabelText("排序方式")).toHaveValue("default");
		invalid.unmount();

		localStorage.setItem(sortStorageKey, '"unknown-sort"');
		const unknown = render(
			<Servers
				list={[]}
				fields={[]}
				active={[]}
				open={vi.fn()}
				customize={vi.fn()}
			/>,
		);
		expect(screen.getByLabelText("排序方式")).toHaveValue("default");
		unknown.unmount();

		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("storage blocked");
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("storage blocked");
		});
		expect(() =>
			render(
				<Servers
					list={[]}
					fields={[]}
					active={[]}
					open={vi.fn()}
					customize={vi.fn()}
				/>,
			),
		).not.toThrow();
		expect(screen.getByLabelText("排序方式")).toHaveValue("default");
	});
});
