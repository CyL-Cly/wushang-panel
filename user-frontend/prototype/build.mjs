import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const bundle = await build({
	configFile: false,
	plugins: [react()],
	define: { "process.env.NODE_ENV": '"production"' },
	build: {
		write: false,
		lib: { entry: "prototype/main.tsx", formats: ["iife"], name: "Wushang" },
		target: "es2022",
	},
});
const assets = [bundle].flat().flatMap((b) => b.output);
const js = assets
	.find((a) => a.type === "chunk")
	.code.replaceAll(/<\/script/gi, "<\\/script");
const css = assets.find((a) => a.fileName.endsWith(".css")).source;
await mkdir("prototype/dist", { recursive: true });
await writeFile(
	"prototype/dist/index.html",
	'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Wushang · 监控面板原型</title><style>' +
		css +
		'</style></head><body><div id="root"></div><script>' +
		js +
		"</script></body></html>",
);
console.log("prototype/dist/index.html");
