/*
 * VERIFRAX verify: the instrument on verify.verifrax.net.
 *
 * This surface verifies. It never creates, signs, stores or sends a proof. The file a visitor
 * supplies is hashed on the device and goes nowhere: the page's own policy forbids connections
 * to any other origin, and nothing here issues a request that carries visitor input.
 *
 * Order of work on load:
 *   1. the controls work at once (a verdict needs no 3D and no network)
 *   2. the projection gate checks the vendored, signed snapshot
 *   3. the scene is built from that snapshot and lit only as far as the gate allows
 *
 * The scene is the page's space, not a picture on it: one canvas fixed to the window with no frame,
 * drawn by the module the front door at www.verifrax.net/next uses, and the page floats in it. This
 * file tells the scene which part of the window the page leaves free, so that the world is centred there.
 *
 * The proof library, the gate, the layout and the scene are byte-identical copies of the tested
 * modules in Verifrax/VERIFRAX-WWW. VENDORED.json pins each one by SHA-256.
 */

import * as Proof from "./assets/proof.js";
import { evaluateGate, FULL, SAFE, BLOCKED } from "./assets/gate.js";
import { layout, expectedCensus, RADII } from "./assets/layout.js";

export const VERSION = "1.0.0";
/* SHA-256 of ./assets/proof.js, the code that decides every verdict. The check script fails when this drifts. */
export const LIBRARY_SHA256 = "f1198fd2525a7ebdf8df5a0f1366fccc21dedd5e57ab744aec7aee6136627ff1";
export const VERIFIER_VERSION = `${VERSION}+proof.${LIBRARY_SHA256.slice(0, 12)}`;

const HERE = new URL("./", import.meta.url);
const DATA_BASE = new URL("data/", HERE).href;
const ASSET_BASE = HERE.href;
const ISSUERS_URL = new URL("issuers.json", HERE).href;
const HOST = location.hostname;
const LIVE = /(^|\.)verifrax\.net$/i.test(HOST) || HOST === "localhost" || HOST === "127.0.0.1";
const PUBLIC_BASE = LIVE ? `${location.origin}${location.pathname}` : "https://verify.verifrax.net/";
const PROOF_LIMIT = 65536;
/*
 * Where a request for the paid layers goes. What follows the "#" is read by that page on the visitor's
 * device and is never sent to a server. This page stores nothing and sends nothing about a check.
 */
const INTAKE = "https://apply.verifrax.net/";
const PILOT_URL = `${INTAKE}#demo=pilot&layer=verification-platform&from=verify.verifrax.net`;
const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const wide = () => typeof matchMedia === "function" && matchMedia("(min-width: 900px)").matches;

const $ = (id) => document.getElementById(id);

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const state = {
  gate: null, manifest: null, renderer: "none", rendererNote: "", issuers: [],
  proof: null, sha256: null, file: null, result: null, verdict: null, busy: false, testing: false
};

const nullView = {
  plan: null, focus() {}, setInsets() {}, setMode() {}, setScan() {}, resetJourney() {}, select() {},
  playJourney(stages) { (stages || []).forEach((s, i) => litStage(i, s.id, s.state)); },
  census: () => ({}), appearance: () => ({ mode: state.gate ? state.gate.mode : "pending", pads: [] })
};
let view = nullView;

/* ---------- small helpers ---------- */

