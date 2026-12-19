# Dev Self-Review Checklist v0.1 (`CICD` Baseline)

Derived directly from `CICD-ADR-01` v0.1 Section 7.

## Mandatory Rule
- Read this approved checklist **before coding**.
- Before SA handoff, record **applicability (`PASS` / `N/A` with rationale)** and **exact `HEAD SHA` evidence** for every item below in the PR description.
- **Missing any applicable `PASS` → STOP (no SA handoff).**

## Checklist Items (1–8)
1. **Approved Scope & Branch Boundary:** Bound to an approved Work Item ID (`CICD-*`), correct feature branch targeting `integration`, zero cross-repo changes (external target repositories untouched).
2. **Changed Files & Module Boundary:** Only files within approved module scope changed; zero secrets, private paths, production configs, or unauthorized `.github/workflows/` / permission drift.
3. **Exact `HEAD` / Base & Pin Integrity:** Exact 40-char `HEAD` and `base` SHA recorded; zero unapproved external dependencies (Node.js ESM 0-dep rule) and immutable SHA pins if any workflow/action is in scope.
4. **Unit, Scoped Regression & Negative Tests:** All applicable unit, regression, and negative tests executed on exact committed `HEAD` with `PASS` (`rc=0`), including command, runtime version, and sanitized output evidence.
5. **Permissions, Authority, Gate, `WF-15` STOP & Stale-SHA Scenarios:** Applicable negative cases for stale SHA, missing/invalid authority, gate denial, and `WF-15` STOP verified.
6. **Duplicate, Event, Restart, Readback & Guard Preservation:** Idempotency, out-of-order/duplicate event handling, clean readback, and resource/billing guards preserved where applicable.
7. **No Unrelated Changes:** Zero formatting churn, unrelated refactors, or stray temporary/scratch files committed.
8. **Open Findings, Limitations & `N/A` Rationale:** Any known limitation, residual, or `N/A` item explicitly documented with concise rationale (never silently omitted).
