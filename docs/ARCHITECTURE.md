# Tonnage — Architecture

Status: v0.1 (2026-11-01). Companion to `docs/PRD.md`. Where this document and the PRD disagree, the PRD states *what* and this document states *how*; fix the inconsistency in a PR rather than guessing.

## 1. System shape

Tonnage is a static single-page PWA with no backend. The whole product is three layers that depend strictly downward:

```
apps/web          UI shell: workbench, tables, live panel, sketches, PDF/XLSX, persistence, PWA
      │
      ▼
packages/core     @oet/tonnage-core — the kernel. Pure TypeScript, zero runtime dependencies.
      │           Primitives, expressions, datasets, materials, buckets, allowance, builders,
      │           snapshots, packages, migrations, diff. Deterministic. Runs in Node and browser.
      ▼
datasets/         Versioned JSON datasets + built-in parts + presets, vendored from oet-datasets
                  (git subtree or release tarball; never edited in place here).
```

Rules of the shape:

- `packages/core` never imports from `apps/web`, the DOM, IndexedDB, or any UI library.
- `apps/web` never computes a weight itself. If a number is shown on screen, it came out of `core`.
- `datasets/` is read-only input to `core`. User overrides live in the project/library store, layered on top at runtime.
- A CLI (`packages/core/bin/tonnage-cli`) evaluates a project or package headlessly and prints the five weights and BOM — this is how `reference-cases/` run in CI.

## 2. Monorepo layout

```
oet-tonnage/
├─ apps/web/                  React 19 + TypeScript + Vite PWA (ADR-0003 in DECISIONS.md)
│  ├─ src/
│  │  ├─ app/                 routing, shell, theme, settings
│  │  ├─ workbench/           three-pane layout, project tree, tabs, live panel
│  │  ├─ tables/              editable grid component (keyboard, paste, validation)
│  │  ├─ builders/            UI for Elements/Nozzles/Supports/... tabs (thin over core builders)
│  │  ├─ parts/               custom-part authoring UI, profile editor, preview
│  │  ├─ sketch/              SVG sketch renderer (consumes core bodyLayout)
│  │  ├─ reports/             PDF and XLSX generation, CSV export
│  │  ├─ store/               IndexedDB (Dexie or idb), FS Access linking, backups, migrations glue
│  │  ├─ packages/            import/export .tonnage.zip UI, diff view
│  │  └─ sample/              seeded sample project + tour
│  ├─ public/                 manifest, icons, no external assets
│  └─ e2e/                    Playwright tests
├─ packages/core/             @oet/tonnage-core
│  ├─ src/
│  │  ├─ geometry/            primitive formulas (plate, annulus, cylinder, cone, sphere zone, torus, revolve, extrude, partial volumes)
│  │  ├─ expr/                tiny expression language: tokenizer, parser, evaluator, printer
│  │  ├─ datasets/            typed loaders, override layering, provenance access
│  │  ├─ materials/           family/spec/form resolution, form-defaults, equivalents
│  │  ├─ model/               schema types (zod), ids, versioning, migrations
│  │  ├─ buckets/             category → rule matrix → five weights; displacement; test water
│  │  ├─ allowance/           maturity × category matrix
│  │  ├─ builders/            vessel, exchanger, tank, templates → line items + primitives
│  │  ├─ parts/               parametric parts, lookup tables, library scopes, packs
│  │  ├─ evaluate/            the one entry point: evaluateEquipment(), evaluateProject()
│  │  ├─ outputs/             BOM sections, MTO groupings, basis strings, cost
│  │  ├─ snapshots/           issue revision, canonical JSON + SHA-256 content hash, verify
│  │  ├─ package/             .tonnage.zip read/write (JSON + assets), self-containment, project-scoped import, diff
│  │  └─ units/               SI storage, display conversion, rounding table
│  ├─ bin/tonnage-cli.ts
│  └─ test/                   unit + fixture tests (vitest)
├─ datasets/                  vendored from oet-datasets (see docs/DATASETS.md)
├─ reference-cases/           hand-checked worked examples run by CI (see docs/TESTING.md)
├─ docs/                      PRD, this file, DATA-MODEL, KERNEL, DATASETS, TESTING, UI-DESIGN, ROADMAP, DECISIONS, AUTODRIVE
├─ prompts/                   Claude Code project instructions and kickoff prompts
├─ .claude/rules/             path-scoped rules loaded by every Claude Code cloud thread
├─ .github/                   CI, issue/PR templates
├─ CLAUDE.md
└─ package.json               pnpm workspace
```

