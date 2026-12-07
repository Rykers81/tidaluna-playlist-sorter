// Writes ./release: the files uploaded to the GitHub release "latest".
// TidaLuna installs from <base>/playlist-sorter (it fetches .json + .mjs) or from the store <base>/store.json.
import { mkdir, readFile, writeFile, copyFile } from "fs/promises";
import { createHash } from "crypto";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const out = join(root, "release");
await mkdir(out, { recursive: true });

const code = await readFile(join(dist, "playlist-sorter.mjs"));
const pkg = JSON.parse(await readFile(join(dist, "playlist-sorter.json"), "utf8"));
// Luna refetches the code when the hash changes
pkg.hash = createHash("sha256").update(code).digest("hex").slice(0, 16);

await copyFile(join(dist, "playlist-sorter.mjs"), join(out, "playlist-sorter.mjs"));
await writeFile(join(out, "playlist-sorter.json"), JSON.stringify(pkg, null, "\t"));
await copyFile(join(dist, "store.json"), join(out, "store.json"));
console.log(`release/ written: ${pkg.name} ${pkg.version} (hash ${pkg.hash})`);