const short = (hex) => (hex && hex.length > 20 ? `${hex.slice(0, 10)}…${hex.slice(-6)}` : hex || "");
const fmtTime = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : `${d.toISOString().replace("T", " ").replace(/\.\d+Z$/, "")} UTC`;
};
function fmtBytes(n) {
  if (!Number.isFinite(n)) return "";
  if (n < 1024) return `${n} byte${n === 1 ? "" : "s"}`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

async function copyText(text, button) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const area = h("textarea", { class: "visually-hidden", readonly: true });
    area.value = text;
    document.body.append(area);
    area.select();
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
  }
  if (button) {
    const label = button.dataset.label || button.textContent;
    button.dataset.label = label;
    button.textContent = ok ? "Copied" : "Copy failed";
    setTimeout(() => { button.textContent = label; }, 1600);
  }
  return ok;
}
const copyButton = (label, getText, id) =>
  h("button", { class: "btn small ghost", type: "button", id, onclick: (event) => copyText(getText(), event.currentTarget) }, label);

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function explain(error) {
  const code = error && error.message ? error.message : String(error);
  const known = {
    E_NO_WEBCRYPTO: "This browser provides no cryptography here. Open the page over https in a current browser.",
    E_SHARE_TOO_LARGE: "That link does not carry a readable proof.",
    E_PROOF_TOO_LARGE: "That is too large to be a proof.",
    E_NOT_AN_OBJECT: "That is not a proof object."
  };
  if (known[code]) return known[code];
  if (error instanceof SyntaxError) return "That is not a proof object: it is not valid JSON.";
  return `Not completed: ${code}`;
}
function showError(text) {
  const el = $("station-error");
  el.textContent = text;
  el.hidden = !text;
}
/* Hashing progress: a line of text where the file is named, and a bar along the card's edge. Neither moves the page. */
function progress(fraction) {
  const bar = $("progress-bar");
  bar.hidden = fraction === null;
  if (fraction === null) return;
  bar.style.width = `${Math.round(fraction * 100)}%`;
  hold($("have-file"), "no", `Hashing on this device · ${Math.round(fraction * 100)}%`);
}
function hold(line, have, text) {
  line.dataset.have = have;
  line.textContent = text;
  line.title = text;
}

/*
 * What the check holds so far, stated in words, so that nothing has to be guessed.
 * Exactly one control is marked as the next step: the proof while there is none, then the file.
 */
function showHave() {
  const fileLine = $("have-file");
  const proofLine = $("have-proof");
  if (state.proof) {
    const a = state.proof.artifact;
    hold(proofLine, "yes", a && typeof a.sha256 === "string"
      ? `Proof held · names ${typeof a.name === "string" && a.name ? a.name : "a file"} · ${short(a.sha256)}`
      : "Proof held · not readable as verifrax.proof.v1");
  } else hold(proofLine, "no", "No proof.");
  if (state.file) hold(fileLine, "yes", `File held · ${short(state.sha256)} · ${fmtBytes(state.file.bytes)} · ${state.file.name || "unnamed"}`);
  else hold(fileLine, "no", "No file.");
  const next = state.proof ? "pick-file" : "pick-proof";
  for (const id of ["pick-proof", "pick-file"]) {
    $(id).classList.toggle("primary", id === next);
    $(id).classList.toggle("ghost", id !== next);
  }
}

/* ---------- verify ---------- */

async function proofDigest(proof) {
  return Proof.sha256Hex(Proof.utf8(Proof.canonical(proof)));
}

/*
 * The verdict in this repository's published contract: nine keys, the same as public/verdict.json.
 *   law_ref        the published format the proof was judged against
 *   proof_ref      SHA-256 of the proof under check, in canonical form
 *   state_ref      "none": a seal consults no world state
 *   execution_ref  "none": a seal claims no governed execution
 */
async function verdictObject(proof, result, supplied) {
  const contradictions = [];
  if (result.verdict === "CONTRADICTED" && result.artifact) {
    contradictions.push(`artifact.sha256: the proof states ${result.artifact.sha256}; the supplied file hashes to ${supplied}`);
  }
  return {
    law_ref: Proof.SCHEMA,
    state_ref: "none",
    proof_ref: `sha256:${await proofDigest(proof)}`,
    execution_ref: "none",
    verifier_version: VERIFIER_VERSION,
    verdict: result.verdict,
    reason_codes: result.reason_codes.slice(),
    contradictions,
    generated_at: new Date().toISOString().replace(/\.\d+Z$/, "Z")
  };
}

let run = 0;
async function verifyNow(context = {}) {
  if (!state.proof) return;
  const mine = ++run;
  const proof = state.proof;
  const supplied = state.sha256;
  const result = await Proof.verify(proof, { sha256: supplied, issuers: state.issuers });
  const verdict = await verdictObject(proof, result, supplied);
  if (mine !== run) return;
  state.result = result;
  state.verdict = verdict;
  renderResult(result, verdict, context);
}

function clearResult() {
  run += 1;
  state.result = null;
  state.verdict = null;
  state.testing = false;
  $("result").hidden = true;
  $("result").replaceChildren();
  delete $("result").dataset.verdict;
  $("result-empty").hidden = false;
  delete $("instrument").dataset.checked;
  view.resetJourney();
  view.focus("overview");
  syncInsets();
}

