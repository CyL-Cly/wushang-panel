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
