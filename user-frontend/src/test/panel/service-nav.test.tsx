import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Panel from "@/panel/Panel";

vi.mock("@/hooks/use-theme", () => ({
	useTheme: () => ({ theme: "dark", setTheme: vi.fn() }),
}));
vi.mock("@/hooks/use-websocket-context", () => ({
	useWebSocketContext: () => ({
		connected: true,
		reconnect: vi.fn(),
		lastData: {
			now: Date.now(),
			servers: [
				{
					id: 1,
					name: "node-1",
					online: true,
					last_active: new Date().toISOString(),
					host: { platform: "linux" },
					state: { cpu: 10 },
				},
			],
		},
	}),
}));
vi.mock("@/panel/AccessMap", () => ({ default: () => null }));
vi.mock("@/panel/Detail", () => ({ Detail: () => null }));

function installFetch(
	servicePayload: Record<string, unknown>,
	overrides: Record<string, unknown> = {},
) {
	const responses: Record<string, unknown> = {
		profile: { id: 1, username: "admin", role: 0 },
		service: servicePayload,
		overview: { 1: { alerts: 0, day: 2 ** 30, month: 3 * 2 ** 30 } },
		...overrides,
	};
	const fetchData = vi.fn(async (input: RequestInfo | URL) => {
		const path = String(input).split("/").pop() ?? "";
		const data = responses[path] ?? [];
		return Response.json({ success: true, data });
	});
	vi.stubGlobal("fetch", fetchData);
	return fetchData;
}

function renderPanel() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const view = render(
		<QueryClientProvider client={client}>
			<BrowserRouter>
				<Panel title="Wushang" backendError={null} />
			</BrowserRouter>
		</QueryClientProvider>,
	);
	return { ...view, client };
}

