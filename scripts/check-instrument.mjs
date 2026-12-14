#!/usr/bin/env node
/*
 * Checks for the verifier on verify.verifrax.net.
 *
 * Rule for every assertion in this file: compare what the code produced with something that does
 * not depend on that code. Node's own crypto, the files on disk, the deployment recipe, the
 * published verdict contract, a deliberately broken input. No assertion reads back a value that
 * the check itself put there.
 *
 *   node scripts/check-instrument.mjs                     everything; the browser part is skipped when Playwright is absent
 *   node scripts/check-instrument.mjs --no-browser        vendored copies, library, gate, page rules, deployment recipe
 *   node scripts/check-instrument.mjs --require-browser   fail when the browser part cannot run
 *   node scripts/check-instrument.mjs --upstream          also fetch every vendored file at its source commit and compare
 *   node scripts/check-instrument.mjs --live <origin>     compare a deployed host with this checkout, byte for byte,
 *                                                         then run the browser part against that host
 */

import { createHash, createPublicKey, randomBytes, verify as nodeVerify } from "node:crypto";
import { createServer } from "node:http";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as P from "../assets/instrument/assets/proof.js";
import { BLOCKED, FILES, FULL, SAFE, evaluateGate } from "../assets/instrument/assets/gate.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const liveOrigin = flags.has("--live") ? String(args[args.indexOf("--live") + 1] || "").replace(/\/+$/, "") : "";
const INSTRUMENT = "assets/instrument";
/* The 3D engine, as pinned by the check of the repository these copies come from. */
const THREE_SHA256 = "3e690ac7d180b0aadf0891bea39eec643e29e2d3e75c99b18689518665f69ba6";

let passed = 0;
const failures = [];
const notes = [];
function ok(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} (${detail})` : name);
}
const section = (title) => process.stdout.write(`\n${title}\n`);
const say = (text) => process.stdout.write(`  ${text}\n`);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const clone = (value) => JSON.parse(JSON.stringify(value));
const disk = (path) => readFile(join(root, path));
const text = (path) => readFile(join(root, path), "utf8");
const exists = (path) => stat(path).then(() => true, () => false);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/* Canonical JSON written here, not taken from the library under check: sorted keys, no whitespace. */
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`
    : JSON.stringify(v));
const same = (a, b) => canon(a) === canon(b);
const shareOf = (proof) => Buffer.from(canon(proof)).toString("base64url");
const digestOf = (proof) => `sha256:${sha256(Buffer.from(canon(proof)))}`;

/* Independent oracle: does Node's crypto, given only the public parts, accept this proof's signature? */
function nodeAccepts(proof) {
  const { signature, ...body } = proof;
  const data = Buffer.from(canon(body));
  const raw = Buffer.from(proof.signer.public_key, "base64url");
  const sig = Buffer.from(signature, "base64url");
  if (proof.signer.alg === "Ed25519") {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") }, format: "jwk" });
    return nodeVerify(null, data, key, sig);
  }
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33, 65).toString("base64url") }, format: "jwk" });
  return nodeVerify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig);
}

/*
 * What the format says each of the nine stages is for each kind of outcome, written out here by hand:
 * claim, admissibility, authority, execution, receipt, verification, recognition, recourse, permanence.
 */
const STAGE_IDS = ["claim", "admissibility", "authority", "execution", "receipt", "verification", "recognition", "recourse", "permanence"];
const EXPECT = {
  PASS: ["proven", "proven", "self", "none", "proven", "proven", "none", "none", "none"],
  NO_FILE: ["none", "proven", "self", "none", "proven", "none", "none", "none", "none"],
  WRONG_FILE: ["failed", "proven", "self", "none", "proven", "failed", "none", "none", "none"],
  ALTERED_WITH_FILE: ["proven", "proven", "failed", "none", "failed", "failed", "none", "none", "none"]
};

async function walk(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full, base));
    else out.push(relative(base, full).split(sep).join("/"));
  }
  return out.sort();
}

/* ------------------------------------------------------------------ 1. vendored copies */

async function checkVendored() {
  section("1. Vendored copies");
  const pins = JSON.parse(await text(`${INSTRUMENT}/VENDORED.json`));
  ok("the pin list names a repository and a full commit", pins.source_repository === "Verifrax/VERIFRAX-WWW" && /^[0-9a-f]{40}$/.test(pins.source_commit), pins.source_commit);
  for (const row of pins.files) {
    const bytes = await disk(`${INSTRUMENT}/${row.path}`).catch(() => null);
    ok(`${row.path} is present with the pinned SHA-256 and size`, bytes !== null && sha256(bytes) === row.sha256 && bytes.length === row.bytes, bytes ? sha256(bytes) : "absent");
  }
  const own = ["VENDORED.json", "issuers.json", "verify.css", "verify.js"];
  const present = await walk(join(root, INSTRUMENT));
  const expected = [...pins.files.map((row) => row.path), ...own].sort();
  ok("the instrument folder holds the pinned copies, this repository's own four files, and nothing else", same(present, expected),
    `unexpected: ${present.filter((p) => !expected.includes(p)).join(" ") || "none"}; missing: ${expected.filter((p) => !present.includes(p)).join(" ") || "none"}`);
  ok("the 3D engine is the build pinned upstream", sha256(await disk(`${INSTRUMENT}/vendor/three.module.min.js`)) === THREE_SHA256);
  const library = sha256(await disk(`${INSTRUMENT}/assets/proof.js`));
  const declared = /export const LIBRARY_SHA256 = "([0-9a-f]{64})";/.exec(await text(`${INSTRUMENT}/verify.js`));
  ok("the verifier names the exact library it runs, by SHA-256", declared !== null && declared[1] === library, declared ? declared[1] : "not declared");

  if (flags.has("--upstream")) {
    let fetched = 0;
    for (const row of pins.files) {
      const url = `https://raw.githubusercontent.com/${pins.source_repository}/${pins.source_commit}/${row.source}`;
      let got = null;
      for (let attempt = 0; attempt < 3 && got === null; attempt += 1) {
        try {
          const response = await fetch(url);
          if (response.ok) got = sha256(Buffer.from(await response.arrayBuffer()));
          else if (response.status === 404) break;
        } catch { got = null; }
        if (got === null) await sleep(1500);
      }
      if (got !== null) fetched += 1;
      ok(`${row.path} is byte-identical to ${row.source} at the pinned commit`, got === row.sha256, got === null ? "could not be fetched" : got);
    }
    say(`${fetched} of ${pins.files.length} files fetched from ${pins.source_repository}@${pins.source_commit.slice(0, 12)}`);
  }
  return { pins, library };
}

/* ------------------------------------------------------------------ 2. the library, as vendored */

