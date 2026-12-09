# VERIFRAX-verify
Package: @verifrax/verifrax-verify

Tooling manifest only: not part of the 16 canonical published packages.


VERIFRAX-verify is the Verifrax public verification boundary: the public surface that verifies published Verifrax materials and exposes verifier-facing results without becoming authored protocol source, authority issuance, governed execution, proof publication, archive/reference, or intake.

## Proof artifacts

This repository is part of the VERIFRAX proof perimeter.

- **ARTIFACT-0006**
- **ARTIFACT-0005**
- **ARTIFACT-0004**
- **ARTIFACT-0003**
- **ARTIFACT-0002**
- **ARTIFACT-0001**

**Canonical public proof surface:** https://proof.verifrax.net  
**Canonical proof publication repository:** https://github.com/Verifrax/proof  
**Canonical evidence root:** https://github.com/Verifrax/VERIFRAX

## Terminal planes

- **[ANAGNORIUM](https://github.com/Verifrax/ANAGNORIUM)** — terminal recognition
- **[REGRESSORIUM](https://github.com/Verifrax/REGRESSORIUM)** — terminal recourse

## Status

* Surface class: public verification
* Repository class: verifier surface
* Public host ownership: `verify.verifrax.net`
* Package status: public verifier package surface
* Current repository posture: live public verification boundary
* License: Apache License Version 2.0

## Boundary

This repository owns public verification only.

It verifies published material against the Verifrax verification boundary.
It exposes verifier-facing outputs and verifier-surface logic.

It does not author normative source material.
It does not issue authority.
It does not execute governed actions.
It does not publish proof.
It does not serve as archive/reference.
It does not operate intake.
It does not replace adjacent sovereign boundaries.

## What it does

- verifies published Verifrax materials
- exposes public verifier-facing outputs
- preserves a bounded verification surface for readers and integrators
- keeps verification separate from authority, execution, and proof publication
- anchors verifier-surface role truth for adjacent repositories and hosts

## What it does not do

- not authored protocol source; that belongs to VERIFRAX
- not authority issuance; that belongs to AUCTORISEAL
- not governed execution; that belongs to CORPIFORM
- not proof publication; that belongs to proof
- not archive/reference; that belongs to SIGILLARIUM
- not intake; that belongs to apply
- not constitutional doctrine; that belongs to SYNTAGMARIUM
- not canonical world-state; that belongs to ORBISTIUM
- not reconciliation or repair; that belongs to CONSONORIUM
- not sovereign cognition; that belongs to TACHYRIUM

## Adjacent sovereign surfaces

- `VERIFRAX` — authored protocol and evidence-root boundary
- `proof` — proof publication
- `AUCTORISEAL` — authority issuance
- `CORPIFORM` — governed execution
- `SIGILLARIUM` — archive/reference
- `apply` — intake

VERIFRAX authors.
proof publishes.
VERIFRAX-verify verifies.

That separation must remain explicit.

## Public host ownership

This repository owns the public verifier host for:

* `https://verify.verifrax.net/`

That host must remain public verification only.

It must not become:

* authored protocol source
* authority issuance
* governed execution
* proof publication
* archive/reference
* intake flow
* docs mirror
* commercial landing

## Verifier instrument

`https://verify.verifrax.net/` carries a working verifier.

Input: a `verifrax.proof.v1` object and the file it names.
Output: one verdict (`PASS`, `FAIL`, `CONTRADICTED` or `INDETERMINATE`), the state of each of the nine journey stages, and a verdict object with the nine keys of `public/verdict.json`.

It verifies and does nothing else.

- It cannot create or sign a proof.
- The file is hashed on the device and is not uploaded.
- The page's policy allows connections to its own origin only.
- It stores nothing.
- The 3D picture is a derived projection drawn from a signed snapshot. It is not a truth source and no verdict depends on it.

The 3D world is the page's space, not a picture on it.

- One canvas is fixed to the window and fills it. Nothing frames it: no box, no border, no corner, no clip.
- It is the scene of the front door at `www.verifrax.net/next`: the same module, the same layout and the same signed snapshot, copied byte for byte.
- The page floats in it. On a wide screen the page is a column on the left and the world has the rest. On a narrow screen a gap between the action and the verdict lets the world through.
- At rest it shows the whole system. On a verdict it moves to the proof journey.
- Local justification for restyling the shared shell: `verify.css` sets the shell's width, type scale and background shade on this page so that the shell can sit inside the world. The shell's markup, words and order are unchanged, and no other page links this stylesheet.

Where it lives:

- `.surface/host/instrument.html`: markup of the instrument. Owned here.
- `assets/instrument/verify.js`, `verify.css`, `issuers.json`: the instrument. Owned here.
- `assets/instrument/assets/`, `vendor/`, `data/`, `proof.schema.json`: proof library, projection gate, layout, 3D scene, signed projection snapshot and format schema. Byte-identical copies from `Verifrax/VERIFRAX-WWW`, each pinned by SHA-256 in `assets/instrument/VENDORED.json`. They are changed upstream and copied again together with the pin list. They are not edited here.
- `.surface/vendor/scripts/project_host.py`: the vendored projector, extended locally with an `instrument` slot that `surface.host.json` fills. `scripts/sync-surface.sh` overwrites the projector, so the slot has to be carried over after a sync until `VERIFRAX-SURFACE` provides it. Surface validation fails if it is lost.

Routes:

- `/` verifier
- `/spec/` format reference
- `/check/` check route
- `/assets/instrument/proof.schema.json` format schema

Checks:

```sh
node scripts/check-instrument.mjs                                        # the browser part needs Playwright
node scripts/check-instrument.mjs --no-browser --upstream                # vendored copies against their source commit
node scripts/check-instrument.mjs --live https://verify.verifrax.net     # the deployed host against this checkout
```

`verify-instrument` runs the first two on every pull request. `pages-serve-guard` runs the third after every publication.

## Public surface

The public surface of this repository is its repository identity, README boundary, public verifier host surface, package surface, and verifier-facing materials carried by this repository.

Publication here is not authored source.
Publication here is not authority.
Publication here is not execution.
Publication here is not proof publication.
Publication here is not archive/reference.
Publication here is not intake.

## Package / host / repo truth

Repository truth for VERIFRAX-verify lives in this repository.

Host truth for this surface is `https://verify.verifrax.net/`.
Package truth for this verifier surface belongs here as well.
Host presentation, package distribution, and repository truth are related but not interchangeable.

## Verification meaning in-system

Verification in-system means the stack can point to VERIFRAX-verify and say that a bounded public verifier surface, verifier output, or verifier-access path belongs to this boundary.

Verification here verifies.
Verification here does not author.
Verification here does not issue authority.
Verification here does not execute.
Verification here does not publish proof.

That does not by itself mean:

- the verifier became authored protocol source
- the verifier issued authority
- the verifier executed a governed action
- the verifier published proof
- the verifier replaced archive/reference
- the verifier replaced intake
- the verifier replaced the evidence-root repository

## Proof versus verify

`proof` publishes proof.
`VERIFRAX-verify` verifies published proof.

Publication is not verification.
Verification is not publication.

## Not this

VERIFRAX-verify is not authored protocol source.
VERIFRAX-verify is not authority issuance.
VERIFRAX-verify is not governed execution.
VERIFRAX-verify is not proof publication.
VERIFRAX-verify is not archive/reference.
VERIFRAX-verify is not intake.

## License

Apache License Version 2.0