let proofTimer = 0;
let pasted = false;
function proofTyped() {
  clearTimeout(proofTimer);
  proofTimer = setTimeout(() => {
    const text = $("proof-in").value.trim();
    const reveal = pasted;
    pasted = false;
    showError("");
    if (!text) {
      state.proof = null;
      showHave();
      clearResult();
      return;
    }
    try {
      state.proof = Proof.parseProof(text);
      showHave();
      verifyNow({ kicker: "Checked on this device", stay: !reveal });
    } catch (error) {
      state.proof = null;
      showHave();
      clearResult();
      showError(explain(error));
    }
  }, 280);
}

function takeProof(proof, kicker) {
  state.proof = proof;
  $("proof-in").value = JSON.stringify(proof, null, 2);
  showHave();
  return verifyNow({ kicker });
}

async function proofFromFile(file) {
  showError("");
  try {
    if (file.size > PROOF_LIMIT) throw new Error("E_PROOF_TOO_LARGE");
    await takeProof(Proof.parseProof(await file.text()), "Checked on this device");
  } catch (error) {
    showError(explain(error));
  }
}

async function fileToCheck(file) {
  if (state.busy) return;
  state.busy = true;
  showError("");
  let hashed = false;
  try {
    view.setScan(0);
    progress(0);
    const sha = await Proof.sha256File(file, (fraction) => {
      progress(fraction);
      view.setScan(fraction);
    });
    state.sha256 = sha;
    state.file = { name: file.name, bytes: file.size };
    hashed = true;
  } catch (error) {
    showError(explain(error));
  } finally {
    state.busy = false;
    progress(null);
    view.setScan(null);
    showHave();
  }
  if (hashed && state.proof) await verifyNow({ kicker: "Checked on this device" });
}

/* Read a small .json file as a proof. Returns null when it is not one. */
async function asProof(file) {
  if (file.size > PROOF_LIMIT || !/\.json$/i.test(file.name)) return null;
  try {
    const candidate = Proof.parseProof(await file.text());
    return candidate.schema === Proof.SCHEMA ? candidate : null;
  } catch {
    return null;
  }
}

/* Dropped files sort themselves: a file that reads as a proof is the proof, any other file is the file to check. */
async function dropped(files) {
  showError("");
  let artifact = null;
  let proof = null;
  for (const file of files) {
    const candidate = proof ? null : await asProof(file);
    if (candidate) proof = candidate;
    else if (!artifact) artifact = file;
  }
  if (proof) await takeProof(proof, "Checked on this device");
  if (artifact) await fileToCheck(artifact);
}

async function runTest(kind) {
  if (!state.proof) return;
  let proof = state.proof;
  let sha = state.sha256;
  let note = "";
  if (kind === "alter") {
    proof = JSON.parse(JSON.stringify(state.proof));
    const last = proof.artifact.sha256.slice(-1);
    proof.artifact.sha256 = proof.artifact.sha256.slice(0, -1) + (last === "0" ? "1" : "0");
    note = "Negative test: one character of the proof was changed.";
  } else if (kind === "wrong") {
    sha = await Proof.sha256Hex(crypto.getRandomValues(new Uint8Array(32)));
    note = "Negative test: checked against a different file.";
  } else {
    sha = null;
    note = "Negative test: checked with no file.";
  }
  const result = await Proof.verify(proof, { sha256: sha, issuers: state.issuers });
  renderResult(result, null, { kicker: "Test result", test: note });
}

const VERDICTS = {
  PASS: ["Genuine.", "This is the exact file that was sealed, and the seal is intact."],
  INDETERMINATE: ["Seal intact, file not checked.", "Supply the file to complete the check."],
  CONTRADICTED: ["Wrong file.", "The seal is intact, but it was made for a different file."],
  FAIL: ["Not genuine.", "The proof was altered, is malformed, or was not signed by the key it names."]
};
const STATE_WORD = { proven: "PROVEN", self: "SELF-DECLARED", none: "NOT CLAIMED", failed: "FAILED" };
const CHECK_TEXT = {
  shape: "The object follows the format",
  key_id: "The key identifier is the SHA-256 of the public key",
  signature: "The signature is valid for this content and this key",
  artifact: "The supplied file hashes to the value the proof states"
};

