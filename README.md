<!-- 檔案用途：英文公開產品與貢獻入口。所在層：根文件。主要關聯：README.zh-TW.md、CONTRIBUTING.md、AGENTS.md、TECHNICAL.md。 -->
# Dance Stamp

**English** · [繁體中文](README.zh-TW.md) · [Contributing](CONTRIBUTING.md) · [Good First Issues](https://github.com/sunpochin/dance-stamp/issues?q=is%3Aopen+is%3Aissue+label%3A%22good+first+issue%22)

[![CI](https://github.com/sunpochin/dance-stamp/actions/workflows/harness-ci.yml/badge.svg?branch=main&event=push)](https://github.com/sunpochin/dance-stamp/actions/workflows/harness-ci.yml?query=branch%3Amain)
[![App lines coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fsunpochin%2Fdance-stamp%2Fcodex%2Fcoverage-badges%2Flines.json)](https://github.com/sunpochin/dance-stamp/tree/codex/coverage-badges#readme)
[![App functions coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fsunpochin%2Fdance-stamp%2Fcodex%2Fcoverage-badges%2Ffunctions.json)](https://github.com/sunpochin/dance-stamp/tree/codex/coverage-badges#readme)
[![App branches coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fsunpochin%2Fdance-stamp%2Fcodex%2Fcoverage-badges%2Fbranches.json)](https://github.com/sunpochin/dance-stamp/tree/codex/coverage-badges#readme)
[![Stage: Desktop Web preview](https://img.shields.io/badge/stage-desktop_Web_preview-orange)](docs/WEB_PREVIEW.md)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm_Noncommercial_1.0.0-blue)](LICENSE)

Coverage reflects the latest **successful full measurement on `main`** across all `web/*.js` files (unit, VM, and isolated Chromium flows); click any badge to inspect its source commit and CI report. Instrumented test coverage does **not** certify real-device iOS/Safari hardware or subjective audio/video quality.

**Turn dance class videos into local-first practice notes you can mark, loop, compare side-by-side, and export as a single VS video — completely free, noncommercial, and source-available.**

<p align="center">
  <img src="assets/dance-stamp-demo.gif" alt="Dance Stamp Desktop Web preview side-by-side comparison demo using two 100% synthetic 120 BPM clips" width="840" />
</p>
<p align="center">
  <sub>Real Desktop Web preview loaded with two 100% synthetic 120 BPM clips (teacher <code>0.000s</code>, practice <code>+0.600s</code> offset aligned and mirrored in-canvas — zero real people or class footage). <a href="assets/desktop-preview.png">View full alignment &amp; VS preview screenshot</a>.</sub>
</p>

> **Current Stage (Desktop Web Preview)**: The current preview exposes side-by-side selection, start/end alignment, synchronized preview, and single VS video export for two recorded clips (`#10` / `#11`). In comparison mode, live camera recording, notes UI, and general library/JSON backup controls are temporarily hidden while preserving existing local data (notes and JSON backup/import can be opened from **準備練舞**). Desktop Web ships first; mobile/iOS and full P0 real-device acceptance remain tracked separately ([Web Preview Guide](docs/WEB_PREVIEW.md), [Acceptance Plan](docs/ACCEPTANCE.md)).

## What It Does

1. **Practice & Compare Side-by-Side**: Pick a teacher demo and your own practice take, mark start/end frames, adjust speed (`0.5x`, `0.75x`, `1x`), mirror, fine-tune millisecond offset, and export a single combined VS video with reference audio (MP4 or browser-dependent WebM fallback; the Safari-compatible export path currently requests WebM).
2. **Prepare to Practice (Local v1 Entry)**: Open **準備練舞** from the home page to save a full target range and your own 8-count starter separately, walk through single-step readiness checklists (`home`, `out`, `venue`), play once without counting watching as practice, and manually log your own follow-along check-in or skip self-rating. Reminders stay manual (copy-ready text for iPhone Reminders). General JSON backup/import controls are accessible via this mode's data management panel; see [Practice Sessions Guide](docs/PRACTICE_SESSIONS.md#首版操作與驗證2026-11-05) for scope and unverified mobile/human boundaries.
3. **8-Count Beat Grid & Standalone Metronome (Module / Deferred UI)**: Map source video timestamps to 8-counts ([`web/beats.js`](web/beats.js)), estimate tempo or tap-tempo ([`web/tempo.js`](web/tempo.js)), and practice with an audio-clock metronome ([`web/metronome.js`](web/metronome.js)). In comparison mode, the deferred practice panel (A–B loop and 8-count beat-grid controls) is hidden until opened from **準備練舞**.
4. **Deterministic In-Browser Audio Sync DSP (Unintegrated Module)**: Pure Web Audio/FFT onset-envelope cross-correlation with fail-closed confidence guards (`ρ_max`, PSR, peak ratio) so low-confidence clips never silently overwrite manual alignment ([`web/audio-sync-dsp.js`](web/audio-sync-dsp.js) is currently an offline-tested DSP module not yet wired into `web/main.js` / the preview UI).
5. **Local-First Privacy**: Videos, camera streams, and notes stay on your device by default — zero paid APIs, zero subscriptions, zero ads, and no automatic uploads. Optional Google Drive continuation/share-link engineering candidates exist (`docs/CLOUD_SYNC_SHARING.md`), requiring your own OAuth client and still awaiting real-device cloud verification.

<p align="center">
  <img src="assets/hero-local-dsp-flow.svg" alt="Dance Stamp local-first architecture: two local videos currently align via manual side-by-side sync and export as a single VS video (MP4 or WebM), while the offline-tested 8 kHz onset DSP module and fail-closed NCC guard are prepared for planned UI integration" width="100%" />
</p>

## Quick Start (Bun `1.4.4`)

All tools, skills, and tests live inside this repository — no external checkouts or API keys required.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run hooks:install   # installs local pre-push / staged-safety git hooks
bun run check           # harness, public-safety scan, unit tests, tsc checkJs, Biome lint, build
bun run dev             # starts local preview at http://127.0.0.1:4174/
```

- `bun run build` outputs the static bundle under `dist/web/` (a local source build, not a release).
- `bun run package:web` creates a standalone checksummed desktop candidate package (see [START_HERE.md](START_HERE.md), [Release Docs](docs/RELEASE.md), [v0.1.0](https://github.com/sunpochin/dance-stamp/releases/tag/v0.1.0), and [Hosted Preview Evidence](docs/evidence/issue-15-hosted-preview.md)).
- `bun run test:coverage` generates unit coverage (`coverage/lcov.info`); `bun run test:coverage:app` runs full-app instrumented coverage across `web/*.js` using local FFmpeg & Chrome (see [Unit Coverage](docs/evidence/issue-99-unit-coverage.md) and [App Coverage](docs/evidence/issue-103-app-coverage.md)).

## Contributing & Good First Issues

External contributions are very welcome! You do **not** need an iPhone, OAuth credentials, or private dance videos to contribute — many core modules are pure JavaScript with JSDoc TypeScript checking and fast offline unit tests:

- [`web/tempo.js`](web/tempo.js) — envelope tempo estimation & tap-tempo math
- [`web/beats.js`](web/beats.js) — 8-count beat grid math & Web Audio count-in scheduler
- [`web/timeline.js`](web/timeline.js) — comparison timeline math & capture frame budgets
- [`web/audio-sync-dsp.js`](web/audio-sync-dsp.js) — deterministic 8 kHz onset DSP & NCC alignment
- [`web/metronome.js`](web/metronome.js) — standalone metronome UI & keyboard accessibility

👉 Start with **[CONTRIBUTING.md](CONTRIBUTING.md)** and browse curated **[Good First Issues](https://github.com/sunpochin/dance-stamp/issues?q=is%3Aopen+is%3Aissue+label%3A%22good+first+issue%22)** or **[Help Wanted Issues](https://github.com/sunpochin/dance-stamp/issues?q=is%3Aopen+is%3Aissue+label%3A%22help+wanted%22)**.

> **Privacy rule**: Never upload private class videos, real personal names, emails, or credentials to issues, PRs, or tests. Always use synthetic clips/fixtures (`scripts/check-public.ts` runs pattern-based checks on Git-tracked files in CI, not issue/PR attachments, and cannot verify that media clips are synthetic or catch every personal name—review all files and attachments manually before uploading).

## Documentation Map

Note: Most detailed internal design specs are maintained in Traditional Chinese alongside bilingual summaries.

| Document | What It Covers |
| --- | --- |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 10-minute setup, architecture rules, AI disclosure policy, and starter issues |
| [AGENTS.md](AGENTS.md) & [HARNESS.md](docs/ai/HARNESS.md) | Repository invariants, safety boundaries, and harness checks |
| [ARCHITECTURE.md](ARCHITECTURE.md) & [ADRs](docs/adr/README.md) | Live 5-layer architecture map (`<= 16 KiB`), invariants, and architecture decisions (`bun run state`) |
| [TECHNICAL.md](TECHNICAL.md) | Read-only historical chronicle (2026-10 to 2027-01) and rejected alternatives |
| [docs/PRODUCT_PLAN.md](docs/PRODUCT_PLAN.md) | Target users, P0 scope, and practice workflows |
| [docs/RECORD_COMPARE.md](docs/RECORD_COMPARE.md) | Recording, sync, audio, and VS export specifications (G1–G7) |
| [docs/DATA_FORMAT.md](docs/DATA_FORMAT.md) | Local storage schema, backup/restore, and media relinking |
| [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) | Real-device, offline, and media acceptance matrix |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Dependencies, milestones, and release gates |
| [docs/LICENSING_AND_COST.md](docs/LICENSING_AND_COST.md) | Noncommercial policy, GPLv3 history, and zero-cost invariants |
| [docs/SOURCES.md](docs/SOURCES.md) | Technical references and unverified claims |
| [CHANGELOG.md](CHANGELOG.md) | Release notes and change history |

## License

This repository uses **[PolyForm Noncommercial 1.0.0](LICENSE)** (with imported harness and third-party licenses listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

It is **source-available**, not OSI-approved open source: you may use, modify, and share the code for noncommercial purposes under the license terms. Rights previously granted under GPLv3 are not retroactively revoked. Third-party dependencies, videos, and music retain their own licenses. See [Licensing & Cost](docs/LICENSING_AND_COST.md) for details.
