import { Check, X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

export function Modal({
	title,
	children,
	close,
	wide = false,
}: {
	title: string;
	children: ReactNode;
	close: () => void;
	wide?: boolean;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const d = ref.current;
		if (!d) return;
		d.showModal();
		return () => d.close();
	}, []);
	return (
		<dialog
			ref={ref}
			className={wide ? "wide" : ""}
			onCancel={close}
			onClick={(e) => {
				if (e.target === ref.current) close();
			}}
		>
			<div className="sheet">
				<header className="row">
					<h2>{title}</h2>
					<button className="icon" aria-label="关闭" onClick={close}>
						<X />
					</button>
				</header>
				{children}
			</div>
		</dialog>
	);
}
export function Toggle({
	label,
	on,
	change,
	hint,
}: {
	label: string;
	on: boolean;
	change: (value: boolean) => void;
	hint?: string;
}) {
	return (
		<button
			type="button"
			className="toggle"
			role="switch"
			aria-checked={on}
			onClick={() => change(!on)}
		>
			<span>
				{label}
				{hint && <small>{hint}</small>}
			</span>
			<span className="switch" />
		</button>
	);
}
export function Tabs({
	items,
	current,
	choose,
}: {
	items: string[];
	current: string;
	choose: (item: string) => void;
}) {
	return (
		<div className="tabs">
			{items.map((item) => (
				<button
					type="button"
					key={item}
					aria-pressed={item === current}
					onClick={() => choose(item)}
				>
					{item}
				</button>
			))}
		</div>
	);
}
export function CheckMark({ on }: { on: boolean }) {
	return (
		<span className={`check ${on ? "checked" : ""}`}>
			{on && <Check size={13} />}
		</span>
	);
}
export function flip<T>(list: T[], item: T) {
	return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}
