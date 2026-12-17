import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AccessIPs } from "@/panel/AccessIPs";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
it("confirms online use and filters paged access statistics", async () => {
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
	const confirm = vi
		.spyOn(window, "confirm")
		.mockReturnValueOnce(false)
		.mockReturnValue(true);
	let enabled = false;
	const fetch = vi.fn(async (path: string, init: RequestInit) => {
		if (init.method === "PUT") enabled = JSON.parse(String(init.body)).enabled;
		const data = path.endsWith("/settings")
			? {
					supported: true,
					online: true,
					setting: {
						enabled,
						offline: false,
						forced: true,
						effective_offline: true,
						database: "就绪",
					},
				}
			: {
					unique: 55,
					total: 55,
					pending: 0,
					visits: 110,
					rows: [{ ip: "8.8.8.8", region: "美国", visits: 12, last_seen: 50 }],
				};
		return Response.json({ data });
	});
	vi.stubGlobal("fetch", fetch);
	const user = userEvent.setup();
	render(
		<QueryClientProvider client={new QueryClient()}>
			<AccessIPs id={9} close={() => {}} />
		</QueryClientProvider>,
	);
	expect(await screen.findByText("8.8.8.8")).toBeVisible();
	const toggle = screen.getByRole("switch");
	await user.click(toggle);
	expect(confirm).toHaveBeenCalledOnce();
	expect(enabled).toBe(false);
	await user.click(toggle);
	expect(await screen.findByText("切回在线")).toBeVisible();
	await user.click(screen.getByText("下一页"));
	await waitFor(() =>
		expect(fetch).toHaveBeenCalledWith(
			expect.stringContaining("page=2"),
			expect.anything(),
		),
	);
	await user.type(screen.getByLabelText("搜索 IP"), "8");
	await user.type(screen.getByLabelText("筛选地区"), "美");
	await user.click(screen.getByText(/访问次数 ↑|访问次数 ↓/));
	await waitFor(() =>
		expect(fetch).toHaveBeenCalledWith(
			"/api/v2/servers/9/access-ips?ip=8&region=%E7%BE%8E&page=1&order=asc",
			expect.anything(),
		),
	);
});