async function checkLibrary() {
  section("2. Proof library, as vendored");
  ok("the stages the library reports on are the nine the format names, in order", same([...P.STAGES], STAGE_IDS));
  for (const alg of P.ALGORITHMS) {
    const signer = await P.generateSigner(alg);
    const file = randomBytes(5000);
    const hash = sha256(file);
    const proof = await P.seal({ sha256: hash, bytes: file.length, name: "film.mov", note: "delivery v3", signer });
    ok(`${alg}: Node's own crypto accepts the signature`, nodeAccepts(proof));
    const stages = (r) => r.stages.map((s) => s.state);
    let r = await P.verify(proof, { sha256: hash });
    ok(`${alg}: the proof with its file is PASS, stage by stage`, r.verdict === "PASS" && same(stages(r), EXPECT.PASS), stages(r).join());
    r = await P.verify(proof);
    ok(`${alg}: the proof alone is INDETERMINATE, stage by stage`, r.verdict === "INDETERMINATE" && same(stages(r), EXPECT.NO_FILE), stages(r).join());
    r = await P.verify(proof, { sha256: sha256(randomBytes(9)) });
    ok(`${alg}: another file is CONTRADICTED, stage by stage`, r.verdict === "CONTRADICTED" && same(stages(r), EXPECT.WRONG_FILE), stages(r).join());
    const altered = clone(proof);
    altered.claim.note = "delivery v4";
    r = await P.verify(altered, { sha256: hash });
    ok(`${alg}: an edited note is FAIL, stage by stage, and Node agrees it no longer verifies`, r.verdict === "FAIL" && same(stages(r), EXPECT.ALTERED_WITH_FILE) && !nodeAccepts(altered), stages(r).join());
    r = await P.verify(proof, { sha256: hash, issuers: [{ key_id: signer.key_id, name: "Known" }] });
    ok(`${alg}: authority is proven only for a recognised key`, r.stages[2].state === "proven" && r.signer.name === "Known");
  }
  ok("nobody is recognised by default", same(JSON.parse(await text(`${INSTRUMENT}/issuers.json`)).issuers, []));
}

/* ------------------------------------------------------------------ 3. the gate on the vendored snapshot */

const overlay = (files) => async (path) => (path in files ? files[path] : new Uint8Array(await disk(path)));
const status = (result, id) => (result.checks.find((c) => c.id === id) || {}).status;

async function checkGate() {
  section("3. Projection gate on the vendored snapshot");
  const base = { dataBase: `${INSTRUMENT}/data/`, assetBase: `${INSTRUMENT}/` };
  const real = await evaluateGate({ readBytes: overlay({}), ...base });
  say(`the vendored snapshot earns: ${real.mode}`);
  for (const c of real.checks.filter((x) => x.status !== "pass")) say(`not confirmed: ${c.text} ${c.detail}`);
  ok("the vendored snapshot is intact and signed by the pinned key", real.mode !== BLOCKED, real.failed.map((c) => c.id).join(" "));
  if (real.mode !== FULL) notes.push(`The vendored projection snapshot earns ${real.mode}, not ${FULL}: ${real.failed.map((c) => `${c.text} ${c.detail}`).join(" | ")}`);

  const manifestPath = `${INSTRUMENT}/data/${FILES.manifest}`;
  const original = await text(manifestPath);
  const renamed = original.replace(/"name":\s*"([A-Z])/, (all, letter) => all.slice(0, -1) + (letter === "X" ? "Y" : "X"));
  let r = await evaluateGate({ readBytes: overlay({ [manifestPath]: new TextEncoder().encode(renamed) }), ...base });
  ok("one changed letter in the snapshot blocks the picture", renamed !== original && r.mode === BLOCKED && status(r, "manifest_hash") === "fail");
  const attestationPath = `${INSTRUMENT}/data/${FILES.attestation}`;
  const forged = JSON.parse(await text(attestationPath));
  forged.signature = forged.signature.replace(/^./, (c) => (c === "A" ? "B" : "A"));
  r = await evaluateGate({ readBytes: overlay({ [attestationPath]: new TextEncoder().encode(JSON.stringify(forged)) }), ...base });
  ok("a wrong signature blocks the picture", r.mode === BLOCKED && status(r, "signature") === "fail");

  const manifest = JSON.parse(original);
  ok("the snapshot's journey is the nine stages the verifier reports on", same((manifest.journey || []).slice().sort((a, b) => a.position - b.position).map((s) => s.id), STAGE_IDS));
  ok("the snapshot lists this host as public verification", (manifest.hosts || []).some((h) => h.host === "verify.verifrax.net" && /verif/i.test(h.role)));
  const repos = manifest.repositories || [];
  const gates = repos.filter((x) => x.visual_class === "front_gate").length;
  const names = new Set([...repos.map((x) => x.name), ...manifest.chambers.map((c) => c.name)]);
  /* Counted straight from the snapshot, without the layout module. */
  const census = {
    chamber: manifest.chambers.length, repository: repos.length - gates, front_gate: gates, host: manifest.hosts.length,
    stage: manifest.journey.length, rail: (manifest.rails || []).filter((x) => names.has(x.from) && names.has(x.to)).length, core: 1
  };
  return { real, manifest, census };
}

/* ------------------------------------------------------------------ 4. the projected page and the deployment recipe */

const visible = (html) => html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ")
  .replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const lower = (value) => value.toLowerCase().replace(/\s+/g, " ");

async function copyTree(from, to) {
  const info = await stat(from);
  if (!info.isDirectory()) {
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
    return;
  }
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from)) await copyTree(join(from, entry), join(to, entry));
}

/* Build what the Pages workflow publishes, by reading the copy commands out of the workflow itself. */
async function assemble() {
  const recipe = await text(".github/workflows/pages.yml");
  const out = await mkdtemp(join(tmpdir(), "vfx-verify-site-"));
  const copies = [...recipe.matchAll(/\bcp (?:-R )?(\S+) out\/(\S+)/g)].map((m) => ({ from: m[1], to: m[2] }));
  for (const { from, to } of copies) if (await exists(join(root, from))) await copyTree(join(root, from), join(out, to));
  return { out, copies };
}