function litStage(index, id) {
  const row = document.querySelector(`#stages li[data-id="${id}"]`);
  if (row) row.classList.add("lit");
}

/*
 * Bring the verdict into view only when it is not already there, and never while a proof is being typed.
 * On a wide screen the verdict moves to the top of its column and the world is beside it. On a narrow one
 * the gap that the world shows through moves to the top, with the verdict directly under it.
 */
function reveal() {
  const verdictBox = $("result").firstElementChild;
  if (!verdictBox) return;
  const target = wide() ? verdictBox : $("window");
  const top = target.getBoundingClientRect().top;
  const pinned = Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  const inPlace = wide() ? top >= pinned && top <= innerHeight * 0.55 : Math.abs(top - pinned) <= 24;
  if (!inPlace) target.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });
}

/*
 * Which part of the window the page leaves free. The scene centres the world there and keeps its labels there.
 * Wide: everything to the right of the column. Narrow: the gap between the action and the verdict, wherever
 * scrolling has put it, never less than a usable strip.
 */
function freeArea() {
  if (wide()) {
    const column = $("instrument-in").getBoundingClientRect();
    return { top: 0, bottom: 0, left: Math.round(Math.min(column.right + 20, innerWidth * 0.62)), right: 0 };
  }
  const gap = $("window").getBoundingClientRect();
  const least = Math.min(150, innerHeight);
  const top = Math.round(Math.max(0, Math.min(gap.top, innerHeight - least)));
  const bottom = Math.round(Math.max(0, Math.min(innerHeight - gap.bottom, innerHeight - top - least)));
  return { top, bottom, left: 0, right: 0 };
}
function syncInsets(immediate) {
  const free = freeArea();
  view.setInsets(free, { immediate: Boolean(immediate) });
  /* On a narrow screen the gap can scroll out of sight. Then the page covers the world, and the world's labels are put away. */
  const gap = $("window").getBoundingClientRect();
  const open = wide() || Math.min(innerHeight, gap.bottom) - Math.max(0, gap.top) >= 48;
  $("labels").dataset.covered = String(!open);
  const plan = $("plan");
  if (!plan.hidden) {
    plan.style.top = `${free.top}px`;
    plan.style.bottom = `${free.bottom}px`;
    plan.style.left = `${free.left}px`;
  }
}

