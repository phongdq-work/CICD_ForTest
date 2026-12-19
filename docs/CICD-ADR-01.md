# CICD-ADR-01 — Architecture & Security Model Reference (v0.1)

This file is the repository-local reference summary of the approved G1/G2 baseline for `CICD` under Governance R1.1.

## Effective Option 1 Operating Posture
1. **Architecture:** Option A (GitHub-hosted read-only CI for `F02` + lightweight read-only queue/reconcile `F05`; zero persistent self-hosted runner; zero external frameworks/databases).
2. **Script Runtime:** Node.js ESM (`.mjs`, zero external npm dependencies).
3. **Preflight Dispositions (`E1–E3`):**
   - `E1` (`HOLD`): Repository governance relies on manual L1 gates when server-side branch protection is unavailable.
   - `E2` (`PO_CONFIRMED`): GitHub Billing spending limit verified at `$0` with available Free Actions allowance.
   - `E3` (`HOLD`): Shared identity without server-side branch/workflow lock.
4. **Resulting Gate Boundary:** `F03` (`integration` auto-merge) and `F04` (`main` auto-promote) remain **`HOLD / OFF`**; RM/PO manual L1 merge under R1.1 remains authoritative.
5. **Module Dependency Direction:** Thin workflows → `orchestrator/contracts.*` & `orchestrator/gate.*` → `orchestrator/queue.*` (read-only) → GitHub API. No cycles; no secret/credential leakage; no `pull_request_target` checkout; immutable SHA pinning for any future Actions.