## 3. The evaluation pipeline

One pure function turns a project document into everything the UI and reports need:

```
evaluateProject(project, { datasets, library, profile }) → ProjectResult
  for each equipment:
    1. resolve settings      (equipment overrides over project settings over app defaults)
    2. resolve materials     (item → equipment form-default → project form-default)
    3. run builders          (element stack → geometry; nozzles, supports, internals, piping,
                              platforms, insulation, attachments → LineItem[] with Primitive trees)
    4. expand parts          (library/custom parts: bind inputs, evaluate expressions, lookup tables)
    5. evaluate primitives   (each → finished kg, ordered kg where defined, area, volume, basis)
    6. bucket                (category + flags → rule matrix → 5 weights; liquids; test water; displacement)
    7. allowance             (maturity × category → % → modelled / allowance / total)
    8. outputs               (BOM sections, nozzle schedule, MTO groupings, cost, CG, bundle weight)
    9. diagnostics           (warnings: maturity mismatch, missing datasets, unresolved expressions)
```

- Every step is a pure function of its inputs. No step reads IndexedDB or the DOM.
- Contract: `docs/KERNEL.md` §16 (ADR-0018). Builders are registered by section (`DEFAULT_BUILDERS`); a section with rows and no builder yet is reported, never silently skipped.
- `ProjectResult` is fully serialisable; snapshots store it alongside resolved inputs.
- The UI re-runs `evaluateProject` on the newest document after each edit: an edit after a quiet spell is evaluated at once, in the committing task, and edits within ≈50 ms of the last run coalesce into one trailing run (ADR-0109), so the live panel never blanks between an edit and its result. Budgets: 300-line equipment < 50 ms (`packages/core/test/bench/evaluate-budget.test.ts`); the whole sample project < 50 ms (`apps/web/src/perf/evaluate-budget.test.ts`); interaction to live-panel update < 100 ms (`e2e/perf.spec.ts`).
- Builders are *templates over primitives*: a builder never computes a weight; it emits primitives with dimensions (or expressions) and category tags. A custom part can produce the identical primitive tree by hand.

## 4. Data flow and persistence

```
UI edit → in-memory ProjectDoc (immutable updates) → leading-edge throttle → core.evaluate → view
                                   │
                                   ├─ autosave → IndexedDB (projects, library, settings, backups)
                                   ├─ optional → linked local file (.tonnage.zip via FS Access API)
                                   └─ issue revision → Snapshot (immutable) stored with project
```