function renderResult(result, verdict, context = {}) {
  const box = $("result");
  let [headline, line] = VERDICTS[result.verdict] || ["", ""];
  if (result.reason_codes.includes("ALGORITHM_UNAVAILABLE_HERE")) {
    headline = "Cannot be checked here.";
    line = "This browser cannot check this kind of signature. Use a current browser.";
  }
  const needsFile = !context.test && result.verdict === "INDETERMINATE" && result.reason_codes.includes("ARTIFACT_NOT_SUPPLIED")
    && !result.reason_codes.includes("ALGORITHM_UNAVAILABLE_HERE");
  const facts = h("dl", { class: "facts" });
  const fact = (term, ...value) => facts.append(h("dt", {}, term), h("dd", {}, ...value));
  if (result.artifact) {
    const a = result.artifact;
    const what = [a.name || null, Number.isFinite(a.bytes) ? fmtBytes(a.bytes) : null].filter(Boolean).join(" · ");
    if (what) fact("Sealed", what);
    fact("SHA-256", h("span", { class: "mono", title: a.sha256 }, short(a.sha256)));
    fact("When", fmtTime(result.claim.created_at), " (the signer's clock)");
    if (result.claim.note) fact("Note", result.claim.note);
    fact(result.verdict === "FAIL" ? "Names key" : "Signed by", h("span", { class: "mono", title: result.signer.key_id }, `key ${short(result.signer.key_id)}`),
      result.signer.recognised ? ` · ${result.signer.name || "recognised issuer"}` : " · self-declared");
  }

  const stages = h("ol", { class: "stages", id: "stages" }, result.stages.map((s) =>
    h("li", { "data-state": s.state, "data-id": s.id },
      h("span", { class: "dot", "aria-hidden": "true" }),
      h("span", {}, h("b", {}, s.id.toUpperCase()), h("span", { class: "state" }, STATE_WORD[s.state] || "")),
      h("span", { class: "text" }, s.text))));

  const checks = h("ul", { class: "checks", id: "checks" }, result.checks.map((c) =>
    h("li", { "data-status": c.status, "data-check": c.id }, CHECK_TEXT[c.id] || c.id, c.detail ? h("small", {}, c.detail) : null)));

  const actions = h("div", { class: "actions" });
  const tests = h("div", { class: "tests" });
  if (state.proof && verdict && !context.test) {
    const verdictText = `${JSON.stringify(verdict, null, 2)}\n`;
    let link = "";
    try { link = `${PUBLIC_BASE}#p=${Proof.encodeShare(state.proof)}`; } catch { link = ""; }
    if (link) {
      const linkButton = copyButton("Copy link to this check", () => link, "copy-link");
      linkButton.dataset.link = link;
      actions.append(linkButton);
    }
    actions.append(copyButton("Copy verdict", () => verdictText, "copy-verdict"));
    actions.append(h("button", { class: "btn small ghost", type: "button", id: "download-verdict", onclick: () => download("verdict.json", verdictText) }, "Download verdict"));
    tests.append(h("p", {}, "Negative tests"), h("div", { class: "actions" },
      h("button", { class: "btn small ghost", type: "button", "data-test": "alter", onclick: () => runTest("alter") }, "Alter the proof"),
      h("button", { class: "btn small ghost", type: "button", "data-test": "wrong", onclick: () => runTest("wrong") }, "Use a wrong file"),
      state.sha256 ? h("button", { class: "btn small ghost", type: "button", "data-test": "nofile", onclick: () => runTest("nofile") }, "Remove the file") : null));
  }

  box.replaceChildren(...[
    h("div", { class: "verdict", "data-verdict": result.verdict },
      h("p", { class: "verdict-kicker" }, context.kicker || "Verdict"),
      h("p", { class: "verdict-word", id: "verdict-word" }, result.verdict),
      h("p", { class: "verdict-line" }, h("strong", {}, headline), " ", line),
      /* The next step sits with the sentence that asks for it. It is the same control as "Choose file" above. */
      needsFile ? h("label", { class: "btn small primary verdict-next", for: "file-verify", id: "verdict-next" }, "Choose file") : null),
    context.test ? h("p", { class: "test-note" }, context.test, " ",
      h("button", { class: "btn small ghost", type: "button", id: "undo-test", onclick: () => verifyNow({ kicker: "Checked on this device", stay: true }) }, "Undo the test")) : null,
    result.artifact && result.verdict === "FAIL" ? h("p", { class: "fine" }, "Below is what the proof states. None of it can be relied on.") : null,
    result.artifact ? facts : null,
    stages,
    h("details", {}, h("summary", {}, "Checks performed"), checks,
      result.reason_codes.length ? h("p", { class: "fine" }, "Reason codes: ", h("span", { class: "mono" }, result.reason_codes.join(", "))) : null),
    actions.childNodes.length ? actions : null,
    tests.childNodes.length ? tests : null,
    verdict && !context.test ? h("details", {}, h("summary", {}, "Verdict object"), h("pre", { class: "code", id: "verdict-json" }, JSON.stringify(verdict, null, 2))) : null,
    state.proof && !context.test ? h("details", {}, h("summary", {}, "Proof object"), h("pre", { class: "code", id: "proof-json" }, JSON.stringify(state.proof, null, 2))) : null,
    /* The paid first step is named once, last, and only under a verdict the visitor asked for and that passed. */
    result.verdict === "PASS" && !context.test ? h("p", { class: "fine next-step", id: "next-step" },
      "Checking a proof is free and stays free. To have your own software or AI agent leave proofs like this one, start with a pilot. ",
      h("a", { href: PILOT_URL, id: "ask-pilot" }, "Ask for a pilot")) : null
  ].filter(Boolean));
  $("result-empty").hidden = true;
  box.hidden = false;
  box.dataset.verdict = result.verdict;
  $("instrument").dataset.checked = "";
  state.testing = Boolean(context.test);
  view.focus("journey");
  view.playJourney(result.stages);
  syncInsets();
  if (!context.stay) reveal();
}