async function checkPage(vendored) {
  section("4. The projected page and the deployment recipe");
  const cfg = JSON.parse(await text("surface.host.json"));
  const index = await text("index.html");
  const notFound = await text("404.html");
  const markup = await text(".surface/host/instrument.html");
  const script = await text(`${INSTRUMENT}/verify.js`);
  const tag = (pattern) => { const m = pattern.exec(index); return m ? m[1] : null; };

  /* Opening order and agreement, as the shared copy rules require. */
  const order = ['<div class="kicker">VERIFRAX / verify</div>', "<h1>", '<p class="lead">', '<section class="instrument"', "<h2>System map</h2>"].map((piece) => index.indexOf(piece));
  ok("the page opens with identity, what a reader gets and the promise, then the action, then the adjacent surfaces", order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), order.join(" "));
  /* The host states an entry: what a reader gets here, said first. What the host is and is not stays on the page, below the action. */
  const entry = cfg.entry || {};
  ok("the host states an entry: a headline, a promise and whom it is for", ["headline", "promise", "audience"].every((k) => typeof entry[k] === "string" && entry[k].length > 8));
  ok("title, heading and host config agree", tag(/<title>([^<]*)<\/title>/) === `${String(entry.headline).replace(/\.$/, "")} · ${cfg.title}` && tag(/<h1>([^<]*)<\/h1>/) === entry.headline);
  ok("meta description, promise and host config agree", tag(/<meta name="description" content="([^"]*)">/) === entry.promise && tag(/<p class="lead">([^<]*)<\/p>/) === entry.promise && tag(/<p class="copy">([^<]*)<\/p>/) === entry.audience);
  const standing = (/<section class="card" id="standing"[\s\S]*?<\/section>/.exec(index) || [""])[0];
  ok("what this surface is and is not stays on the page, below the action, word for word",
    index.indexOf('id="standing"') > index.indexOf('<section class="instrument"') && standing.includes(`<h2>${cfg.title}</h2>`) && standing.includes(`<p>${cfg.description}</p>`));
  ok("the entry names no amount of money", !/[€$£¥]|\b(EUR|USD|GBP|CHF)\b|\b\d{4,}\b/.test(`${entry.headline} ${entry.promise} ${entry.audience}`));
  ok("the boundary statement says what this surface does not do", /does not publish proof, issue authority, execute governed actions, or accept intake/.test(cfg.description));
  ok("every adjacent host in the config is linked", Object.values(cfg.adjacentHosts).every((url) => index.includes(`href="${url}"`)));
  ok("the instrument on the page is the host-owned markup, unchanged", index.includes(markup.replace(/\n+$/, "")));

  /* Forbidden neighbouring-role language: the list comes from the shared host profile and the vendored validator. */
  const profile = JSON.parse(await text("surface-system/host-profiles/verify.json"));
  const fromValidator = JSON.parse((/"verify":\s*(\[[^\]]*\])/.exec(await text(".surface/vendor/scripts/validate_host.py")) || [null, "[]"])[1]);
  const forbidden = [...new Set([...profile.forbidden_terms, ...fromValidator])].map(lower);
  ok("the shared host profile and validator supply forbidden terms to check against", profile.host === "verify" && forbidden.length >= 4, forbidden.join(", "));
  for (const [name, corpus] of [["the page", visible(index)], ["the instrument markup", visible(markup)], ["the instrument script", script]]) {
    const hits = forbidden.filter((term) => lower(corpus).includes(term));
    ok(`${name} uses no forbidden neighbouring-role term`, hits.length === 0, hits.join(", "));
  }

  /* One primary action. */
  ok("the markup marks exactly one control as the primary action", (markup.match(/class="btn primary"/g) || []).length === 1 && /class="btn primary" for="file-proof"/.test(markup));

  /* What may run, and where it may connect. */
  const policy = tag(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
  const directives = Object.fromEntries((policy || "").replace(/&#x27;/g, "'").split(";").map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map((d) => [d[0], d.slice(1)]));
  ok("the page's policy allows nothing by default and scripts from this origin only", same(directives["default-src"], ["'none'"]) && same(directives["script-src"], ["'self'"]), policy || "no policy");
  ok("the page's policy allows connections to this origin only, no form posts and no base override", same(directives["connect-src"], ["'self'"]) && same(directives["form-action"], ["'none'"]) && same(directives["base-uri"], ["'none'"]));
  ok("the policy is declared before anything loads", index.indexOf("Content-Security-Policy") < index.indexOf("<link rel="));
  const scripts = [...index.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  ok("the only script is the instrument module, loaded from this repository", scripts.length === 1 && scripts[0][1].trim() === `type="module" src="${INSTRUMENT}/verify.js"` && scripts[0][2] === "");
  ok("no inline event handlers", !/\son[a-z]+\s*=/i.test(index));
  ok("the instrument issues two requests in its source, both plain reads from this origin", (script.match(/\bfetch\(/g) || []).length === 2 && !/method\s*:|body\s*:/.test(script));
  const own = [script, ...(await Promise.all(["proof.js", "gate.js", "layout.js", "scene.js"].map((f) => text(`${INSTRUMENT}/assets/${f}`))))].join("\n");
  ok("nothing in the instrument stores anything or opens another channel",
    !/localStorage|sessionStorage|indexedDB|document\.cookie|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection|serviceWorker|\bWorker\(/.test(own));
  /* The paid first step: one sentence under a passing verdict, a link to the intake host, and nothing else. */
  const pilot = /const PILOT_URL = `\$\{INTAKE\}#demo=pilot&layer=([a-z-]+)&from=([a-z.]+)`;/.exec(script);
  ok("the paid first step leads to the intake host this host names as adjacent, and says which layer and host it comes from",
    script.includes(`const INTAKE = "${cfg.adjacentHosts.Apply}/";`) && pilot !== null && pilot[1] === "verification-platform" && pilot[2] === new URL(cfg.host).hostname, pilot ? pilot.slice(1).join(" ") : "not found");
  ok("it is offered under a passing verdict the visitor asked for, and under no other", /result\.verdict === "PASS" && !context\.test \? h\("p", \{ class: "fine next-step", id: "next-step" \}/.test(script) && (script.match(/next-step/g) || []).length === 2);
  ok("the instrument names no amount of money", !/[€£¥]|\b(EUR|USD|GBP|CHF)\b|\$\s?\d/.test(script) && !/[€£¥]|\b(EUR|USD|GBP|CHF)\b|\$\s?\d/.test(markup));
  ok("the instrument cannot create a proof: it never calls the library's sealing or key functions", !/\b(seal|generateSigner|generateStoredKey|importSigner)\s*\(/.test(script) && !/Proof\.(seal|generateSigner|generateStoredKey|importSigner)\b/.test(script));

  /* The 404 page stays the bare shell. */
  ok("the 404 page carries no instrument and no script", !notFound.includes('class="instrument"') && !/<script/i.test(notFound) && notFound.includes("<h1>404 — "));

  /* The built copy. */
  const dist = await text("dist/index.html");
  ok("the built copy is the page with its asset references stepped up one level", dist === index.replace(/\b(href|src)="assets\//g, '$1="../assets/') && dist !== index);

  /* The deployment recipe publishes everything the page needs. */
  const { out, copies } = await assemble();
  say(`the Pages workflow publishes: ${copies.map((c) => c.to).join(", ")}`);
  const needs = ["index.html", "404.html", "assets/surface.css", "dist/index.html", "check/index.html", "spec/index.html", "surface-system/shell/base.css",
    ...["VENDORED.json", "issuers.json", "verify.css", "verify.js", ...vendored.pins.files.map((row) => row.path)].map((p) => `${INSTRUMENT}/${p}`)];
  const missing = [];
  for (const path of needs) if (!(await exists(join(out, path)))) missing.push(path);
  ok("the Pages workflow publishes the page, the route pages and every instrument file", missing.length === 0, missing.join(" "));
  const refs = [...index.matchAll(/\b(?:href|src)="([^"#]+)"/g)].map((m) => m[1]).filter((ref) => !/^[a-z]+:/i.test(ref));
  const dangling = [];
  for (const ref of refs) {
    const path = ref.startsWith("/") ? ref.slice(1) : ref;
    if (!(await exists(join(out, path.endsWith("/") ? `${path}index.html` : path)))) dangling.push(ref);
  }
  ok("every local reference on the page resolves inside what is published", refs.length >= 8 && dangling.length === 0, dangling.join(" "));
  ok("sources that are not meant to be published are not", !(await exists(join(out, "scripts"))) && !(await exists(join(out, ".surface"))) && !(await exists(join(out, "surface.host.json"))));
  return { out, cfg };
}

/* ------------------------------------------------------------------ 5. the verifier, in a real browser */

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8" };
/* Serves the assembled site the way the host does: files as they are, and the 404 page for anything else. */
function serve(dir) {
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
      let file = normalize(join(dir, path));
      if (file !== dir && !file.startsWith(dir + sep)) { res.writeHead(403).end(); return; }
      let info = await stat(file).catch(() => null);
      if (info && info.isDirectory()) {
        if (!path.endsWith("/")) { res.writeHead(301, { location: `${path}/` }).end(); return; }
        file = join(file, "index.html");
        info = await stat(file).catch(() => null);
      }
      if (!info) { res.writeHead(404, { "content-type": TYPES[".html"] }).end(await readFile(join(dir, "404.html"))); return; }
      res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" }).end(await readFile(file));
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

function obeys(look, mode, chambers) {
  if (mode === FULL) return !look.wireframe && look.coreSolid && look.beams === chambers && look.halo > 0;
  if (mode === SAFE) return !look.wireframe && !look.coreSolid && look.beams === 0;
  return look.wireframe && !look.coreSolid && look.beams === 0 && look.halo === 0 && look.capGlow === 0;
}

async function checkBrowser(playwright, { real, manifest, census, library, cfg, base }) {
  section(`5. The verifier, in a real browser (${base})`);
  const { chromium } = playwright;
  const gl = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
  const dir = await mkdtemp(join(tmpdir(), "vfx-verify-page-"));
  const contract = Object.keys(JSON.parse(await text("public/verdict.json"))).sort();
  const browser = await chromium.launch({ args: gl });
  const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.ready === "true", null, { timeout: 45000 });
  const verdict = (page, word) => page.waitForSelector(`#result[data-verdict="${word}"]`, { timeout: 15000 }).then(() => true, () => false);
  const settled = (page) => page.waitForFunction(() => window.verifrax.appearance().pads.every((p) => p !== "idle"), null, { timeout: 90000 }).then(() => true, () => false);
  /* Wait until the scene has come to rest: its stage labels shown, and in the same places half a second apart. */
  const rested = (page) => page.evaluate(async () => {
    const read = () => document.getElementById("labels").dataset.covered === "true" ? "" :
      [...document.querySelectorAll(".l3d-stage.on")].map((el) => { const b = el.getBoundingClientRect(); return `${Math.round(b.left)},${Math.round(b.top)}`; }).join(";");
    const until = performance.now() + 40000;
    for (;;) {
      const first = read();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const same = first !== "" && read() === first;
      if (same || performance.now() > until) return same;
    }
  }).catch(() => false);
  /* Wait until the page has stopped scrolling: the same position a quarter of a second apart, asked again until it is so. */
  const still = (page) => page.evaluate(async () => {
    const until = performance.now() + 10000;
    for (;;) {
      const y = scrollY;
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (scrollY === y || performance.now() > until) return scrollY === y;
    }
  }).catch(() => false);
  const watch = async (page, errors, requests) => {
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("request", (q) => { if (!/^(data|blob):/.test(q.url())) requests.push({ url: q.url(), method: q.method(), body: q.postData() }); });
    await page.addInitScript(() => {
      window.__policy = [];
      document.addEventListener("securitypolicyviolation", (e) => window.__policy.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
  };
  /*
   * What "the 3D world has no frame" means, measured in the page: the canvas is fixed to the window and covers all of it;
   * neither it nor anything it sits inside draws a border, a corner or a shadow, or clips, moves or filters it; and the
   * boxed stage this page once had is gone.
   */
  const frame = (page) => page.evaluate(() => {
    const canvas = document.getElementById("stage");
    const box = canvas.getBoundingClientRect();
    const drawn = (el) => {
      const cs = getComputedStyle(el);
      const out = [];
      for (const side of ["Top", "Right", "Bottom", "Left"]) if (Number.parseFloat(cs[`border${side}Width`]) > 0) out.push(`border-${side.toLowerCase()}`);
      for (const corner of ["TopLeft", "TopRight", "BottomRight", "BottomLeft"]) if (Number.parseFloat(cs[`border${corner}Radius`]) > 0) out.push(`radius-${corner}`);
      if (cs.boxShadow !== "none") out.push("box-shadow");
      if (cs.outlineStyle !== "none" && Number.parseFloat(cs.outlineWidth) > 0) out.push("outline");
      return out;
    };
    const holds = (el) => {
      const cs = getComputedStyle(el);
      const out = [];
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") out.push("overflow");
      for (const key of ["transform", "filter", "backdropFilter", "perspective", "clipPath", "maskImage"]) if (cs[key] && cs[key] !== "none") out.push(key);
      if (cs.contain && cs.contain !== "none") out.push("contain");
      if (cs.willChange && /transform|filter|perspective/.test(cs.willChange)) out.push("will-change");
      return out;
    };
    const around = [];
    for (let el = canvas.parentElement; el && el !== document.documentElement; el = el.parentElement) {
      const marks = el === document.body ? holds(el) : [...drawn(el), ...holds(el)];
      if (marks.length) around.push(`${el.id || el.className || el.tagName}: ${marks.join(" ")}`);
    }
    return {
      position: getComputedStyle(canvas).position, box: [box.left, box.top, box.right, box.bottom].map(Math.round), window: [innerWidth, innerHeight],
      own: [...drawn(canvas), ...["clipPath", "maskImage"].filter((key) => getComputedStyle(canvas)[key] && getComputedStyle(canvas)[key] !== "none")], around, boxed: Boolean(document.getElementById("stage-box") || document.querySelector(".instrument-stage, .stage-caption"))
    };
  });
  const frameless = (f) => f.position === "fixed" && f.box[0] === 0 && f.box[1] === 0 && Math.abs(f.box[2] - f.window[0]) <= 1 && Math.abs(f.box[3] - f.window[1]) <= 1 &&
    f.own.length === 0 && f.around.length === 0 && !f.boxed;
  /*
   * The part of the window the page leaves free, and what is there. On a wide screen it is everything to the right of the
   * column; on a narrow one it is the gap between the action and the verdict. Twenty-five points are sampled across it.
   * Each must be the world itself, one of its labels, or the projection badge that floats in its corner.
   */
  const free = (page) => page.evaluate(() => {
    const wide = matchMedia("(min-width: 900px)").matches;
    const column = document.getElementById("instrument-in").getBoundingClientRect();
    const gap = document.getElementById("window").getBoundingClientRect();
    const area = wide ? { left: column.right + 20, top: 0, right: innerWidth, bottom: innerHeight }
      : { left: 0, top: Math.max(0, gap.top), right: innerWidth, bottom: Math.min(innerHeight, gap.bottom) };
    const other = [];
    let world = 0;
    for (let i = 0; i < 5; i += 1) for (let j = 0; j < 5; j += 1) {
      const x = area.left + (area.right - area.left) * (0.1 + 0.2 * i);
      const y = area.top + (area.bottom - area.top) * (0.1 + 0.2 * j);
      const el = document.elementFromPoint(x, y);
      if (el && (el.id === "stage" || el.closest("#labels") || el.closest("#mode"))) world += 1;
      else other.push(`${Math.round(x)},${Math.round(y)}: ${el ? el.id || el.className || el.tagName : "nothing"}`);
    }
    const labels = document.getElementById("labels").dataset.covered === "true" ? [] : [...document.querySelectorAll(".l3d-stage.on")].map((el) => { const b = el.getBoundingClientRect(); return [(b.left + b.right) / 2, (b.top + b.bottom) / 2]; });
    return {
      wide, area: [area.left, area.top, area.right, area.bottom].map(Math.round), share: ((area.right - area.left) * (area.bottom - area.top)) / (innerWidth * innerHeight),
      world, other, stagesShown: labels.length, stagesInside: labels.filter(([x, y]) => x >= area.left && x <= area.right && y >= area.top && y <= area.bottom).length,
      gap: [gap.top, gap.bottom].map(Math.round), window: [innerWidth, innerHeight], view: window.verifrax.appearance().view
    };
  });
  const primaries = (page) => page.evaluate(() => [...document.querySelectorAll(".instrument .btn.primary")].filter((el) => el.getBoundingClientRect().height > 0).map((el) => el.htmlFor));

  /* One proof for one file, made here with Node-held bytes. The page never sees how it was made. */
  const signer = await P.generateSigner("Ed25519");
  const fileBytes = randomBytes(70000);
  const filePath = join(dir, "delivery-reel.mov");
  const wrongPath = join(dir, "other-reel.mov");
  const wrongBytes = randomBytes(900);
  const proof = await P.seal({ sha256: sha256(fileBytes), bytes: fileBytes.length, name: "delivery-reel.mov", note: "final delivery v3", signer });
  const proofPath = join(dir, "delivery-reel.mov.proof.json");
  await writeFile(filePath, fileBytes);
  await writeFile(wrongPath, wrongBytes);
  await writeFile(proofPath, JSON.stringify(proof, null, 2));
  ok("the proof used below is one Node's own crypto accepts", nodeAccepts(proof));
  const altered = clone(proof);
  altered.claim.note = "final delivery v4";
  let reference = null;

  try {
    /* The first screen, at four common sizes, before any script has run its course. */
    for (const [label, viewport] of [["phone 390x844", { width: 390, height: 844 }], ["short phone 390x664", { width: 390, height: 664 }], ["desktop 1280x800", { width: 1280, height: 800 }], ["laptop 1366x650", { width: 1366, height: 650 }]]) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
      const first = await page.evaluate(() => {
        const inside = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth; };
        const q = (sel) => document.querySelector(sel);
        return {
          identity: q(".kicker").textContent.trim(), words: q("h1").textContent.trim().split(/\s+/).length,
          shown: [".kicker", "h1", "#instrument-title", "#pick-proof", "#pick-file"].every((sel) => inside(q(sel))),
          height: innerHeight, width: innerWidth, scrolls: document.documentElement.scrollWidth > innerWidth
        };
      });
      ok(`${label}: identity, title and the action's two controls are on the first screen without scrolling`, first.identity === "VERIFRAX / verify" && first.shown);
      ok(`${label}: the title is short enough to read at a glance`, first.words <= 6, `${first.words} words`);
      ok(`${label}: the page does not scroll sideways`, !first.scrolls);
      const f = await frame(page);
      ok(`${label}: the 3D world is one canvas fixed to the window, it covers all of it, and nothing frames or clips it`, frameless(f), JSON.stringify(f));
      await ready(page);
      await page.waitForTimeout(300);
      const open = await free(page);
      if (open.wide) {
        ok(`${label}: the page is a column, and at least a third of the window is left to the world`, open.share >= 1 / 3, `${Math.round(open.share * 100)}%`);
        ok(`${label}: everything in that free part of the window is the world`, open.world === 25, open.other.slice(0, 3).join("; "));
      } else {
        if (first.height >= 780) ok(`${label}: the world shows on the first screen, under the action`, open.gap[0] < first.height - 80, `gap from ${open.gap[0]} of ${first.height}`);
        await page.evaluate(() => scrollTo(0, document.getElementById("window").getBoundingClientRect().top + scrollY - 40));
        await still(page);
        await page.waitForTimeout(200);
        const through = await free(page);
        ok(`${label}: between the action and the verdict the page opens and the world shows through`, through.world === 25 && through.area[3] - through.area[1] >= 140, `${through.world} of 25; ${through.other.slice(0, 3).join("; ")}`);
        const g = await frame(page);
        ok(`${label}: the world stays fixed to the window while the page scrolls over it`, frameless(g), JSON.stringify(g.box));
        const lettered = () => page.evaluate(() => { const el = document.getElementById("labels"); return `${el.dataset.covered} ${getComputedStyle(el).opacity}`; });
        const shown = await lettered();
        await page.evaluate(() => scrollTo(0, document.getElementById("window").getBoundingClientRect().bottom + scrollY + 40));
        await still(page);
        await page.waitForTimeout(450);
        const covered = await lettered();
        ok(`${label}: the world's labels show while the world does, and are put away once the page has scrolled over it`, shown === "false 1" && covered === "true 0", `${shown} then ${covered}`);
      }
      await context.close();
    }

    for (const [label, viewport, mobile] of [["phone", { width: 390, height: 844 }, true], ["desktop", { width: 1280, height: 800 }, false]]) {
      const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
      const page = await context.newPage();
      const errors = [];
      const requests = [];
      await watch(page, errors, requests);
      await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
      const at = await page.evaluate(() => performance.now());
      await ready(page);
      /* Paint timing is the direct measurement. Some headless builds report none for the first page they open, so the
         entry is waited for, and when it never comes the time at which the parsed page was measured stands in. */
      const paint = await page.evaluate(() => new Promise((resolve) => {
        const read = () => (performance.getEntriesByName("first-contentful-paint")[0] || {}).startTime || 0;
        if (read()) { resolve(read()); return; }
        let observer = null;
        const finish = () => { if (observer) observer.disconnect(); resolve(read()); };
        const timer = setTimeout(finish, 2000);
        try {
          observer = new PerformanceObserver(() => { if (read()) { clearTimeout(timer); finish(); } });
          observer.observe({ type: "paint", buffered: true });
        } catch { clearTimeout(timer); finish(); }
      }));
      const shown = paint || at;
      ok(`${label}: the first screen is up in well under three seconds`, shown > 0 && shown < 3000,
        paint ? `first contentful paint at ${Math.round(paint)} ms` : `page parsed at ${Math.round(at)} ms; this browser reported no paint timing`);

      const seen = await page.evaluate(() => ({
        role: window.verifrax.role, mode: window.verifrax.mode(), renderer: window.verifrax.renderer(), census: window.verifrax.census(), look: window.verifrax.appearance(),
        badge: document.getElementById("mode-text").textContent, empty: !document.getElementById("result-empty").hidden,
        checks: [...document.querySelectorAll("#gate-checks li")].map((li) => `${li.dataset.check}:${li.dataset.status}`)
      }));
      ok(`${label}: the page judges its snapshot exactly as this script did`, seen.mode === real.mode && same(seen.checks, real.checks.map((c) => `${c.id}:${c.status}`)), `${seen.mode} vs ${real.mode}`);
      ok(`${label}: drawn in WebGL`, seen.renderer === "webgl", seen.renderer);
      ok(`${label}: the scene holds exactly what the snapshot lists`, same(seen.census, census), JSON.stringify(seen.census));
      ok(`${label}: what is drawn obeys the gate`, obeys(seen.look, seen.mode, manifest.chambers.length), JSON.stringify(seen.look));
      ok(`${label}: before any input there is no verdict, and the one primary action is the proof`, seen.empty && same(await primaries(page), ["file-proof"]));
      ok(`${label}: at rest the world shows the whole system, as on the front door`, seen.look.view === "overview", seen.look.view);
      const bootRequests = requests.length;

      /* the proof alone */
      await page.setInputFiles("#file-proof", proofPath);
      ok(`${label}: a proof alone is INDETERMINATE`, await verdict(page, "INDETERMINATE"));
      ok(`${label}: with a proof held, the one primary action is the file, and it sits with the verdict that asks for it`,
        same([...new Set(await primaries(page))], ["file-verify"]) && (await page.evaluate(() => { const el = document.getElementById("verdict-next"); return Boolean(el) && el.htmlFor === "file-verify"; })));

      /* the right file */
      await page.setInputFiles("#file-verify", filePath);
      ok(`${label}: the proof with its file is PASS`, await verdict(page, "PASS"));
      ok(`${label}: the page's hash of the file is the SHA-256 Node computes`, (await page.evaluate(() => window.verifrax.held().file.sha256)) === sha256(fileBytes));
      ok(`${label}: every stage reaches a state`, await settled(page));

      /* the verdict and the journey are seen together, and the world is still the whole window */
      await still(page);
      await rested(page);
      const together = await page.evaluate(() => {
        const v = document.querySelector("#result .verdict").getBoundingClientRect();
        return { verdict: [v.left, v.top, v.right, v.bottom].map(Math.round), height: innerHeight };
      });
      const beside = await free(page);
      const held = await frame(page);
      ok(`${label}: after a check the world is still the whole window, with nothing framing it`, frameless(held), JSON.stringify(held));
      ok(`${label}: after a check the world has moved to the proof journey`, beside.view === "journey", beside.view);
      ok(`${label}: after a check the verdict is whole on screen, and the world is open ${mobile ? "above" : "beside"} it`,
        together.verdict[1] >= 0 && together.verdict[3] <= together.height && beside.world === 25 &&
        (mobile ? together.verdict[1] >= beside.area[3] && beside.area[3] - beside.area[1] >= 140 : together.verdict[2] <= beside.area[0] && beside.share >= 1 / 3),
        JSON.stringify({ verdict: together.verdict, free: beside.area, world: beside.world, other: beside.other.slice(0, 2) }));
      ok(`${label}: the stages of the journey are named in that open part of the window, and nowhere else`,
        beside.stagesShown >= 6 && beside.stagesInside === beside.stagesShown, `${beside.stagesInside} of ${beside.stagesShown} shown`);

      const pass = await page.evaluate(() => ({ pads: window.verifrax.appearance().pads, stages: window.verifrax.result().stages.map((s) => s.state), rows: [...document.querySelectorAll("#stages li")].map((li) => li.dataset.state), verdict: window.verifrax.verdict(), shown: document.getElementById("verdict-json").textContent, link: document.getElementById("copy-link").dataset.link }));
      ok(`${label}: the scene, the list and the result all show the nine states the format prescribes for PASS`, same(pass.pads, EXPECT.PASS) && same(pass.stages, EXPECT.PASS) && same(pass.rows, EXPECT.PASS), JSON.stringify(pass.pads));
      ok(`${label}: the verdict object has exactly the keys of the published verdict contract`, same(Object.keys(pass.verdict).sort(), contract), Object.keys(pass.verdict).sort().join());
      ok(`${label}: the verdict object states PASS, with no reason codes and no contradictions`, pass.verdict.verdict === "PASS" && same(pass.verdict.reason_codes, []) && same(pass.verdict.contradictions, []));
      ok(`${label}: the verdict names the proof by the SHA-256 this script computes for it`, pass.verdict.proof_ref === digestOf(proof), pass.verdict.proof_ref);
      ok(`${label}: the verdict names the format it judged against and claims no state and no execution`, pass.verdict.law_ref === "verifrax.proof.v1" && pass.verdict.state_ref === "none" && pass.verdict.execution_ref === "none");
      ok(`${label}: the verdict names the verifier by the SHA-256 of the library on disk`, pass.verdict.verifier_version === `1.0.0+proof.${library.slice(0, 12)}`, pass.verdict.verifier_version);
      ok(`${label}: the verdict is dated now`, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(pass.verdict.generated_at) && Math.abs(Date.parse(pass.verdict.generated_at) - Date.now()) < 300000, pass.verdict.generated_at);
      ok(`${label}: the verdict shown on the page is the verdict object`, same(JSON.parse(pass.shown), pass.verdict));
      ok(`${label}: the link to this check carries the proof and nothing else`, pass.link === `${base}/#p=${shareOf(proof)}`);
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("#download-verdict")]);
      const saved = join(dir, `${label}-verdict.json`);
      await download.saveAs(saved);
      ok(`${label}: the downloaded verdict is that same object, in a file named verdict.json`, download.suggestedFilename() === "verdict.json" && same(JSON.parse(await readFile(saved, "utf8")), pass.verdict));
      if (!reference) reference = pass.verdict;
      const step = await page.evaluate(() => { const all = [...document.querySelectorAll("#next-step")]; const a = all[0] && all[0].querySelector("a"); return { count: all.length, inside: all.length === 1 && document.getElementById("result").lastElementChild === all[0], href: a ? a.getAttribute("href") : null, text: all[0] ? all[0].textContent : "" }; });
      ok(`${label}: under the passing verdict the paid first step is named once, last, with a link to the intake`,
        step.count === 1 && step.inside && step.href === "https://apply.verifrax.net/#demo=pilot&layer=verification-platform&from=verify.verifrax.net" && /free and stays free/.test(step.text), JSON.stringify(step));

      /* a wrong file */
      await page.setInputFiles("#file-verify", wrongPath);
      ok(`${label}: the proof with another file is CONTRADICTED`, await verdict(page, "CONTRADICTED"));
      const wrong = await page.evaluate(() => window.verifrax.verdict());
      ok(`${label}: nothing is offered under a verdict that did not pass`, await page.evaluate(() => !document.getElementById("next-step")));
      ok(`${label}: the contradiction names both hashes: the one the proof states and the one Node computes for the wrong file`,
        wrong.verdict === "CONTRADICTED" && wrong.contradictions.length === 1 && wrong.contradictions[0].includes(sha256(fileBytes)) && wrong.contradictions[0].includes(sha256(wrongBytes)) && same(wrong.reason_codes, ["ARTIFACT_MISMATCH"]), JSON.stringify(wrong.contradictions));

      /* negative tests change nothing that is held */
      await page.setInputFiles("#file-verify", filePath);
      await verdict(page, "PASS");
      await page.click('[data-test="alter"]');
      ok(`${label}: negative test, an altered proof is FAIL, and no verdict object is offered for a test`, (await verdict(page, "FAIL")) && (await page.evaluate(() => !document.getElementById("download-verdict") && !document.getElementById("verdict-json"))));
      ok(`${label}: nothing is offered under a test`, await page.evaluate(() => !document.getElementById("next-step")));
      await page.click("#undo-test");
      ok(`${label}: undoing the test restores PASS`, await verdict(page, "PASS"));
      await page.click('[data-test="wrong"]');
      ok(`${label}: negative test, a different file is CONTRADICTED`, await verdict(page, "CONTRADICTED"));
      await page.click("#undo-test");
      await verdict(page, "PASS");
      await page.click('[data-test="nofile"]');
      ok(`${label}: negative test, no file is INDETERMINATE`, await verdict(page, "INDETERMINATE"));
      await page.click("#undo-test");
      ok(`${label}: after the tests the held proof and file still give PASS`, (await verdict(page, "PASS")) && (await page.evaluate(() => window.verifrax.verdict().verdict)) === "PASS");

      /* a proof edited by hand */
      await page.click("#paste summary");
      await page.fill("#proof-in", JSON.stringify(altered));
      ok(`${label}: a proof with one edited field is FAIL`, await verdict(page, "FAIL"));
      const failed = await page.evaluate(() => ({ stages: window.verifrax.result().stages.map((s) => s.state), verdict: window.verifrax.verdict() }));
      ok(`${label}: FAIL shows the states the format prescribes, and Node agrees the signature no longer verifies`, same(failed.stages, EXPECT.ALTERED_WITH_FILE) && !nodeAccepts(altered) && failed.verdict.verdict === "FAIL" && failed.verdict.proof_ref === digestOf(altered), JSON.stringify(failed.stages));
      await page.fill("#proof-in", "{ not a proof");
      await page.waitForSelector("#station-error:not([hidden])", { timeout: 5000 }).catch(() => {});
      const broken = await page.evaluate(() => ({ error: !document.getElementById("station-error").hidden, verdictShown: !document.getElementById("result").hidden, held: window.verifrax.held().proof, verdict: window.verifrax.verdict() }));
      ok(`${label}: text that is not a proof gives an error and no verdict at all`, broken.error && !broken.verdictShown && !broken.held && broken.verdict === null);
      ok(`${label}: with no proof held, the one primary action is the proof again`, same(await primaries(page), ["file-proof"]));
      ok(`${label}: with no proof held, the world shows the whole system again`, (await page.evaluate(() => window.verifrax.appearance().view)) === "overview");

      /* both files dropped at once */
      await page.evaluate(({ proofText, bytes }) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], "delivery-reel.mov"));
        data.items.add(new File([proofText], "delivery-reel.mov.proof.json", { type: "application/json" }));
        window.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
      }, { proofText: JSON.stringify(proof), bytes: [...fileBytes] });
      ok(`${label}: dropping the file and its proof together is PASS`, await verdict(page, "PASS"));

      /* the scene answers when asked what a stage is */
      /* The page moves itself to a new verdict. That has to finish before this script scrolls, or the two would add up. */
      await still(page);
      await page.evaluate(() => {
        const target = matchMedia("(min-width: 900px)").matches ? document.querySelector("#result .verdict") : document.getElementById("window");
        scrollTo(0, target.getBoundingClientRect().top + scrollY - 20);
      });
      await still(page);
      /*
       * The scene eases to its view frame by frame, and without a GPU the frames are slow. So ask, inside the page and for as
       * long as it takes, until a stage label has come to rest with nothing lying over it. Then press the point where it is.
       */
      const press = await page.evaluate(async () => {
        const read = () => {
          const el = document.querySelector("#labels:not([data-covered='true']) .l3d-stage.on");
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { el, x: Math.round((b.left + b.right) / 2), y: Math.round((b.top + b.bottom) / 2) };
        };
        const until = performance.now() + 40000;
        let why = "no stage label is shown";
        while (performance.now() < until) {
          const first = read();
          await new Promise((resolve) => setTimeout(resolve, 500));
          const second = read();
          if (!first || !second) { why = "no stage label is shown"; continue; }
          if (first.el !== second.el || first.x !== second.x || first.y !== second.y) { why = "the stage label is still moving"; continue; }
          const hit = document.elementFromPoint(second.x, second.y);
          if (!hit || !(hit === second.el || second.el.contains(hit))) { why = `the stage label is covered by ${hit ? hit.id || hit.className || hit.tagName : "nothing"}`; continue; }
          return { reachable: true, x: second.x, y: second.y, name: second.el.textContent };
        }
        return { reachable: false, why };
      });
      if (press.reachable) await page.mouse.click(press.x, press.y);
      await page.waitForTimeout(200);
      const inspected = await page.evaluate(() => ({ open: !document.getElementById("inspector").hidden, kind: document.getElementById("inspector-kind").textContent, text: document.getElementById("inspector-text").textContent }));
      ok(`${label}: picking a stage in the scene says what it is and what this check found there`, press.reachable && inspected.open && inspected.kind === "Journey stage" && /This check: /.test(inspected.text), JSON.stringify({ press, ...inspected }));
      await page.keyboard.press("Escape");
      await page.click("#mode", { force: true });
      ok(`${label}: the projection badge opens the projection check`, await page.evaluate(() => document.getElementById("audit").open && document.getElementById("key-fingerprint").textContent.length === 64));

      const after = requests.slice(bootRequests);
      ok(`${label}: after the page had loaded, supplying a proof and a file caused no request at all`, after.length === 0, after.slice(0, 3).map((q) => q.url).join(" "));
      ok(`${label}: every request the page made was a plain read from its own origin`, requests.length > 0 && requests.every((q) => q.url.startsWith(`${base}/`) && q.method === "GET" && !q.body), requests.filter((q) => !q.url.startsWith(`${base}/`)).slice(0, 3).map((q) => q.url).join(" "));
      ok(`${label}: nothing broke the page's policy`, same(await page.evaluate(() => window.__policy), []));
      ok(`${label}: no errors in the console`, errors.length === 0, errors.slice(0, 3).join(" | "));
      await context.close();
    }

    /* the proof travels in a link; the file does not */
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const page = await context.newPage();
      const errors = [];
      const requests = [];
      await watch(page, errors, requests);
      await page.goto(`${base}/#p=${shareOf(proof)}`);
      ok("a link that carries a proof opens as INDETERMINATE", await verdict(page, "INDETERMINATE"));
      await ready(page);
      await still(page);
      const opened = await page.evaluate(() => { const v = document.querySelector("#result .verdict").getBoundingClientRect(); return { kicker: document.querySelector(".verdict-kicker").textContent, onScreen: v.top >= 0 && v.bottom <= innerHeight, next: Boolean(document.getElementById("verdict-next")) }; });
      ok("the verdict from a link is brought on screen, says where it came from, and offers the next step", opened.kicker === "Opened from a link" && opened.onScreen && opened.next, JSON.stringify(opened));
      await page.setInputFiles("#file-verify", filePath);
      ok("supplying the right file turns it into PASS", await verdict(page, "PASS"));
      await page.setInputFiles("#file-verify", wrongPath);
      ok("supplying a wrong file turns it into CONTRADICTED", await verdict(page, "CONTRADICTED"));
      await page.goto(`${base}/#p=AAAA`);
      await page.reload();
      await ready(page);
      ok("a link that carries something else gives an error and no verdict", await page.evaluate(() => !document.getElementById("station-error").hidden && document.getElementById("result").hidden));
      ok("link flow: no errors in the console", errors.length === 0, errors.slice(0, 3).join(" | "));
      await context.close();
    }

    /* a proof pasted anywhere on the page */
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      await page.goto(`${base}/`);
      await ready(page);
      await page.evaluate((proofText) => {
        const data = new DataTransfer();
        data.setData("text/plain", proofText);
        document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, JSON.stringify(proof, null, 2));
      ok("a proof pasted anywhere on the page is taken and judged", await verdict(page, "INDETERMINATE"));
      await context.close();
    }

    /* a tampered picture must not look authoritative, and must not change a verdict */
    for (const [name, target, edit] of [
      ["a forged signature", FILES.attestation, (json) => { json.signature = json.signature.replace(/^./, (c) => (c === "A" ? "B" : "A")); }],
      ["an edited snapshot", FILES.manifest, (json) => { json.chambers[0].name = "IMPOSTOR"; }]
    ]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.route(`**/${INSTRUMENT}/data/${target}`, async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        edit(json);
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(json) });
      });
      const page = await context.newPage();
      await page.goto(`${base}/`);
      await ready(page);
      const seen = await page.evaluate(() => ({ mode: window.verifrax.mode(), look: window.verifrax.appearance(), badge: document.getElementById("mode-text").textContent, html: document.documentElement.dataset.mode }));
      ok(`with ${name}, the page declares its picture blocked`, seen.mode === BLOCKED && seen.html === BLOCKED && seen.badge === "BLOCKED");
      ok(`with ${name}, nothing is drawn with authority`, obeys(seen.look, BLOCKED, manifest.chambers.length), JSON.stringify(seen.look));
      await page.setInputFiles("#file-proof", proofPath);
      await page.setInputFiles("#file-verify", filePath);
      ok(`with ${name}, the verdict is still PASS`, await verdict(page, "PASS"));
      const blocked = await page.evaluate(() => window.verifrax.verdict());
      ok(`with ${name}, the verdict object is the one an untampered page gives`, reference !== null && same({ ...blocked, generated_at: "" }, { ...reference, generated_at: "" }));
      await context.close();
    }

    /* reduced motion: each verdict shows its states at once */
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
      const page = await context.newPage();
      await page.goto(`${base}/`);
      await ready(page);
      const pads = () => page.evaluate(() => window.verifrax.appearance().pads);
      await page.setInputFiles("#file-proof", proofPath);
      await verdict(page, "INDETERMINATE");
      ok("with reduced motion, the scene shows the states for a proof alone at once", same(await pads(), EXPECT.NO_FILE), JSON.stringify(await pads()));
      await page.setInputFiles("#file-verify", wrongPath);
      await verdict(page, "CONTRADICTED");
      ok("with reduced motion, the scene shows the states for a wrong file at once", same(await pads(), EXPECT.WRONG_FILE), JSON.stringify(await pads()));
      await page.setInputFiles("#file-verify", filePath);
      await verdict(page, "PASS");
      ok("with reduced motion, the scene shows the states for PASS at once", same(await pads(), EXPECT.PASS), JSON.stringify(await pads()));
      await context.close();
    }

    /* the built copy, the route pages, the 404 page */
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      const requests = [];
      await watch(page, errors, requests);
      await page.goto(`${base}/dist/`);
      await ready(page);
      await page.setInputFiles("#file-proof", proofPath);
      await page.setInputFiles("#file-verify", filePath);
      ok("the built copy under /dist/ is a working verifier", (await verdict(page, "PASS")) && (await page.evaluate(() => window.verifrax.renderer())) === "webgl" && errors.length === 0, errors.slice(0, 2).join(" | "));
      for (const route of ["spec", "check"]) {
        const response = await page.goto(`${base}/${route}/`);
        const seen = await page.evaluate(() => ({ id: (document.querySelector(".surface-id") || {}).textContent || "", styled: getComputedStyle(document.querySelector(".surface-title")).fontSize, home: [...document.querySelectorAll("a")].some((a) => a.getAttribute("href") === "/") }));
        ok(`/${route}/ is served, styled by the published shell, and leads back to the verifier`, response.status() === 200 && seen.id === `VERIFRAX / verify/${route}` && seen.styled === "40px" && seen.home, JSON.stringify(seen));
      }
      const schema = await page.goto(`${base}/${INSTRUMENT}/proof.schema.json`);
      ok("the format's schema is served from this host", schema.status() === 200 && (await schema.json()).title === "verifrax.proof.v1");
      const lost = await page.goto(`${base}/no-such-page`);
      ok("an unknown address gets the 404 page, with no instrument on it", lost.status() === 404 && (await page.evaluate(() => document.querySelector("h1").textContent.startsWith("404") && !document.getElementById("instrument"))));
      await context.close();
    }
  } finally {
    await browser.close();
  }

  /* without WebGL the same snapshot is drawn as a plan, and verifying is unaffected */
  const plain = await chromium.launch({ args: ["--disable-3d-apis", "--disable-gpu"] });
  try {
    const page = await (await plain.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await page.goto(`${base}/`);
    await ready(page);
    const seen = await page.evaluate(() => ({ renderer: window.verifrax.renderer(), census: window.verifrax.census() }));
    ok("without WebGL the page falls back to a plan view", seen.renderer === "plan", seen.renderer);
    const flat = await page.evaluate(() => {
      const plan = document.getElementById("plan");
      const cs = getComputedStyle(plan);
      const b = plan.getBoundingClientRect();
      const column = document.getElementById("instrument-in").getBoundingClientRect();
      const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
      return { position: cs.position, border: cs.borderTopWidth, radius: cs.borderTopLeftRadius, shadow: cs.boxShadow, box: [b.left, b.top, b.right, b.bottom].map(Math.round),
        column: Math.round(column.right), window: [innerWidth, innerHeight], canvasHidden: document.getElementById("stage").hidden, hit: Boolean(hit && hit.closest("#plan")) };
    });
    ok("without WebGL the plan takes the free part of the window, fixed and with no frame, and can be reached",
      flat.position === "fixed" && flat.border === "0px" && flat.radius === "0px" && flat.shadow === "none" && flat.canvasHidden && flat.hit &&
      flat.box[0] >= flat.column && flat.box[1] === 0 && Math.abs(flat.box[2] - flat.window[0]) <= 1 && Math.abs(flat.box[3] - flat.window[1]) <= 1, JSON.stringify(flat));
    ok("the plan view holds exactly what the snapshot lists", same(seen.census, census), JSON.stringify(seen.census));
    await page.setInputFiles("#file-proof", proofPath);
    await page.setInputFiles("#file-verify", filePath);
    ok("without WebGL, the proof with its file is still PASS", await verdict(page, "PASS"));
    ok("without WebGL, the plan shows the nine states for PASS", same(await page.evaluate(() => window.verifrax.appearance().pads), EXPECT.PASS));
  } finally {
    await plain.close();
    await rm(dir, { recursive: true, force: true });
  }
  void cfg;
}

/* ------------------------------------------------------------------ 6. a deployed host, byte for byte */

async function checkLive(origin, out) {
  section(`6. ${origin}, byte for byte against this checkout`);
  const files = (await walk(out)).filter((p) => p !== "CNAME");
  const targets = [["", "index.html"], ...files.map((p) => [p, p])];
  let different = [];
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    different = [];
    for (const [path, local] of targets) {
      let got = null;
      try {
        const response = await fetch(`${origin}/${path}`, { cache: "no-store" });
        if (response.ok) got = sha256(Buffer.from(await response.arrayBuffer()));
        else got = `HTTP ${response.status}`;
      } catch (error) { got = String(error && error.message ? error.message : error); }
      if (got !== sha256(await readFile(join(out, local)))) different.push(`/${path} (${got.slice(0, 16)})`);
    }
    say(`attempt ${attempt}: ${targets.length - different.length} of ${targets.length} identical`);
    if (different.length === 0) break;
    await sleep(20000);
  }
  ok(`${origin} serves every published file exactly as this checkout holds it`, different.length === 0, different.slice(0, 6).join(" "));
  return different.length === 0;
}

