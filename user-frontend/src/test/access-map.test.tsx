import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import AccessMap from "@/panel/AccessMap";
import { plot, provinces, world } from "@/panel/access-geo";

const list = [
	{ id: 1, place: "sg", name: "节点一" },
	{ id: 2, place: "us", name: "节点二" },
	{ id: 3, name: "未知位置" },
];
const flows = [
	{ server_id: 1, country: "CN", province: "广东", visits: 91 },
	{ server_id: 1, country: "CN", province: "北京", visits: 1 },
	{ server_id: 2, country: "CN", province: "广东", visits: 8 },
	{ server_id: 2, country: "CN", visits: 2 },
	{ server_id: 3, country: "DE", visits: 1 },
];
afterEach(() => vi.unstubAllGlobals());
function show(privileged: boolean) {
	const fetch = vi.fn(async () => Response.json({ data: flows }));
	vi.stubGlobal("fetch", fetch);
	const view = render(
		<QueryClientProvider client={new QueryClient()}>
			<AccessMap list={list} privileged={privileged} />
		</QueryClientProvider>,
	);
	return { ...view, fetch };
}
it("merges routes by destination, keeps unlocated servers out of lines", () => {
	const { lines, pins, origins, counts } = plot(list, flows, false);
	expect(lines).toHaveLength(2);
	expect(counts.get("DE")).toBe(1);
	expect(lines[0]).toMatchObject({ from: "CN", to: "SG", visits: 92 });
	expect(lines[0].d.startsWith(`M${origins[0].point.join(" ")}`)).toBe(true);
	expect(lines[0].d.endsWith(` ${pins.get("SG")?.join(" ")}`)).toBe(true);
	expect(world.filter((f) => f.d)).toHaveLength(world.length);
	expect(provinces.filter((f) => f.code && f.d)).toHaveLength(34);
});
it("opens provinces on China click, scales by visits and returns to the world", async () => {
	const user = userEvent.setup();
	const { container, fetch } = show(true);
	await screen.findByText("累计 103 次");
	expect(fetch).toHaveBeenCalledWith("/api/v2/access-map", expect.anything());
	const area = (code: string) =>
		container.querySelector(`[data-region="${code}"]`) as SVGPathElement;
	expect(area("CN").getAttribute("fill")).not.toBe(
		area("DE").getAttribute("fill"),
	);
	expect(container.querySelectorAll(".flow-beam")).toHaveLength(2);
	fireEvent.click(area("CN"));
	expect(screen.getByLabelText("中国省级地图")).toBeVisible();
	expect(screen.getByText("累计 100 次")).toBeVisible();
	expect(area("广东").getAttribute("fill")).not.toBe(
		area("北京").getAttribute("fill"),
	);
	fireEvent.pointerEnter(area("广东"));
	expect(screen.getByText("广东 · 99 次", { selector: "span" })).toBeVisible();
	expect(container.querySelectorAll(".flow-beam")).toHaveLength(3);
	await user.click(screen.getByRole("button", { name: "世界" }));
	expect(screen.getByLabelText("世界地图")).toBeVisible();
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
	await user.click(screen.getByRole("button", { name: "放大地图" }));
	expect(screen.getByRole("dialog")).toBeVisible();
	await user.click(screen.getByRole("button", { name: "关闭" }));
	expect(screen.queryByRole("dialog")).toBeNull();
});
it("never requests private visit data for guests", () => {
	const { container, fetch } = show(false);
	expect(fetch).not.toHaveBeenCalled();
	expect(container.querySelectorAll(".flow-pin")).toHaveLength(2);
	expect(container.querySelector(".flow-beam")).toBeNull();
	expect(screen.getByText("服务器地图")).toBeVisible();
});
