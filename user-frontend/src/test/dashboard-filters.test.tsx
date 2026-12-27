import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Servers } from "@/panel/dashboard";
import type { Machine } from "@/panel/data";

it("combines status with group and search, and can clear an empty result", () => {
	const list = [
		{ id: 1, name: "Tokyo", offline: false, groups: ["Asia"] },
		{ id: 2, name: "Seoul", offline: true, groups: ["Asia"] },
		{ id: 3, name: "London", offline: true, groups: [] },
	] as Machine[];
	render(
		<Servers
			list={list}
			fields={[]}
			active={[]}
			open={vi.fn()}
			customize={vi.fn()}
		/>,
	);
	fireEvent.click(screen.getByText("Asia"));
	const offline = screen.getByRole("button", { name: "离线 1" });
	fireEvent.click(offline);
	expect(offline).toHaveAttribute("aria-pressed", "true");
	expect(screen.getByText("Seoul")).toBeVisible();
	expect(screen.queryByText("Tokyo")).toBeNull();
	expect(screen.queryByText("London")).toBeNull();
	const input = screen.getByLabelText("搜索服务器");
	fireEvent.change(input, { target: { value: "tokyo" } });
	expect(screen.getByText("没有匹配的服务器")).toBeVisible();
	fireEvent.click(screen.getByText("清除筛选"));
	expect(input).toHaveValue("");
	expect(screen.getByText("London")).toBeVisible();
	const online = screen.getByRole("button", { name: "在线 1" });
	fireEvent.click(online);
	expect(screen.queryByText("London")).toBeNull();
	fireEvent.click(online);
	expect(screen.getByText("London")).toBeVisible();
});

it("renders fleet status pills with counts and aria-pressed state", () => {
	const list = [
		{ id: 1, name: "a", offline: false, os: "Ubuntu 22.04", groups: [] },
		{ id: 2, name: "b", offline: true, os: "Debian 12", groups: [] },
		{ id: 3, name: "c", offline: true, os: "OpenWrt 23.05", groups: [] },
	] as unknown as Machine[];
	render(
		<Servers
			list={list}
			fields={[]}
			active={[]}
			open={vi.fn()}
			customize={vi.fn()}
		/>,
	);
	const all = screen.getByRole("button", { name: "全部 3" });
	const online = screen.getByRole("button", { name: "在线 1" });
	const offline = screen.getByRole("button", { name: "离线 2" });
	expect(all).toHaveAttribute("aria-pressed", "true");
	expect(online).toHaveAttribute("aria-pressed", "false");
	expect(offline).toHaveAttribute("aria-pressed", "false");

	fireEvent.click(offline);
	expect(offline).toHaveAttribute("aria-pressed", "true");
	expect(all).toHaveAttribute("aria-pressed", "false");
	expect(screen.getByText("b")).toBeVisible();
	expect(screen.queryByText("a")).toBeNull();

	fireEvent.click(all);
	expect(all).toHaveAttribute("aria-pressed", "true");
	expect(offline).toHaveAttribute("aria-pressed", "false");
	expect(screen.getByText("a")).toBeVisible();
});

it("shows auto-detected platform pills only when present and filters by platform", () => {
	const linux = {
		id: 1,
		name: "ucloudhk",
		offline: false,
		os: "Ubuntu 22.04",
		chip: "x64",
		groups: [],
	};
	const openwrtOnline = {
		id: 2,
		name: "router-main",
		offline: false,
		os: "OpenWrt 23.05",
		chip: "arm64",
		groups: [],
	};
	const openwrtOffline = {
		id: 3,
		name: "router-backup",
		offline: true,
		os: "OpenWrt 22.03",
		chip: "arm64",
		groups: [],
	};
	const view = render(
		<Servers
			list={[linux, openwrtOnline, openwrtOffline] as unknown as Machine[]}
			fields={[]}
			active={[]}
			open={vi.fn()}
			customize={vi.fn()}
		/>,
	);
	expect(screen.getByText("Linux", { selector: "button" })).toHaveTextContent(
		"Linux 1",
	);
	expect(screen.queryByText("Windows", { selector: "button" })).toBeNull();

	const openwrtPill = screen.getByRole("button", { name: "OpenWrt 2" });
	fireEvent.click(openwrtPill);
	expect(openwrtPill).toHaveAttribute("aria-pressed", "true");
	expect(screen.getByText("router-main")).toBeVisible();
	expect(screen.getByText("router-backup")).toBeVisible();
	expect(screen.queryByText("ucloudhk")).toBeNull();

	fireEvent.click(screen.getByRole("button", { name: "离线 1" }));
	expect(screen.queryByText("router-main")).toBeNull();
	expect(screen.getByText("router-backup")).toBeVisible();

	fireEvent.click(openwrtPill);
	expect(openwrtPill).toHaveAttribute("aria-pressed", "false");
	expect(screen.getByText("Linux", { selector: "button" })).toBeVisible();

	view.rerender(
		<Servers
			list={
				[
					linux,
					openwrtOnline,
					openwrtOffline,
					{
						id: 4,
						name: "win-pc",
						offline: false,
						os: "Microsoft Windows 11 Pro",
						chip: "x64",
						groups: [],
					},
				] as unknown as Machine[]
			}
			fields={[]}
			active={[]}
			open={vi.fn()}
			customize={vi.fn()}
		/>,
	);
	expect(screen.getByRole("button", { name: "Windows 1" })).toBeVisible();
});