- IndexedDB stores (ADR-0028, database `tonnage` v1): `projects` (ProjectDoc by id; snapshots stay inside it), `backups` (newest 20 per project, at most one per 5 min), `meta` (last open project, persist requested, engineer profile, and one `projectFile:<id>` record per project: last export, import, reminder dismissal and the linked file handle, ADR-0031). The user library (ADR-0049) lives in `meta` too, one record per item under `library:<kind>:<identity>`, so no version bump was needed. Installed standard packs (ADR-0053) are `meta['pack:<id>']`, one version per pack id; user equipment templates (ADR-0095) are `meta['template:<id>']`; `settings` follows the same pattern unless an item needs an index.
- Autosave (`src/store/session.ts`): the first unsaved change is written ≤ 300 ms later, coalescing a burst of edits into one write; a document that fails `ProjectDocSchema` is never written. On start the last open project reopens.
- Every stored document carries `schemaVersion`; `core/model/migrations` upgrades on read. Migrations are append-only and tested against archived fixtures (`reference-cases/fixtures/vN/`).
- Package export composes a deterministic zip (KERNEL §18): `manifest.json`, `project.json` (an equipment package carries a trimmed project), `parts/*.json` (user-library parts used, pinned versions), `packs/*.json` (referenced packs), `datasets/overrides.json` (pack/library overrides of the rows used), `materials/specs.json` (library specs used), `assets/*` (reference images), optional `reports/*.pdf`.
- Package import: validate manifest and hashes → migrate → land custom data as *project-scoped* (never into the global library) → preserve UUIDs → merge-as-revision or add-as-copy when equipment ids collide.
- Package UI (`src/package/`, ADR-0031): the top-bar Package menu exports (whole project or chosen equipment, "strip cost data", sender profile) as a `.tonnage.zip` download, imports (preview of sender, contents, collisions and integrity, then open as a new project — keeping both or replacing when this browser already has it — or add to the open project as one undo step), and links the open project to a local file. The kernel writes `project.json` with sorted keys (ADR-0048), so an unchanged round trip reproduces the content hash.
- Revisions UI (`src/revisions/`, ADR-0033): the equipment header's Revisions button issues a revision through the kernel's `issueRevision` (an undo checkpoint: the history restarts so an issued snapshot cannot be undone), lists issued revisions with their content hash re-verified, prints a revision's PDF/XLSX from its snapshot (rev, date, prepared-by and hash of the snapshot), and compares any two of {issued revisions, working state} with `diffEquipmentResults`.
- Linked local file (`src/store/projectFiles.ts`, Chrome/Edge File System Access API): the handle is stored in `meta`; 1.5 s after the last change the whole project package is written there. After a restart the browser needs one click to allow writing again (a notice offers it). Firefox/Safari fall back to Export package.
- Export reminder: a notice when a project has not been exported (download or linked write), imported or the notice dismissed for 7 days. Multi-tab (`src/store/tabs.ts`): tabs announce their open project and saves on a `BroadcastChannel`; the same project in two tabs shows a warning, and a save from the other tab offers "Load their version" (last writer wins).

## 5. UI architecture (apps/web)

- **State**: one in-memory `ProjectDoc` per open project in a Zustand store (`src/store/project.ts`, ADR-0003); the evaluated `ProjectResult` is derived state (`src/store/evaluation.ts`). Undo/redo is a history of `ProjectDoc` versions that share unchanged branches (ADR-0028): 200 steps, edits to one field within 1 s are one step.
- **Workbench**: three panes with CSS grid; the right live panel is a container query driven component that becomes a drawer ≤1366 px. The centre tabs mount one editable table each.
- **Editable table** (`src/components/table/`, ADR-0030): a single reusable grid used by Nozzles, Elements, Internals, Piping, Platforms, Custom parts, Rate card, Datasets. Features: Tab/Enter/arrow navigation, type-ahead selects (NPS, class, spec), TSV paste from Excel with column mapping, row duplicate/move, per-cell validation message, "basis" hover for computed cells. This component is the keystone of the "parity with Excel" principle; build and test it once. Rows are controlled (`onChange(nextRows, change)`, one call per user action, so the store makes one undo step); number columns parse and display through core `units/`. `lab.html` renders it in isolation for e2e and screenshots. Omitting `onChange` makes a read-only grid (lists and diffs: no row actions, editing or paste; navigation, copy and basis tooltips stay).
- **Sketch** (`sketch/`, ADR-0032): consumes the kernel's `bodyLayout` (element outlines and elevations from the first tangent line, KERNEL §16.8), computed beside the evaluation rather than stored in `ProjectResult`, and renders it to scale as SVG; nozzle marks, supports, platforms and insulation extent join with their tabs. Hovering an element highlights its table row and the other way round (`hoveredRowId` in the UI store). The same SVG is meant to be embedded in the PDF.
- **Builder tabs** (`builders/`, ADR-0032): the quick-start dialog (a template picker over the registry in `templates/`, ADR-0081; `quickstart.ts` builds a complete vessel `Equipment` from ≤10 datasheet fields) and one module per tab that turns model rows into `EditableTable` columns (`elements.ts`); the tab component wires them to the store (one `onChange` → one undo step) and to the kernel's results for computed cells.
- **Reports** (`reports/`): PDF via jsPDF + jspdf-autotable + svg2pdf.js, XLSX by an in-house SpreadsheetML writer over fflate, CSV plain (ADR-0004). All render the kernel's report models (`equipmentReport`, `projectReport`, KERNEL §19, ADR-0029) built from `ProjectResult`; they format and round, never recompute. The top-bar Reports menu (`src/reports/ReportsMenu.tsx`) loads `src/reports/generate.ts` on first use and saves files through a blob URL; it reports from the evaluated document, so the file matches the numbers on screen. The app version in headers and footers comes from `apps/web/package.json` (`__APP_VERSION__`).
- **PWA**: Vite PWA plugin, precache everything, `registerType: 'prompt'` so updates show a banner and never force reload. No runtime fetch except the SW update check.
- **Theme**: CSS variables in `src/styles/tokens.css`, light default (`<html data-theme>`), dark first-class; the preference (`light` | `dark` | `system`, where `system` follows `prefers-color-scheme`) is toggled in the top bar, persisted by `src/store/ui.ts` and applied before first paint by `public/theme-init.js`. The visual **style** (`drafting` default | `instrument` | `workshop` | `professional`, ADR-0100, ADR-0113) is a second preference in the same store, applied as `<html data-style>` by the same script; tokens are keyed on both attributes, so the four styles are eight token sets (each style light and dark) plus a little style-scoped CSS, and no component branches on the style. Component styles are CSS Modules that use only the tokens.

