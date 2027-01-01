<!-- 檔案用途：記錄來源與授權範圍；所在層：根目錄；主要關聯：LICENSE、src/gate.ts、docs/agent-workflow.md。 -->
# Provenance

ReviewLatch was extracted and generalized from the maintainer's care-management project, licensed under MIT, copyright 2026 sunpochin.

The standalone policy model, read-only GitHub adapter, CLI, fixtures, and composite action were written for this repository. This repository begins with a clean history and contains no application code, database migrations, deployment identifiers, credentials, or real user fixtures. The MIT copyright notice is retained in `LICENSE`.

The project is independent of OpenAI, Anthropic, Google, and GitHub. Product names identify optional interoperability; they do not imply endorsement.

## Acknowledgments

ReviewLatch's machine-checked pure-core import boundary tests, executable README offline checks, and 30-second read-only self-audit ergonomics were inspired by Yingpeng He's [`antigravity-compaction-guard`](https://github.com/Riho-He/antigravity-compaction-guard) (MIT). No code, assets, or documentation text from `antigravity-compaction-guard` are included in this repository.

The two projects remain strictly separate: ReviewLatch is a vendor-neutral, strictly read-only PR delivery latch without host-specific plugins or session RPCs.
