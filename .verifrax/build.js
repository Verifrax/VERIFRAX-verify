import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const src = path.join(root, "index.html");
const outDir = path.join(root, "dist");
const out = path.join(outDir, "index.html");

if (!fs.existsSync(src)) throw new Error("E_NO_INDEX_HTML");
fs.mkdirSync(outDir, { recursive: true });

/* The copy is served one directory below the page it copies, so its asset references step up one level. */
const html = fs.readFileSync(src, "utf8").replace(/\b(href|src)="assets\//g, '$1="../assets/');
fs.writeFileSync(out, html, "utf8");
console.log("OK: built", out);
