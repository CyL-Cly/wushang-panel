import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SSHLogins } from "@/panel/SSHLogins";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
it("saves SSH monitoring settings, shows delivery and filters by location", async () => {
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
	let setting = { enabled: false, locations: "", group_id: 0 };
	const fetch = vi.fn(async (path: string, init: RequestInit) => {
		if (path.endsWith("notification-group"))
			return Response.json({
				data: [{ group: { id: 7, name: "运维" }, notifications: [1] }],
			});
		if (init.method === "PUT") {
			setting = JSON.parse(String(init.body));
			return new Response(null, { status: 204 });
		}
		return Response.json({
			data: {
				online: true,
				supported: true,
				setting,
				v4: "就绪",
				v6: "就绪",
				rows: [
					{
						id: 1,
						at: 50,
						ip: "8.8.8.8",
						user: "root",
						port: 53211,
						region: "United States",
						status: "away",
						delivery: "sent",
					},
				],
			},
		});
	});
	vi.stubGlobal("fetch", fetch);
	const user = userEvent.setup();
	render(
		<QueryClientProvider client={new QueryClient()}>
			<SSHLogins id={9} close={() => {}} />
		</QueryClientProvider>,
	);
	expect(await screen.findByText("已通知")).toBeVisible();
	await user.click(screen.getByRole("switch"));
	await user.type(screen.getByLabelText("常用地"), "杭州，深圳");
	await user.selectOptions(screen.getByRole("combobox"), "7");
	await user.click(screen.getByText("保存设置"));
	expect(await screen.findByText("设置已保存")).toBeVisible();
	expect(setting).toEqual({
		enabled: true,
		locations: "杭州，深圳",
		group_id: 7,
	});
	await user.click(screen.getByLabelText("只看异地"));
	await waitFor(() =>
		expect(fetch).toHaveBeenCalledWith(
			"/api/v2/servers/9/ssh-logins?page=1&away=true",
			expect.anything(),
		),
	);
});