## 6. Datasets at runtime

- Shipped datasets are imported as JSON modules, code-split per dataset (`apps/web/src/datasets/environment.ts`, ADR-0028): each `datasets/*.json` and `datasets/parts/*.json` is a lazy `chunk-ds-*` chunk loaded after first paint through `createDatasetRegistry` and precached for offline use. They count in the first-visit size budget (`scripts/size-budget.mjs`, ADR-0109: ≈ 100 kB gz in all, the largest 17 kB); loading per equipment family becomes required when one dataset passes 64 kB gz or all of them 256 kB gz, and the script fails then.
- `core/datasets` exposes typed accessors (DATASETS §3, ADR-0016): `pipe(nps, sched)`, `tube(od, bwg)`, `flange(catalogue, nps, cls, type)`, `bolting(nps, cls)`, `fitting(kind, nps, sched)`, `section(designation)`, `preset(group, key)`, and `rows('materials')` for `materials/`, which owns spec, alias and density resolution. Accessors return dimensions or catalogue masses; material density is applied by geometry, so `pipe` takes no material.
- Override layering: `builtin ← pack ← user library ← project-scoped ← item override`. Each resolved value carries its provenance (`{ layer, datasetVersion, rowId, source }`) which the BOM prints.
- Dataset versions and the catalogue chosen are recorded in every snapshot and PDF footer.

## 7. Security, privacy, offline

- Content-Security-Policy (set in `apps/web/vite.config.ts`, injected into the built `index.html`; the dev server runs without it): `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'`. No inline script or style anywhere. `frame-ancestors` cannot be set from a meta tag; the build emits `dist/_headers` with the same policy plus `frame-ancestors 'none'`, caching and hardening headers (ADR-0044). The e2e suite fails on any CSP violation or request to another origin.
- No analytics, no error reporting service, no fonts from CDNs (self-host a variable font, subset).
- Service worker precaches the app shell and datasets; works with no network after first load.
- Reference images embedded in packages are stored as blobs; the app never uploads anything anywhere.

## 8. Build, test, release

