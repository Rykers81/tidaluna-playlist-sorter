// Serves ./dist on http://127.0.0.1:3000, which TidaLuna shows as the "[DEV]" plugin store.
// Only needed to install or update the plugin: Luna keeps a copy of the code, so it keeps working after you stop this.
import { createServer } from "http";
import { readFile } from "fs/promises";
import { createHash } from "crypto";
import { join, dirname, normalize } from "path";
import { fileURLToPath } from "url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "dist");
const types = { ".mjs": "text/javascript", ".json": "application/json" };

createServer(async (req, res) => {
	const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
	try {
		const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^[\\/]+/, "");
		if (path.includes("..")) throw Object.assign(new Error("bad path"), { code: "ENOENT" });
		let body = await readFile(join(dist, path));
		// The plugin manifest gets a hash of the code, Luna refetches the code when it changes
		if (path === "playlist-sorter.json") {
			const pkg = JSON.parse(body.toString());
			pkg.hash = createHash("sha256").update(await readFile(join(dist, "playlist-sorter.mjs"))).digest("hex").slice(0, 16);
			body = Buffer.from(JSON.stringify(pkg));
		}
		const ext = path.slice(path.lastIndexOf("."));
		res.writeHead(200, { ...headers, "Content-Type": types[ext] ?? "application/octet-stream" });
		res.end(body);
		console.log(`200 ${req.url}`);
	} catch (err) {
		res.writeHead(err.code === "ENOENT" ? 404 : 500, headers);
		res.end();
		console.log(`${err.code === "ENOENT" ? 404 : 500} ${req.url}`);
	}
}).listen(3000, "127.0.0.1", () => console.log("Playlist Sorter store on http://127.0.0.1:3000 (Ctrl+C to stop)"));
