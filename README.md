# CICD — Controlled CI/CD & Lightweight Queue Tooling (v1.0)

Public snapshot of controlled CI/CD and read-only queue/reconciliation tooling under **Governance R1.1 EFFECTIVE (NO POLICY DELTA)**.

## Approved Scope (Option 1)
- **Runtime & Language:** **Node.js ESM (`.mjs`, zero external npm dependencies)** — uses built-in `fetch`, `node:test`, `node:crypto`, `node:fs`.
- **Active Implementation Scope:**
  - `CICD-T01`: Preflight E1/E2/E3 & Controlled Bootstrap.
  - `CICD-F02`: Read-only PR CI & test feedback (no merge/promote, no secrets).
  - `CICD-F05`: Read-only derived queue & active-window reconciliation.
- **Explicitly `HOLD / OFF` (Manual L1 RM/PO Merge Retained under R1.1):**
  - `CICD-F03` (automated `integration` merge) and `CICD-F04` (automated `main` promotion) remain **`OFF`**.

## Non-Negotiable Boundaries
- **Target Repo Isolation:** Zero cross-repo mutations or production deployments to external target repositories.
- **No Paid AI/API:** `OPENAI_API_KEY` remains unset; zero paid API fallback.
- **No Unattended Automation:** Human PO manual activation required for every AI role; read-only CI workflow only.

## Architecture Reference
- See `docs/CICD-ADR-01.md` and `docs/dev-self-review.md` for architecture boundaries and self-review checklist.
