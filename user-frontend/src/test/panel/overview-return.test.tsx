import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import Panel from "@/panel/Panel";

vi.mock("@/hooks/use-theme", () => ({
	useTheme: () => ({ theme: "dark", setTheme: vi.fn() }),
}));
vi.mock("@/hooks/use-websocket-context", () => ({
	useWebSocketContext: () => ({
		connected: true,
		lastData: {
			servers: Array.from({ length: 26 }, (_, i) => ({
				id: i + 1,
				name: `node-${i + 1}`,
				online: true,
				host: { platform: "linux" },
			})),
		},
	}),
}));
vi.mock("@/panel/AccessMap", () => ({ default: () => null }));
vi.mock("@/panel/Detail", () => ({ Detail: () => null }));

afterEach(() => window.history.replaceState(null, "", "/"));

it.each([
	"返回首页",
	"浏览器后退",
])("%s restores the filtered server page and its scroll position", async (action) => {
	vi.stubGlobal("fetch", async (path: string) =>
		Response.json({
			success: true,
			data: path.endsWith("/profile") ? { id: 1, role: 1 } : [],
		}),
	);
	const scrollTo = vi.fn();
	vi.stubGlobal("scrollTo", scrollTo);
	render(
		<QueryClientProvider client={new QueryClient()}>
			<BrowserRouter>
				<Panel title="Wushang" backendError={null} />
			</BrowserRouter>
		</QueryClientProvider>,
	);
	fireEvent.change(screen.getByLabelText("搜索服务器"), {
		target: { value: "node-" },
	});
	fireEvent.click(screen.getByText("在线", { selector: "button" }));
	fireEvent.click(screen.getByLabelText("下一页"));
	vi.stubGlobal("scrollY", 825);
	fireEvent.click(screen.getByText("node-26"));
	const back = await screen.findByLabelText("返回首页");
	expect(scrollTo).toHaveBeenLastCalledWith({
		top: 0,
		left: 0,
		behavior: "instant",
	});
	vi.stubGlobal("scrollY", 120);
	if (action === "返回首页") fireEvent.click(back);
	else window.history.back();
	await waitFor(() =>
		expect(scrollTo).toHaveBeenLastCalledWith({
			top: 825,
			left: 0,
			behavior: "instant",
		}),
	);
	expect(screen.getByLabelText("搜索服务器")).toHaveValue("node-");
	expect(screen.getByText("在线", { selector: "button" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getByLabelText("服务器页码")).toHaveValue("2");
	expect(screen.getByText("node-26")).toBeVisible();
});
