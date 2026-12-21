import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Overview, Servers } from "@/panel/dashboard";
import type { Machine } from "@/panel/data";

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
