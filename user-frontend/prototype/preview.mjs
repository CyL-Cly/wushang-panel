import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const html = readFileSync(new URL("./dist/index.html", import.meta.url));
const server = createServer((req, res) => {
	if (req.url !== "/" || !["GET", "HEAD"].includes(req.method)) {
		res.writeHead(404).end();
		return;
	}
	res.writeHead(200, {
		"Content-Type": "text/html; charset=utf-8",
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy":
			"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; frame-ancestors 'none'; form-action 'none'",
	});
	res.end(html);
});
server.listen(Number(process.argv[2] ?? 4187), "127.0.0.1", () =>
	console.log(`Wushang http://127.0.0.1:${server.address().port}/`),
);