- Tooling: pnpm workspaces, TypeScript strict, Vite, vitest (core + web unit), Playwright (web e2e), eslint + prettier, changesets for versioning.
- CI (`.github/workflows/ci.yml`): install → typecheck → lint → unit tests → reference cases → build → e2e (Chromium) → size budget check. All must pass before merge.
- Deploy: static build of `apps/web` to `tonnage.openengtools.com` (Cloudflare Pages or equivalent static host; `.github/workflows/deploy.yml` on `v*` tags; the Pages project, DNS and secrets are configured outside this repo, ADR-0044). The version string from `package.json` is stamped into PDF headers and footers, package manifests and revision snapshots (not yet shown on a screen). Release steps: `docs/RELEASE.md` (ADR-0110).
- Datasets: `datasets/` is synchronised from `oet-datasets` releases by a script (`scripts/sync-datasets.mjs`) that records the upstream commit in `datasets/VERSION`.

## 9. Key decisions (see docs/DECISIONS.md for ADRs)

| ADR | Decision |
| --- | --- |
| 0001 | Pure TS kernel; no Pyodide |
| 0002 | pnpm workspace with `packages/core` and `apps/web` |
| 0003 | UI framework: React 19 + TypeScript + Vite + TanStack Table + Zustand (decided in M0, benchmark in `docs/adr/0003-grid-bench/`) |
| 0004 | Reports: PDF with jsPDF + jspdf-autotable + svg2pdf.js and a subset Inter TTF (Plex since ADR-0102); XLSX written in-house over fflate; CSV plain; generators lazy-loaded (measured sizes in DECISIONS) |
| 0005 | Schema validation with zod; UUID v7 ids; semver for parts and datasets |
| 0006 | Expression language grammar is fixed in docs/KERNEL.md; changes need an ADR |
| 0009 | M0 toolchain: pnpm 9 via `engines`, TypeScript 6.0, ESLint 10 + Prettier, Vitest 5, Playwright |
| 0010 | Schema v1: ids vs refs, `body.kind`, `tray-site` rule row, fractions, point-list params, `migrate()` result |
| 0011 | Expression semantics: `-2^2 = 4`, comparisons only in `if()` with 1e-9 tolerance, round half away from zero, depth 32, diagnostics + NaN, basis printer |
| 0012 | `units/`: exact conversion factors, default rounding steps PRD §20 leaves open, half-away rounding, locale-free display, strict input parsing |
| 0013 | `geometry/`: primitives take resolved numbers + density/dataset resolvers; exact B36.10M pipe kg/m; per-unit and × qty results |
| 0014 | `materials/`: families as dataset rows, specs layered builtin ← library ← project, alias/family/equivalent lookup, item → equipment → project form-default, unknown item spec warns and falls back |
| 0015 | `buckets/` + `allowance/`: PRD §6 default matrix, site-fitted mask, liquids and test water as `volume` line items, caller-supplied compartments, level-aware displacement, exchanger test water both sides |
| 0016 | `datasets/`: caller-supplied loaders, per-group natural keys with canonical labels, fixed layer order with sparse overrides, provenance + `used()` rows for snapshots |
| 0017 | `parts/`: tables drive inputs (entered > table > binding > default), label params verbatim except an `nps` naming inputs, failed expressions keep their text, layers builtin ← pack ← library ← project, pack tables replace part tables by name, missing pinned version → highest with a warning |
| 0018 | `evaluate/`: context once per project, builder registry by section with `evaluate.builder-missing`, volumes from the body builder, custom lumps per bucket, second pass for equipment-weight bindings, `EquipmentResult` gains optional `primitives` and `parts` |
| 0019 | `snapshots/` + `package/`: in-kernel SHA-256 over RFC 8785-style canonical JSON, cost excluded from snapshot hashes, deterministic zip with per-file hash manifest, library data travels and lands project-scoped, merge-as-revision / add-as-copy import, rev-label increment |
| 0020 | `geometry/heads`: exact offset-surface finished volume, KERNEL §2 blank approximations as options (thinning 10 %), Gauss–Legendre horizontal torispherical fill, whole-vessel compartment; no schema change |
| 0021 | `tonnage-cli` + reference-case harness: I/O only in `bin/`, material catalogue file until the `materials` dataset ships, bucket totals within tolerance, errors and unlisted warnings fail a case, strict `expected.json` |
| 0022 | Element-stack body, nozzle and insulation builders: heads as solid `volume` primitives with ordered blank volume, builder-supplied dataset provenance per primitive, bolting only with a blind, default flange catalogue `flange.texasflange`; optional `PrimitiveResult.orderedKg` |
| 0023 | Bolting from dimensions: `bolting.b165` stores stud/nut dimensions only; the nozzle builder makes studs and heavy hex nuts solid `volume` primitives of the bolting material (`studKg`/`nutKg` rows still read as fixed weights) |
| 0024 | Part primitive `qty` may be an expression over the part's inputs (counts such as anchor chairs, saddle ribs); schema v2 with a no-op v1 → v2 migration |
| 0025 | Built-in parts live in oet-datasets `parts/` (generated, rule values from `rules.supports`), vendored to `datasets/parts/` by `pnpm sync:datasets`, ids `builtin.<name>`; the CLI loads them as `env.parts.builtin` |
| 0026 | Material families and built-in specs from the vendored `materials` dataset when `env.materials` is omitted; head blank factors from `heads.blank` rows; `reference-cases/materials.json` removed |
| 0027 | Trays, packing, demister and platform builders in `DEFAULT_BUILDERS`; sized on `elementId` or the first shell; defaults: tray row `GENERIC`, demister pad 150 mm, platform clearance 50 mm beyond insulation, handrail on the outer arc |
| 0028 | Web store: Zustand `ProjectDoc` with a 200-step history of shared-structure documents (1 s per-field coalescing); IndexedDB via `idb` (`projects`, `backups`, `meta`), reads through `migrate()`, 300 ms coalesced autosave, invalid documents never written, backups ≥ 5 min apart × 20 per project, persist request on first save; datasets and built-in parts as lazy `chunk-ds-*` chunks; `evaluateProject` 50 ms after the last edit |
| 0029 | `outputs/`: report models (BOM sections, nozzle schedule, insulation rows, MTO family × form and spec × form × size with scrap, equipment/project reports, doc numbers, working-state content hash); no shape change |
| 0031 | Package UI: Package menu with export/import dialogs; import opens as new (keep both or replace with backup) or adds to the open project (merge/copy, one undo step); linked local file via File System Access (handle + per-project record in `meta`, 1.5 s debounced whole-project write, click-to-reconnect); 7-day export reminder; BroadcastChannel multi-tab warning |
| 0030 | EditableTable: controlled rows with one `onChange` per action, column helpers over core `units/`, Excel-style keyboard map, TSV paste with a remembered column mapping, component lab entry `lab.html` |
| 0033 | Revisions UI: Revisions button + dialog per equipment; issuing is an undo checkpoint; revision list re-verifies hashes; PDF/XLSX printed from the snapshot (its rev, date, prepared-by, hash); compare any two of {issued, working} with `diffEquipmentResults`; read-only `EditableTable` without `onChange` |
| 0048 | Package JSON files (all but the manifest) written with sorted keys in `buildPackage`, so the content hash does not depend on key order; supersedes the app's schema-order export (ADR-0031) |
| 0049 | User library: items in `meta` under `library:<kind>:<identity>` (no DB bump), `library()` service + `useLibraryStore`, `withLibrary` layers parts/specs/overrides onto the vendored environment and re-evaluates on change, pickers list every scope, Library dialog (built-in / library / project, promote, remove = reset to built-in, export/import library file), danger-zone reset library |
| 0050 | Part authoring UI (`apps/web/src/parts/`): the draft is a kernel `Part` edited in a code-split full-screen dialog with its own undo; per-row weights, test harness and preview from the kernel's `evaluatePart` (KERNEL §16.11, shares `evaluatePrimitive` with `evaluateEquipment`); saves to `scoped.parts` or through a registered library sink; parts authored in mm/kg                                                               |
| 0051 | Lookup tables: one CSV reader in the kernel (`lookupTableFromCsv`/`lookupTableToCsv`, KERNEL §15.7) for the editor and packs; `LookupTablesEditor` on EditableTable (stable row ids via WeakMap, try-a-key via `lookupTableRow`); "Edit lookup tables…" in the Library dialog saves to the library or the project (a built-in becomes a shadowing copy) |
| 0053 | Standard packs: `meta['pack:<id>']` one installed version per id, `packService()` + `usePacksStore`, `withLibrary(…, packs)` → `env.packs`, Standard packs dialog (install file / Use per project = `scoped.packs` / remove), packages install the packs they carry, optional `Pack.license` |
| 0054 | reactor-internals from a UI-authored package: Library part rows on the Internals tab (Part, Inputs, Count = qty, EL, element), `tonnage-cli ref <case> --package <zip>`, paste dialog mounted inside a modal `<dialog>`, acceptance e2e |
| 0055 | `exchanger/`: TEMA letters and names, `temaConfig` (tubesheet count/type, floating head cover, backing ring, expansion joint, longitudinal baffle, kettle, OTL key per rear head), `temaDefaultStack` (channels/shell covers as `spool`, kettle cone + enlarged shell), body-builder TEMA checks, `exchangerOtl` from `preset.otl-clearance`; no shape change |
| 0064 | Kettle reboiler template: third quick-start kind (K stack with kettle ID and shell length, shell-side liquid at the weir), `vesselCompartment` `bottom: 'flat'` with the closed-form `horizontalFrustumVolumeM3` for a horizontal kettle shell side, bundle level band = the port shell, "Apply TEMA defaults" sized from the whole shell side; no shape change |
| 0066 | Tank builder in `evaluate/tank/` (one file per area, pending areas as `evaluate.builder-missing`): shell courses as solid `volume` plate lines with plate count ceil(π·Dm/plateLength) and ordered weight, tank compartment = inside-diameter cylinder to the top of the shell; no shape change |
| 0068 | Tank section grids (square, centred, full chords, one `section` primitive per chord length, ≤ 1000 members) and section arrays (given length, else geometry length); `sectionId` = `section.*` designation; bottom stiffeners over the inside diameter as a `welded-external` line; no shape change |
| 0069 | Tank curb angle and wind girders (`evaluate/tank/girders.ts`): `section` primitive rings of L = π·OD of the course they sit on (ID + 2t), built-up girder primitives copied onto the line, `welded-external`; entered sizes only (no sourced default table); no shape change |
| 0074 | IS 803 defaults: a wind girder with no section or built-up parts gets the lightest Table 7 angle girder (C/D) meeting Z = 0.059·D²·H (`rules.tank`, `preset.wind-girder`), missing section rows warned not guessed; `tankDefaultCurbAngle` helper for the Tank tab; no shape change |
| 0081 | Equipment template registry (`apps/web/src/templates/`): a template is a registered entry (kind + form + defaults) discovered by glob, so adding one edits no shared file; `QuickStartDialog` knows none; the Custom template (lump per bucket, maturity, notes) with a Lump weights tab in place of Elements for a custom body; stack, KO drum and filter housing as vessel presets (`builders/vesselPresets.ts`); no shape change |
| 0088 | Quick-thickness helper kernel (`helper/`): UG-27/UG-32/Appendix 1-1/1-4 published forms in the corroded condition, UG-16(b) 1.5 mm minimum, mill tolerance, plate-series round-up, S typed or linearly interpolated from `stress.*` rows via the resolver; writes the existing `ThicknessHelperRecord`; no shape change |
| 0095 | User equipment templates: `meta['template:<id>']` (own service, no DB bump), a template = the equipment minus service, unit/area, PDS/P&ID refs and doc no. plus the project-scoped parts and specs it uses; "Save as template" in the equipment header, one "My templates" registry entry (fresh ids, tag, project scope merged in one undo step); packages do not carry templates; no shape change |
