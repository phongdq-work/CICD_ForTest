## Work Item & Exact Identity
- **Work Item ID:** `CICD-___` (Issue `#___`)
- **Authority Comment:** `<link>`
- **Target Base Branch / SHA:** `integration` (`<40-char base SHA>`)
- **Exact Candidate `HEAD` SHA:** `<40-char HEAD SHA>`

## Summary & Scope Boundary
- **Changed Files:**
  - `<file1>`
- **Excluded / Untouched:** External target repositories, production configs, `F03`/`F04` auto-merge (`OFF`), zero external npm dependencies.

## Dev Self-Review Checklist v0.1 (`docs/dev-self-review.md`)
- [ ] **1. Approved scope & branch boundary** (`PASS` / `N/A`: ...)
- [ ] **2. Changed files & module boundary; no secret/workflow/permission drift** (`PASS` / `N/A`: ...)
- [ ] **3. Exact `HEAD`/base SHA & zero external deps / immutable pins** (`PASS` / `N/A`: ...)
- [ ] **4. Applicable unit/regression/negative tests `PASS` on exact `HEAD`** (`PASS` / `N/A`: ...)
- [ ] **5. Permissions/authority/gate/STOP & stale-SHA scenarios** (`PASS` / `N/A`: ...)
- [ ] **6. Duplicate/event/restart/readback/guard preservation** (`PASS` / `N/A`: ...)
- [ ] **7. No unrelated changes** (`PASS` / `N/A`: ...)
- [ ] **8. Open findings, limitations & `N/A` rationale documented** (`PASS` / `N/A`: ...)

## Test Evidence (Exact `HEAD`)
- **Runtime:** `node v26.13.1`
- **Command:** `node --test`
- **Result:** `<PASS / counts / rc=0>`

## Governance & Privacy Confirmation
- [ ] Zero secrets, tokens, credentials, or private absolute host paths in diff or PR body.
- [ ] Draft / unmerged pending independent SA exact-HEAD review and RM/PO gates (R1.1).
