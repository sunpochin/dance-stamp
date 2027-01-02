<!-- 檔案用途：人類與外部貢獻者快速上手指南（含反 AI slop 護欄）。所在層：根文件。主要關聯：README.md、README.zh-TW.md、AGENTS.md、TECHNICAL.md。 -->
# Contributing to Dance Stamp

歡迎來到 Dance Stamp！白話說，這是一個「幫舞者免費在本機比對練舞影片」的工具——**不需要付費 API、不需要雲端帳號，也不需要私人課程影片**就能在自己電腦上把數學、節拍器與自動對拍測試全部跑過一輪。

Thank you for helping improve Dance Stamp! Most core modules are pure JavaScript checked with TypeScript (`checkJs`), Biome, and offline Bun unit tests — no API keys, cloud accounts, or iOS hardware are required to contribute.

---

## 10-Minute Quick Start

1. Install [Bun](https://bun.sh/) matching `.bun-version` (`1.4.4`).
2. Fork and clone the repository, then run:
   ```sh
   bun install --frozen-lockfile --ignore-scripts
   bun run hooks:install
   bun run check
   ```
3. Start the local Desktop Web preview when working on UI (`http://127.0.0.1:4174/`):
   ```sh
   bun run dev
   ```

> **Note**: `bun run check` enforces the pinned Bun version in `.bun-version`, checks harness manifest hashes (`vendor/` is locked), scans all tracked files for leaked personal data (`scripts/check-public.ts`), runs all unit tests, runs `tsc` (`tsconfig.json` & `tsconfig.sw.json`), runs Biome lint (`--error-on-warnings`), and builds `dist/web/`. On a fresh checkout without `.cache/mediapipe/efficientdet-lite0.tflite`, `bun run check` (`tests/unit/releasePackage.test.ts` and `scripts/build-web.ts`) downloads the pinned MediaPipe person-detection model into `.cache/mediapipe/` (requires network access on first run).

---

## Core Invariants (Must Keep)

Before opening a PR, please check [AGENTS.md](AGENTS.md) and [docs/agents/workflow.md](docs/agents/workflow.md). In short:

1. **Synthetic Data & Privacy First**:
   - **Never** commit, attach, or reference private dance class videos, real personal names, non-example email addresses, phone numbers, personal home directory paths, or credentials.
   - `scripts/check-public.ts` automatically rejects non-example emails (only `@example.com`, `@example.org`, `@example.net`, `@localhost` are allowed), personal home paths, phone patterns, and secret patterns.
2. **Keep Pure Logic Offline & Deterministic**:
   - Modules like [`web/beats.js`](web/beats.js), [`web/tempo.js`](web/tempo.js), [`web/timeline.js`](web/timeline.js), [`web/audio-sync-dsp.js`](web/audio-sync-dsp.js), and [`web/library.js`](web/library.js) must remain zero-network, deterministic, and testable without DOM/hardware mocks where possible.
3. **Honest Verification (Do Not Overclaim)**:
   - Unit tests and headless Chromium checks do **not** prove iPhone Safari media capture or subjective audio/video quality. Use the PR template honestly and mark real-device checks as unverified when not run on hardware.
4. **Source-Available, Zero-Cost Policy**:
   - Contributions must be compatible with **PolyForm Noncommercial 1.0.0** ([LICENSE](LICENSE)) and must not introduce paid APIs, telemetry, subscriptions, or automatic cloud uploads.
5. **Conventions & Headers**:
   - New human-maintained source or doc files start with a short Traditional Chinese navigation header (`檔案用途：... 所在層：... 主要關聯：...`), and non-obvious implementation decisions use concise Traditional Chinese "why" comments.
   - Do **not** edit `vendor/` or `.github/workflows/harness-ci.yml` unless working on an explicit upstream sync issue (`scripts/check-harness.ts` verifies manifest SHA-256 hashes).

---

## AI-Assisted Contribution Policy

AI coding assistants are welcome as tools, **not** as drive-by PR generators:

- **Disclose AI assistance** in your PR description (and prefix AI-authored GitHub issues with `[AI: Vendor / Model]` per [docs/agents/workflow.md](docs/agents/workflow.md#issue-標題與開票-ai)).
- **Scope each PR to one agreed issue**. Unsolicited sweeping refactors, cosmetic typo-only PRs, or unrequested CI workflow rewrites will be closed.
- **Verify locally before pushing**: you must actually run `bun run check` and inspect `git diff` yourself.

---

## Great First Contributions (`good first issue`)

These self-contained issues run 100% offline with synthetic inputs:

- [#294](https://github.com/sunpochin/dance-stamp/issues/294) — `feat(tempo)`: add stale-tap reset window to `tapTempo` in [`web/tempo.js`](web/tempo.js)
- [#295](https://github.com/sunpochin/dance-stamp/issues/295) — `feat(beats)`: add `beatTimestampMs` inverse helper and 8-count label formatter in [`web/beats.js`](web/beats.js)
- [#296](https://github.com/sunpochin/dance-stamp/issues/296) — `feat(metronome)`: add keyboard shortcuts (`Space`, `T`, `ArrowUp`/`ArrowDown`) with accessibility tests in [`web/metronome.js`](web/metronome.js)
- [#297](https://github.com/sunpochin/dance-stamp/issues/297) — `test(audio-sync)`: expand synthetic DSP edge-case suite in [`web/audio-sync-dsp.js`](web/audio-sync-dsp.js)

Browse all open starter tasks: [Good First Issues](https://github.com/sunpochin/dance-stamp/issues?q=is%3Aopen+is%3Aissue+label%3A%22good+first+issue%22) · [Help Wanted](https://github.com/sunpochin/dance-stamp/issues?q=is%3Aopen+is%3Aissue+label%3A%22help+wanted%22).

For reporting bugs, please use the [Bug Report template](.github/ISSUE_TEMPLATE/bug-report.md) with synthetic clips only.

---

## Pull Request Checklist

- [ ] Branch created off an up-to-date `main` (`feature/*`, `fix/*`, `docs/*`, or `chore/*`).
- [ ] Linked to an existing issue (or a new scoped issue following [docs/agents/workflow.md](docs/agents/workflow.md)).
- [ ] Added/updated unit tests using purely synthetic data.
- [ ] Updated [ARCHITECTURE.md](ARCHITECTURE.md) / [docs/adr/](docs/adr/README.md) (or relevant domain spec) if changing architecture, formats, or public docs behavior (`TECHNICAL.md` is frozen as read-only history).
- [ ] Ran `bun run check` and `git diff --check` after your final edit with zero warnings/failures.
- [ ] Filled out [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md), including AI disclosure and unverified limits.