describe("Panel overview and navigation", () => {
	beforeEach(() => {
		window.history.replaceState(null, "", "/");
	});
	afterEach(() => {
		window.history.replaceState(null, "", "/");
		vi.unstubAllGlobals();
	});

	it("hides the empty service monitor nav item while keeping #services reachable with a compact strip", async () => {
		installFetch({ services: {}, cycle_transfer_stats: {} });
		const { container, client } = renderPanel();

		await waitFor(() => expect(client.getQueryData(["rules"])).toEqual([]));
		await waitFor(() => expect(container.querySelector(".bell")).toBeNull());
		expect(screen.getByText("node-1")).toBeVisible();
		expect(screen.queryByRole("button", { name: "服务监控" })).toBeNull();
		expect(screen.queryByRole("button", { name: "告警中心" })).toBeNull();
		expect(
			container.querySelector(".groups, .empty, .empty-strip, .shortcut"),
		).toBeNull();
		expect(container.querySelector(".fleet-meta + .overview")).toBeVisible();
		expect(container.querySelector(".online-jump")).toBeEnabled();
		expect(container.querySelector(".offline-jump")).toBeDisabled();
		expect(container.querySelector(".totals")).toHaveTextContent("3.0 GB");
		expect(screen.getByRole("button", { name: "监控概览" })).toBeVisible();

		act(() => {
			window.history.pushState(null, "", "/#services");
			window.dispatchEvent(new PopStateEvent("popstate"));
		});

		const manage = await screen.findByRole("link", {
			name: "serviceTracker.addService",
		});
		expect(manage).toHaveAttribute("href", "/dashboard/service");
		expect(screen.getByRole("button", { name: "服务监控" })).toHaveClass(
			"current",
		);
		expect(document.querySelector(".panel.item")).toBeNull();
	});

	it("keeps group filters, quiet rules and full service cards when configured", async () => {
		installFetch(
			{
				services: {
					http: {
						service_name: "HTTP Ping",
						current_up: 1,
						current_down: 0,
						total_up: 10,
						total_down: 0,
						delay: [20, 40],
						up: [1, 1],
						down: [0, 0],
					},
				},
				cycle_transfer_stats: {},
			},
			{
				"server-group": [{ group: { name: "Edge" }, servers: [1] }],
				"alert-rule": [{ id: 1, name: "CPU usage", enable: true, rules: [] }],
			},
		);
		const { container, client } = renderPanel();

		const serviceNav = await screen.findByRole("button", {
			name: "服务监控",
		});
		const group = await screen.findByText("Edge", {
			selector: ".groups button",
		});
		fireEvent.click(group);
		expect(group).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByText("node-1")).toBeVisible();
		expect(
			await screen.findByRole("button", { name: "当前告警 0" }),
		).toBeVisible();
		expect(container.querySelector(".shortcut")).toBeVisible();
		act(() => {
			client.setQueryData(["server-group"], { data: [] });
		});
		await waitFor(() => expect(container.querySelector(".groups")).toBeNull());
		expect(screen.getByText("node-1")).toBeVisible();
		fireEvent.click(serviceNav);

		expect(await screen.findByText("HTTP Ping")).toBeVisible();
		expect(screen.getByRole("button", { name: "服务监控" })).toHaveClass(
			"current",
		);
		fireEvent.click(screen.getByRole("button", { name: "告警中心" }));
		fireEvent.click(await screen.findByRole("button", { name: "告警规则" }));
		expect(await screen.findByText("CPU usage")).toBeVisible();
		expect(screen.getByRole("switch", { name: "启用CPU usage" })).toBeChecked();
	});

	it("keeps the alert setup link in management when no rules exist", async () => {
		installFetch({});
		renderPanel();
		fireEvent.click(await screen.findByRole("button", { name: "系统管理" }));
		const setup = await screen.findByRole("link", { name: "告警中心" });
		expect(setup).toHaveAttribute("href", "/#alerts");
		fireEvent.click(setup);
		expect(
			await screen.findByRole("button", { name: "新建规则" }),
		).toBeVisible();
		expect(screen.getByRole("button", { name: "告警中心" })).toHaveClass(
			"current",
		);
	});

	it("keeps active alerts visible without configured rules", async () => {
		installFetch({}, { overview: { 1: { alerts: 2 } } });
		const { container } = renderPanel();
		expect(
			await screen.findByRole("button", { name: "当前告警 2" }),
		).toBeVisible();
		expect(container.querySelector(".shortcut")).toBeVisible();
		expect(
			container.querySelector("nav [aria-label='告警中心']"),
		).toBeVisible();
	});

	it("restores and removes alert shortcuts as the rules change in place", async () => {
		installFetch({});
		const { container, client } = renderPanel();
		await waitFor(() => expect(client.getQueryData(["rules"])).toEqual([]));
		const nav = () =>
			container.querySelectorAll(".navbtn[aria-label='告警中心']");
		expect(nav()).toHaveLength(0);
		act(() => {
			client.setQueryData(["rules"], [{ id: 1 }]);
		});
		await waitFor(() => expect(nav()).toHaveLength(2));
		expect(container.querySelector(".shortcut")).toBeVisible();
		act(() => {
			client.setQueryData(["rules"], []);
		});
		await waitFor(() => expect(nav()).toHaveLength(0));
		expect(container.querySelector(".bell, .shortcut")).toBeNull();
	});

	it("skips rule requests for guests and ignores cycles outside the visible fleet", async () => {
		const cycle = {
			name: "Monthly",
			from: "2026-01-01",
			to: "2026-02-01",
			max: 1024,
			server_name: { 2: "other-node" },
			transfer: { 2: 128 },
		};
		const service = { services: {}, cycle_transfer_stats: { monthly: cycle } };
		const fetchData = installFetch(service, { profile: {} });
		const { client } = renderPanel();
		await waitFor(() => expect(client.isFetching()).toBe(0));
		expect(
			fetchData.mock.calls.some(([url]) => String(url).endsWith("/alert-rule")),
		).toBe(false);
		expect(screen.queryByRole("button", { name: "当前告警 0" })).toBeNull();
		expect(screen.queryByRole("button", { name: "服务监控" })).toBeNull();
		const monthly = {
			...cycle,
			server_name: { ...cycle.server_name, 1: "node-1" },
			transfer: { ...cycle.transfer, 1: 256 },
		};
		await act(async () => {
			installFetch({ cycle_transfer_stats: { monthly } }, { profile: {} });
			await client.invalidateQueries({ queryKey: ["service"] });
		});
		fireEvent.click(await screen.findByRole("button", { name: "服务监控" }));
		expect(await screen.findByText("Monthly")).toBeVisible();
		expect(screen.queryByText("other-node")).toBeNull();
	});
});
