# Source

- Repo: https://github.com/pbakaus/impeccable
- Path: `.claude/skills/impeccable/` only (not `.claude/agents/`, not `.claude/settings.json`, not other tools' folders)
- Commit: `d41d9860b0094dcb68030657da63461212835aaa` (main); skill version 4.9.2, engine 0.1.25
- Fetched: 2026-11-18
- License: Apache-2.0

## Local changes

- None to content. `scripts/impeccable` kept executable (`chmod +x`, mode 100755 upstream). Nothing was run.

## dev-hub usage notes

- Hooks intentionally not installed: dev-hub's own gate calls the detector. Do not run `/impeccable hooks on`.
- Live mode must stay off: `IMPECCABLE_LIVE_COPY_AGENT=off`. (That variable name does not appear in the vendored files; it is presumably read by the engine binary.)
- Use the calm commands for this dense tool UI (audit, critique, polish, layout, typeset, clarify, distill, harden, quieter, ...). Skip `bolder`, `delight`, `overdrive`.
- `scripts/impeccable` is a launcher that, on first run, downloads a platform engine binary from `https://github.com/pbakaus/impeccable/releases/download` (override: `IMPECCABLE_DOWNLOAD_BASE`) into a cache, verifying its sha256 against `scripts/engine-checksums.txt`; or set `IMPECCABLE_BIN` to a preinstalled binary.

## Subagent dependency

`SKILL.md` frontmatter and description do not reference the `.claude/agents/impeccable-*` subagents. The reference playbooks do: `reference/new-work.md`, `animate.md` and others tell the agent to spawn the shipped `impeccable-finish-reviewer`, `impeccable-motion-reviewer`, `impeccable-documenter`, `impeccable-asset-producer`, `impeccable-manual-edit-applier`. Those are not vendored. The fallback (`reference/degraded/*.md`, run inline) is described as only for a harness "with no subagent capability at all", and Claude Code has subagents, so these spawns will fail on new-work / animate / document flows. The playbook does allow a "failed-and-replaced" review disclosed at finish. Use `reference/degraded/<role>.md` inline when a spawn fails.
