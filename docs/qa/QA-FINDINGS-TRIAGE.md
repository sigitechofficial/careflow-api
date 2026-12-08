# QA findings triage: referral-to-paying journey (V1–V4)

Date: 2026-12-07. Source: the four verifier work logs in this folder (577 cases, 103 findings).
Each finding keeps its full detail (what happens, what should happen, reproduction, root cause, recommended fix, evidence) in its work log; this file only assigns it to a fix batch and orders the batches.

## Rules for every batch
- Root-cause fixes only, following the "Recommended fix" in the work log unless the batch finds a better root cause (record why).
- Every new or changed gate is configurable in admin settings (block / warn / off, thresholds) with a Manager+ override that requires a reason and is audited. Integrity and security rules (for example "a Won enquiry is never deleted", "nobody can see data outside their branch") are not configurable and say so.
- Each fixed finding gets a status row and a live-check entry in `docs/REFERRAL_TO_PAYING_JOURNEY_REVIEW.md`, and its case is re-run.
- Batches whose code overlaps run one after another, never in parallel.

## Order and status

| Order | Batch | Findings | Overlaps with | Status |
|---|---|---|---|---|
| 0 | Security hotfix: role escalation and visit reset | QA-V4-001 (Critical), JRY-183 | — | In progress (`hotfix-roles-visit-reset`) |
| 1 | Q1 Access and data exposure | QA-V4-002, 003, 004, 005, 006, 007, 008, 014, 015, 025; QA-V3-007 | Hotfix (seed permissions, review doc only) | Next |
| 2 | Q2 Input validation platform | Booleans and JSON shapes: QA-V1-007, QA-V2-001, QA-V3-001, QA-V4-012. Dates: QA-V1-003, QA-V1-009, QA-V2-003, QA-V2-010, QA-V3-011, QA-V4-011. Blank and padded text: QA-V1-002, QA-V1-006, QA-V1-010, QA-V2-002, QA-V3-004. Ids that do not exist or are malformed: QA-V1-004, QA-V3-018, QA-V3-019, QA-V4-017. Messages and limits: QA-V4-013, QA-V4-018 | Every module's DTOs: runs alone | Queued |
| 3 | Q3 Integrity, concurrency and idempotency | QA-V1-016 (RP-48), QA-V2-006 (RP-11 regression), QA-V2-005, QA-V2-007, QA-V2-014, QA-V3-003, QA-V1-015, QA-V1-013, QA-V2-004 | CRM conversion, assessments | Queued |
| 4 | Q4 Quotes and agreement correctness | QA-V1-012, QA-V1-026, QA-V1-008, QA-V1-001 (RP-05 regression), QA-V1-017, QA-V1-014, QA-V1-023, QA-V1-005, QA-V1-018, QA-V1-011, QA-V1-025, QA-V4-016, QA-V4-020 | Batch 5 (quote-to-billing): waits for batch 5 to merge | Queued |
| 5 | Q5 Care start, assessment and care packages | QA-V3-002, QA-V2-013, QA-V3-017, QA-V3-005 and QA-V3-012 (RP-14 regressions), QA-V2-011, QA-V2-012, QA-V3-006, QA-V3-014, QA-V3-015, QA-V3-016, QA-V3-020, QA-V3-013, QA-V3-008, QA-V3-009, QA-V3-010, QA-V4-010, QA-V2-008, QA-V2-009, QA-V2-017 | Hotfix (visit plans), batch 5 (charge cards) | Queued |
| 6 | Q6 Search, screens and accessibility | Search: QA-V2-015, QA-V4-009, QA-V4-027, QA-V4-022, QA-V4-019. Screens: QA-V1-019, 020, 021, 022, 024; QA-V2-016, 018, 019, 020, 021, 022, 023; QA-V3-021; QA-V4-023, 024, 026, 028 | Mostly admin | Queued |
| — | Product decision | QA-V4-021: role grants differ from the documented matrix | Needs the product owner | Waiting |

## Shortfalls on items marked fixed (reported by the main-branch session, 2026-12-08)
| Item | Shortfall | Goes into |
|---|---|---|
| JRY-85 / JRY-174 (RP-38, RP-39, RP-45) | The branch guard is applied by path prefix, not to every route that takes a person id: `/service-user-hours/timebank`, `/balance` and `/over-care` still return other branches' people; the meta-test covers only 4 prefixes | Q1 (every person-id route scope-checked; meta-test enumerates the routes) |
| JRY-116 (RP-21) | A single 70% funding line is billed at 100% on purpose (`3b0c8077`), against the acceptance criterion | Batch 5 follow-up (funding split) |
| JRY-100 (RP-24) | Visits approved before the charge lock were never backfilled and stay editable after invoicing | Checked at the batch 5 merge (`20270306050000_charge_lock_backfill_issued_runs`); fixed there if still open |
| JMAP-01 | The care-plan gate defaults to warn; the rule is a safe default (block) with a Manager+ override | Q5 |

## Work split with the main-branch session (2026-12-08)
That session takes carer-app lone-worker and SOS, medication and MAR, observations, clinical records, incidents and complaints, and workforce lifecycle and compliance, in its own worktree and database. This review keeps the referral-to-paying items, these six QA batches, batch 5 and the batch 4 follow-ups. Shared files (schema, seed, audit action enum, this review) are edited additively; the other session's migrations use their own date range.

## Why this order
1. Q1 first: staff can see or change other branches' people, door codes are readable without permission and stored in plain text. These are data-protection breaches today.
2. Q2 next: one platform fix (the global validation pipe's implicit conversion in `src/main.ts`) plus shared date, text and id validators removes about 20 findings, including three High "false means true" defects, and every later batch then builds on correct input handling.
3. Q3 before Q4 and Q5: conversion, deletion and assessment races corrupt records that the later batches rely on.
4. Q4 waits for batch 5 (financial controls), which changes the same quote-to-billing code.
5. Q6 last: mostly screen wording and accessibility; nothing is lost or exposed meanwhile.