/* ------------------------------------------------------------------ run */

const vendored = await checkVendored();
await checkLibrary();
const gate = await checkGate();
const page = await checkPage(vendored);

let server = null;
try {
  let base = "";
  if (liveOrigin) {
    if (await checkLive(liveOrigin, page.out)) base = liveOrigin;
  } else if (!flags.has("--no-browser")) {
    const local = await serve(page.out);
    server = local.server;
    base = local.url;
  }
  if (base && !flags.has("--no-browser")) {
    let playwright = null;
    try {
      playwright = createRequire(join(root, "package.json"))("playwright");
    } catch {
      playwright = null;
    }
    if (playwright) {
      /* A browser step that cannot be carried out stops the run. It is a failure like any other, and the ones found before it are still reported. */
      try {
        await checkBrowser(playwright, { ...gate, library: vendored.library, cfg: page.cfg, base });
      } catch (error) {
        ok("the browser run finishes", false, String(error && error.message ? error.message : error).split("\n")[0]);
      }
    } else if (flags.has("--require-browser")) ok("Playwright is installed for the browser checks", false, "npm install --no-save playwright && npx playwright install chromium");
    else notes.push("Browser checks SKIPPED: Playwright is not installed. Install it and rerun, or CI will run them.");
  }
} finally {
  if (server) server.close();
  await rm(page.out, { recursive: true, force: true });
}

process.stdout.write("\n");
for (const note of notes) process.stdout.write(`NOTE  ${note}\n`);
if (failures.length) {
  for (const failure of failures) process.stdout.write(`FAIL  ${failure}\n`);
  process.stdout.write(`\n${failures.length} failed, ${passed} passed\n`);
  process.exit(1);
}
process.stdout.write(`all ${passed} checks passed\n`);