it("searches name, platform, note and tags case-insensitively with clear button", () => {
	const list = [
		{
			id: 1,
			name: "hk-entry",
			os: "—",
			platform: "openwrt",
			chip: "arm64",
			public_note: "香港核心路由",
			tags: ["Edge", "WiFi"],
			offline: false,
			groups: [],
		},
		{
			id: 2,
			name: "azhk",
			os: "Debian 12",
			chip: "x86_64",
			public_note: '{"planDataMod":{"networkRoute":"CN2 GIA"}}',
			tag: "Premium",
			offline: false,
			groups: [],
		},
	] as unknown as Machine[];
	render(
		<Servers
			list={list}
			fields={[]}
			active={[]}
			open={vi.fn()}
			customize={vi.fn()}
		/>,
	);
	const input = screen.getByLabelText("搜索服务器");

	fireEvent.change(input, { target: { value: "OPENWRT" } });
	expect(screen.getByText("hk-entry")).toBeVisible();
	expect(screen.queryByText("azhk")).toBeNull();

	fireEvent.change(input, { target: { value: "香港 wifi" } });
	expect(screen.getByText("hk-entry")).toBeVisible();
	expect(screen.queryByText("azhk")).toBeNull();

	fireEvent.change(input, { target: { value: "cn2" } });
	expect(screen.getByText("azhk")).toBeVisible();
	expect(screen.queryByText("hk-entry")).toBeNull();

	fireEvent.change(input, { target: { value: "premium" } });
	expect(screen.getByText("azhk")).toBeVisible();
	expect(screen.queryByText("hk-entry")).toBeNull();

	fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
	expect(input).toHaveValue("");
	expect(screen.getByText("hk-entry")).toBeVisible();
	expect(screen.getByText("azhk")).toBeVisible();
});

it("resets group, status, platform and search together from empty state", () => {
	const list = [
		{
			id: 1,
			name: "linux-online",
			os: "Ubuntu 22.04",
			offline: false,
			groups: ["Asia"],
		},
		{
			id: 2,
			name: "linux-offline",
			os: "Ubuntu 22.04",
			offline: true,
			groups: ["Asia"],
		},
		{
			id: 3,
			name: "win-eu",
			os: "Windows 10",
			offline: false,
			groups: ["EU"],
		},
	] as unknown as Machine[];
	render(
		<Servers
			list={list}
			fields={[]}
			active={[]}
			open={vi.fn()}
			customize={vi.fn()}
		/>,
	);
	fireEvent.click(screen.getByText("Asia", { selector: ".groups button" }));
	fireEvent.click(screen.getByRole("button", { name: "在线 1" }));
	fireEvent.click(screen.getByRole("button", { name: "Linux 2" }));
	fireEvent.change(screen.getByLabelText("搜索服务器"), {
		target: { value: "nonexistent" },
	});

	expect(screen.getByText("没有匹配的服务器")).toBeVisible();
	fireEvent.click(screen.getByText("清除筛选"));

	expect(screen.getByLabelText("搜索服务器")).toHaveValue("");
	expect(screen.getByRole("button", { name: "全部 3" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getByRole("button", { name: "Linux 2" })).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	expect(
		screen.getByText("Asia", { selector: ".groups button" }),
	).toHaveAttribute("aria-pressed", "false");
	expect(screen.getByText("linux-online")).toBeVisible();
	expect(screen.getByText("linux-offline")).toBeVisible();
	expect(screen.getByText("win-eu")).toBeVisible();
});