/* ---------- inspector: what a thing in the scene is. Adjacent surfaces are named, not described. ---------- */

const KIND = { chamber: "Chamber", repository: "Repository", front_gate: "Front gate", host: "Host", stage: "Journey stage", core: "Core" };
function showInspector(item) {
  const box = $("inspector");
  if (!item) {
    box.hidden = true;
    return;
  }
  $("inspector-kind").textContent = KIND[item.kind] || item.kind;
  $("inspector-name").textContent = item.name;
  let text = "";
  if (item.kind === "stage") {
    const now = state.result && state.result.stages.find((s) => s.id === item.id);
    text = `${item.role}.${item.mapsTo ? ` Mapped to ${item.mapsTo}.` : ""} ${now ? `This check: ${STATE_WORD[now.state].toLowerCase()}. ${now.text}` : "No check has run."}`;
    text = text.charAt(0).toUpperCase() + text.slice(1);
  } else if (item.kind === "host" && item.name === "verify.verifrax.net") text = "This surface.";
  else if (item.kind === "core") text = "The picture is derived from the accepted core. It is never the source of it.";
  else text = "Adjacent in the system map.";
  $("inspector-text").textContent = text;
  $("inspector-actions").replaceChildren(...(item.url && text !== "This surface." ? [h("a", { href: item.url, target: "_blank", rel: "noopener" }, "Open")] : []));
  box.hidden = false;
}

/* ---------- the gate on this page's own picture ---------- */

const MODE_LABEL = { [FULL]: "FULL PROJECTION", [SAFE]: "SAFE PROJECTION", [BLOCKED]: "BLOCKED" };
const MODE_SUMMARY = {
  [FULL]: "Every check passed. The projection is drawn at full authority.",
  [SAFE]: "The signed snapshot is intact, but not everything it attests could be confirmed here. Authority is visibly reduced: no beams, dim caps, an open core.",
  [BLOCKED]: "The signed snapshot is missing, altered, or not signed by the pinned key. Only bare structure is drawn."
};
function renderGate() {
  const gate = state.gate;
  document.documentElement.dataset.mode = gate.mode;
  $("mode").dataset.mode = gate.mode;
  $("mode-text").textContent = MODE_LABEL[gate.mode] || "BLOCKED";
  $("mode").setAttribute("aria-label", `Projection status: ${(MODE_LABEL[gate.mode] || "BLOCKED").toLowerCase()}. Open the projection check.`);
  $("gate-summary").textContent = MODE_SUMMARY[gate.mode] || MODE_SUMMARY[BLOCKED];
  $("gate-checks").replaceChildren(...gate.checks.map((c) =>
    h("li", { "data-status": c.status, "data-check": c.id }, c.text, c.detail ? h("small", {}, c.detail) : null)));
  $("key-fingerprint").textContent = gate.keyFingerprint || "unreadable";
  const manifest = gate.documents && gate.documents.manifest;
  $("snapshot-line").textContent = manifest
    ? `Snapshot: ${manifest.projection_id || gate.projectionId || "unnamed"}, generated ${manifest.generated_at || "at an unstated time"}. It is a copy and can be older than the system it depicts.`
    : "Snapshot: unreadable.";
}

/* ---------- plan view: the same layout, drawn flat, when WebGL is not available ---------- */

