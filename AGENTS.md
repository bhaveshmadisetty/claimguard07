# AGENTS.md

## Purpose

This file documents how ClaimGuard was built collaboratively with OpenAI Codex and defines the conventions future coding agents should preserve.

The project is a static, deterministic health-insurance settlement auditor. It has no backend, database, runtime API calls, or model inference in the audit path.

## How the work was broken down

The implementation was built incrementally through small, reviewable tasks:

1. scaffold React, TypeScript, Vite, and Tailwind CSS;
2. add a typed synthetic settlement fixture;
3. implement the initial rules engine;
4. build the two-column audit UI and grievance-letter draft;
5. add delayed terminal-style finding presentation;
6. add local JSON, PDF, and image upload handling;
7. initialize Git and establish a clean baseline;
8. convert all money calculations to integer paise;
9. add Vitest coverage for rule behavior and edge cases;
10. replace ratio-coincidence detection with explicit policy and deduction evidence;
11. return structured rule findings with PD-01, PD-02, and NM-04 IDs;
12. add a fixed-seed data generator and three distinct settlement scenarios;
13. surface structured verdicts, evidence, arithmetic, and recovery breakdowns in the UI; and
14. prevent preview-only PDF/image uploads from running against unrelated JSON data.

Each completed cohesive change was committed separately.

## Architectural conventions

### Deterministic engine

- Keep `analyzeSettlement` deterministic and side-effect free.
- Do not add network calls, timestamps, random values, or UI state to rule evaluation.
- Do not infer deduction causation from coincidental payment ratios.
- Require explicit structured evidence such as `deductionReason`.

### Money

- Convert rupee inputs to integer paise at the engine boundary.
- Perform billed, paid, deducted, expected, and total calculations in paise.
- Convert back to rupees only in display-formatting functions.
- Tests should use awkward decimal values where useful to catch rounding drift.

### Rule findings

Every rule finding must remain structured and include:

- `ruleId`;
- `citation`;
- `verdict`;
- `line`;
- `inputs`;
- `arithmetic`; and
- `amountPaise`.

Use the established rule IDs:

- PD-01: proportionate-deduction scope;
- PD-02: proportionate-deduction arithmetic; and
- NM-04: non-payable-list evidence.

Do not replace findings with plain audit strings.

### Rule scope

Keep `PERMITTED_PROPORTIONATE_DEDUCTION_CATEGORIES` explicit and documented. Do not bury scope checks inside conditional expressions. Any scope expansion requires policy evidence, tests, and a clear explanation.

### Legal and policy language

- Never invent regulation, circular, or clause numbers.
- Use a precise primary source when one has been verified.
- Otherwise state the rule basis in cautious plain language.
- Do not present a finding as a legal conclusion.
- User-facing flagged amounts should say they appear improperly withheld and must be verified against policy wording.

### Synthetic fixtures

- [scripts/generateSettlementData.mjs](scripts/generateSettlementData.mjs) is the source of truth for bundled demo data.
- Keep its PRNG implementation local and dependency-free.
- Preserve the fixed seed unless intentionally creating a new fixture generation.
- Keep generated billed amounts lumpy rather than rounded-looking.
- Run `npm run generate:data` after generator changes.
- Commit the generator and [src/data/settlementData.json](src/data/settlementData.json) together.
- Maintain three scenarios that exercise genuinely different finding shapes.

### Upload honesty

- Structured JSON may be audited.
- PDF and image uploads are preview-only until a real extraction pipeline exists.
- Preview-only uploads must clear stale results and disable auditing.
- Never run a sample settlement behind a user-uploaded document without an explicit explanation.

### UI behavior

- Keep the three generated settlements selectable.
- Preserve the delayed finding reveal as a presentation layer only.
- Each expandable audit step should expose rule ID, verdict, line, inputs, arithmetic, citation, and amount.
- Each bill row should display an appropriate verdict chip after the audit.
- Keep the synthetic-data and policy-verification footer visible.

## Verification workflow

Before committing a change:

1. inspect `git status --short`;
2. make one cohesive change;
3. regenerate fixtures when generator logic changes;
4. run `npm test`;
5. run `npm run lint`;
6. run `npm run build`;
7. run `git diff --check`;
8. review the exact staged scope;
9. commit with a focused conventional message; and
10. confirm the working tree is clean.

At the time this file was written, verification consisted of ten passing Vitest cases, a clean Oxlint run, a successful TypeScript/Vite production build, and repeated generator runs producing an identical output hash.

## Git conventions

- Commit after each cohesive completed change.
- Do not bundle unrelated work.
- Preserve user changes and avoid destructive Git commands.
- Use concise conventional commit messages such as `fix:`, `feat:`, `test:`, `refactor:`, or `docs:`.
- The repository normalizes text files to LF through `.gitattributes`.
