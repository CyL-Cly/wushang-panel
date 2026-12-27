import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

function installFetch(servicePayload: Record<string, unknown>) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			const data =
				url.includes("/profile")
					? { id: 1, username: "admin", role: 0 }
					: url.endsWith("/service")
						? servicePayload
						: [];
			return Response.json({ success: true, data });
		}),
	);
}

function renderPanel() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<BrowserRouter>
				<Panel title="Wushang" backendError={null} />
			</BrowserRouter>
		</QueryClientProvider>,
	);
}

describe("Panel service monitor progressive disclosure", () => {
	beforeEach(() => {
		window.history.replaceState(null, "", "/");
	});
	afterEach(() => {
		window.history.replaceState(null, "", "/");
		vi.unstubAllGlobals();
	});

	it("hides the empty service monitor nav item while keeping #services reachable with a compact strip", async () => {
		installFetch({ services: {}, cycle_transfer_stats: {} });
		renderPanel();

		expect(await screen.findByText("node-1")).toBeVisible();
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "服务监控" }),
			).toBeNull(),
		);
		expect(screen.getByRole("button", { name: "监控概览" })).toBeVisible();

		act(() => {
			window.history.pushState(null, "", "/#services");
			window.dispatchEvent(new PopStateEvent("popstate"));
		});

		const manage = await screen.findByRole("link", {
			name: "serviceTracker.addService",
		});
		expect(manage).toHaveAttribute("href", "/dashboard/service");
		expect(
			screen.getByRole("button", { name: "服务监控" }),
		).toHaveClass("current");
		expect(document.querySelector(".panel.item")).toBeNull();
	});

	it("shows the service monitor nav item and full cards once services exist", async () => {
		installFetch({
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
		});
		renderPanel();

		const serviceNav = await screen.findByRole("button", {
			name: "服务监控",
		});
		fireEvent.click(serviceNav);

		expect(await screen.findByText("HTTP Ping")).toBeVisible();
		expect(
			screen.getByRole("button", { name: "服务监控" }),
		).toHaveClass("current");
	});
});