function createPlan({ container, manifest, mode, onPick }) {
  const plan = layout(manifest);
  const NS = "http://www.w3.org/2000/svg";
  const s = (tag, attrs, ...kids) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  };
  const svg = s("svg", { viewBox: "-20.5 -20.5 41 41", role: "group", "aria-label": "Plan view of the VERIFRAX system" });
  for (const radius of Object.values(RADII)) svg.append(s("circle", { class: "p-ring", cx: 0, cy: 0, r: radius }));
  for (const rail of plan.rails) svg.append(s("line", { class: "p-rail", "data-kind": "rail", x1: rail.from.x, y1: rail.from.z, x2: rail.to.x, y2: rail.to.z }));
  const shapes = [];
  const pads = [];
  const add = (item, shape) => {
    shape.setAttribute("data-kind", item.kind);
    shape.setAttribute("tabindex", "0");
    shape.setAttribute("role", "button");
    shape.setAttribute("aria-label", item.name);
    const pick = () => { api.select(item); onPick(item); };
    shape.addEventListener("click", pick);
    shape.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(); } });
    shapes.push({ item, shape });
    svg.append(shape);
  };
  for (const r of plan.repositories) {
    if (r.kind === "front_gate") {
      add(r, s("rect", { class: "p-unit", x: r.x - 2.2, y: r.z - 0.35, width: 4.4, height: 0.7 }));
      svg.append(s("text", { x: r.x, y: r.z + 1.5 }, `${r.name} · FRONT GATE`));
    } else add(r, s("rect", { class: "p-unit p-small", x: r.x - 0.24, y: r.z - 0.24, width: 0.48, height: 0.48 }));
  }
  for (const x of plan.hosts) add(x, s("circle", { class: "p-unit p-small", cx: x.x, cy: x.z, r: 0.42 }));
  for (const c of plan.chambers) {
    add(c, s("circle", { class: "p-unit", cx: c.x, cy: c.z, r: 1 }));
    svg.append(s("text", { x: c.x, y: c.z - 1.35 }, c.name));
  }
  add(plan.core, s("circle", { class: "p-unit", cx: 0, cy: 0, r: 1.5 }));
  for (const st of plan.stages) {
    const shape = s("circle", { class: "p-stage", cx: st.x, cy: st.z, r: 0.5, "data-state": "idle" });
    add(st, shape);
    pads.push({ item: st, shape });
  }
  container.replaceChildren(h("p", { class: "plan-caption" }, "PLAN VIEW · THIS BROWSER PROVIDED NO WEBGL FOR THE 3D SCENE"), svg);
  container.dataset.mode = mode;
  container.hidden = false;
  const api = {
    plan,
    focus() {}, setScan() {}, setInsets() {},
    setMode(next) { container.dataset.mode = next; },
    select(item) { for (const entry of shapes) entry.shape.classList.toggle("sel", Boolean(item) && entry.item === item); },
    resetJourney() { for (const pad of pads) pad.shape.setAttribute("data-state", "idle"); },
    playJourney(stages) {
      const byId = new Map((stages || []).map((x) => [x.id, x.state]));
      pads.forEach((pad, i) => {
        const st = byId.get(pad.item.id) || "none";
        pad.shape.setAttribute("data-state", st);
        litStage(i, pad.item.id, st);
      });
    },
    census() {
      const counts = {};
      for (const el of svg.querySelectorAll("[data-kind]")) counts[el.getAttribute("data-kind")] = (counts[el.getAttribute("data-kind")] || 0) + 1;
      return counts;
    },
    appearance: () => ({ mode: container.dataset.mode, renderer: "plan", pads: pads.map((pad) => pad.shape.getAttribute("data-state")) })
  };
  return api;
}

/* ---------- boot ---------- */

async function readBytes(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

const typing = (target) => target instanceof HTMLElement && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable);

function wire() {
  $("file-verify").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (file) fileToCheck(file);
  });
  $("file-proof").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (file) proofFromFile(file);
  });
  $("proof-in").addEventListener("paste", () => { pasted = true; });
  $("proof-in").addEventListener("input", proofTyped);
  $("inspector-close").addEventListener("click", () => { showInspector(null); view.select(null); });
  $("mode").addEventListener("click", () => {
    $("audit").open = true;
    $("audit").scrollIntoView({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
  });

  /* The page scrolls over the world, so the wheel belongs to the page. Hold Ctrl or Command to zoom the scene. */
  document.addEventListener("wheel", (event) => { if (event.target === $("stage") && !event.ctrlKey && !event.metaKey) event.stopPropagation(); }, { capture: true });

  /* The free part of the window moves when the window is resized, when the page scrolls on a narrow screen, and when a block opens. */
  let pending = 0;
  const follow = () => { if (!pending) pending = requestAnimationFrame(() => { pending = 0; syncInsets(true); }); };
  window.addEventListener("resize", follow);
  window.addEventListener("scroll", () => { if (!wide()) follow(); }, { passive: true });
  for (const id of ["paste", "audit"]) $(id).addEventListener("toggle", follow);

  let dragDepth = 0;
  window.addEventListener("dragenter", (event) => { event.preventDefault(); dragDepth += 1; document.body.classList.add("dragging"); });
  window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove("dragging"); });
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("dragging");
    const files = event.dataTransfer && event.dataTransfer.files ? [...event.dataTransfer.files] : [];
    if (files.length) dropped(files);
  });
  /* A proof pasted anywhere on the page is taken, unless the visitor is typing into a field. */
  window.addEventListener("paste", (event) => {
    if (typing(event.target)) return;
    const text = event.clipboardData ? event.clipboardData.getData("text/plain").trim() : "";
    if (!text) return;
    showError("");
    try {
      takeProof(Proof.parseProof(text), "Checked on this device");
    } catch (error) {
      showError(explain(error));
    }
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("inspector").hidden) { showInspector(null); view.select(null); }
  });
  window.addEventListener("hashchange", readSharedProof);
}

function readSharedProof() {
  const match = /[#&]p=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (!match) return;
  showError("");
  try {
    takeProof(Proof.decodeShare(match[1]), "Opened from a link");
  } catch (error) {
    showError(explain(error));
  }
}

async function boot() {
  wire();
  showHave();
  readSharedProof();
  document.documentElement.dataset.controls = "ready";

  let gate;
  try {
    gate = await evaluateGate({ readBytes, dataBase: DATA_BASE, assetBase: ASSET_BASE });
  } catch (error) {
    gate = {
      mode: BLOCKED, failed: [], documents: null, keyFingerprint: null, projectionId: "unknown",
      checks: [{ id: "gate", level: "integrity", status: "fail", text: "The projection gate could not run.", detail: explain(error) }]
    };
  }
  state.gate = gate;
  renderGate();

  try {
    const response = await fetch(ISSUERS_URL, { cache: "no-cache" });
    const listed = response.ok ? await response.json() : null;
    if (listed && Array.isArray(listed.issuers) && listed.issuers.length) {
      state.issuers = listed.issuers;
      if (state.proof && !state.testing) await verifyNow({ kicker: "Checked on this device", stay: true });
    }
  } catch { /* nobody is recognised, which is the honest default */ }

  const manifest = gate.documents && gate.documents.manifest;
  if (manifest && Array.isArray(manifest.chambers)) {
    state.manifest = manifest;
    const options = { canvas: $("stage"), labelLayer: $("labels"), manifest, mode: gate.mode, reducedMotion, onPick: showInspector, onStage: litStage };
    try {
      const { createScene } = await import("./assets/scene.js");
      view = createScene(options);
      state.renderer = "webgl";
    } catch (error) {
      $("stage").hidden = true;
      $("labels").replaceChildren();
      view = createPlan({ container: $("plan"), manifest, mode: gate.mode, onPick: showInspector });
      state.renderer = "plan";
      state.rendererNote = error && error.message ? error.message : String(error);
    }
    if (state.result) {
      view.focus("journey", { immediate: true });
      view.playJourney(state.result.stages, { instant: true });
    }
    syncInsets(true);
  } else {
    $("stage").hidden = true;
    $("plan").replaceChildren(h("p", { class: "plan-caption" }, "NO PROJECTION DATA COULD BE READ, SO NOTHING IS DRAWN. VERIFICATION IS UNAFFECTED."));
    $("plan").hidden = false;
    syncInsets(true);
  }
  document.documentElement.dataset.renderer = state.renderer;
  document.documentElement.dataset.ready = "true";
}

/* Read-only window into the page for checks, agents and the curious. */
window.verifrax = Object.freeze({
  role: "verify",
  version: VERSION,
  verifierVersion: VERIFIER_VERSION,
  schema: Proof.SCHEMA,
  mode: () => (state.gate ? state.gate.mode : "pending"),
  gate: () => (state.gate ? state.gate.checks.map((c) => ({ ...c })) : []),
  renderer: () => state.renderer,
  rendererNote: () => state.rendererNote,
  census: () => view.census(),
  expected: () => (state.manifest ? expectedCensus(state.manifest) : null),
  appearance: () => view.appearance(),
  held: () => ({ proof: Boolean(state.proof), file: state.file ? { ...state.file, sha256: state.sha256 } : null }),
  result: () => (state.result ? JSON.parse(JSON.stringify(state.result)) : null),
  verdict: () => (state.verdict ? JSON.parse(JSON.stringify(state.verdict)) : null),
  verify: Proof.verify
});

boot();
