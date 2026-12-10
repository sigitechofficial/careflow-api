# Quality module — round 2 lens review: SEC (application security)

## Lens overview

**What I looked at.** Every Quality route (`cqc-mock-inspections`, `my-cqc-actions`, `cqc-evidence`, `cqc-evidence-pack`, `cqc-dashboard`, `cqc-notifications`, `quality-audits`) and the shared code they stand on: `src/main.ts` (body parsers, static `/uploads` mounts, deny list, CORS, ValidationPipe), `src/common/guards` (JwtAuthGuard, PermissionsGuard), `src/common/org-scope`, `src/auth` (JWT strategy, refresh rotation, profile update), `src/users/users.service.ts` (how branch scope is resolved per request), `src/audit-logs`, the shared upload utilities (`cqc-evidence-upload.util.ts`, `policy-upload.util.ts`, `files.controller.ts`, other multer configs that write into the same mount), PDF generation (pdfkit for Quality, Puppeteer for the policy files a pack embeds), CSV export, the error filter, seeded role/permission grants (`prisma/seed.ts`), env validation, CI, both lockfiles, and the admin client's token storage, file viewing and "security" pages. I worked through OWASP API Security Top 10 (2023) and ASVS 4.0 L2 chapters V1–V14 for each route.

**Probes (read-only, unauthenticated, local API).** `GET /cqc-evidence` → 401 with `X-Powered-By: Express` and no security headers; a CORS preflight from `https://evil.example` is reflected with `Access-Control-Allow-Credentials: true` (NODE_ENV≠production); Swagger UI and `/api/docs-json` are served (69 Quality paths, all marked bearer); static files under `/uploads/service-users/documents/store/`, `/uploads/service-users/initial-assessments/`, `/uploads/employees/compliance/` all return **200 with no authentication**, and an existing `.html` file in the service-user document store is served as `text/html; charset=utf-8` from the API origin with no `nosniff` or CSP. `npm audit --omit=dev` on the committed lockfile: 43 advisories (2 critical, 22 high), several on the Quality request path.

**Scenarios traced end to end.**
1. Branch-A manager (or the external "CQC Inspector" login) wants Branch-B data → found that branch scope can be *self-assigned* by changing one's own email (QM-SEC-01).
2. Care Coordinator / CQC Inspector wants a highly confidential notification or mock-inspection action they are blocked from → found the full record snapshots are readable, org-wide, through `/audit-logs` (QM-SEC-02).
3. Attacker with any upload right wants script execution on a CareFlow origin → shared upload pipeline trusts client MIME and keeps the client extension; static mount serves HTML/SVG as active content (QM-SEC-03).
4. Stolen password → no server-side MFA; the admin "2FA" is a client-side demo with a hard-coded code (QM-SEC-04).
5. Evidence pack / PDF exports as a DoS lever and the Puppeteer render as an SSRF lever (QM-SEC-09, -11).
6. Refactor risk: the pack's key-data and service-details sections overwrite the caller's scope with the requested branch and are safe only because an earlier call throws (QM-SEC-13).

**What is done well (not reported).** Global ValidationPipe with `whitelist` + `forbidNonWhitelisted`; Quality DTOs are tight (UUIDs, enums, max lengths, nested `@ValidateNested`); notification `details` are re-validated against a per-type allow-list (`cqc-notification-types.util.ts:292-330`); every `:id`/`:actionId` path re-loads the parent through a scope-filtered `requireVisible` and resolves children from that parent (no classic BOLA found); out-of-scope reads return 404; the only raw SQL is a parameterised `Prisma.sql` sequence; evidence uploads check extension + declared MIME + magic bytes with a 25 MB cap and UUID storage names; `Content-Disposition` is built safely (`policy-upload.util.ts:188-193`); ZIP entry names are slugged (no zip-slip); CSV cells neutralise formula prefixes (`cqc-evidence-export.util.ts:83-88`); permissions are re-read from the DB on every request, so role changes and deactivation take effect immediately; refresh tokens rotate per device session; CSRF is not applicable (bearer tokens, no cookies).

**Overall judgement.** The per-route code in the Quality folders is careful, but the security of Quality data is decided almost entirely *outside* those folders, and that is where it fails: identity→scope resolution is driven by a self-editable email, the audit log is an unscoped mirror of every Quality record, the shared file layer serves active content publicly, authentication has no second factor, and platform hardening (headers, error handling, dependency hygiene, abuse throttling, security monitoring) is below what an enterprise buyer's security questionnaire or an NHS DSPT assessor would accept for special-category health data. Two items are Critical (privilege escalation and confidentiality bypass reachable by ordinary authenticated users, including the external inspector role).

---

### QM-SEC-01 — Stop deriving branch scope from a self-editable email; make scope an explicit, administered grant
- **Severity:** Critical
- **Capability:** security
- **Where:** `careflow-api/src/users/users.service.ts:253-327` (`getAuthContext`, called on every request), `:349-380` (`resolveAssignedLocationIds`: no `UserLocation` rows ⇒ "employment locations via email match"), `:382-413` (`employmentLocationIdsForEmail`: `findFirst` on `EmployeePersonalDetail.email` case-insensitive, no ordering), `:155-172` (`assertEmailAvailable` only checks other *office users*, `updateEmail` writes immediately); `careflow-api/src/auth/auth.controller.ts:99-108` (`PATCH /auth/me`, JwtAuthGuard only, no permission); `careflow-api/src/auth/auth.service.ts:515-564` (`updateProfile`: email change needs only the current password, no ownership verification, no session revocation, no security event, no notice to the old address); `careflow-api/src/auth/dto/update-profile.dto.ts`; `careflow-api/src/auth/strategies/jwt.strategy.ts:52-55`; `careflow-api/src/common/org-scope/org-scope.service.ts:46-60` (scope = `user.assignedLocationIds`); every Quality `visibleWhere` (`cqc-mock-inspection.service.ts:402-407`, `cqc-evidence.service.ts:132-152`, `quality-audit-scope.ts:11-18`, `cqc-dashboard.service.ts:84-96`); `careflow-api/prisma/seed.ts:724,801,819,1241-1247` (CQC Inspector is a branch-scoped role, not in `COMPANY_WIDE_IDENTITY_ROLES`, `org-scope.types.ts:43-47`)
- **Current behaviour:**
  - For any role that is not Super Admin / Admin / Master Staff Allocation, the API decides which branches a user may see on every request: explicit `UserLocation` rows if any exist, **otherwise the employment branches of whichever staff record has the same email** (`users.service.ts:370-375`).
  - The user can change their own email at `PATCH /auth/me` with just their password (`auth.service.ts:520-541`). The only uniqueness check is against other office logins (`users.service.ts:155-168`), not staff records. There is no verification link, so the user need not own the address.
  - Scenario (traced): a Manager or Care Coordinator at Branch A whose scope comes from their staff record (no explicit `UserLocation` rows), or an external "CQC Inspector" login created without branch rows, sets their email to the work email of any carer at Branch B (staff emails are widely visible: rota, staff lists, email signatures). On the very next request `JwtStrategy.validate` → `getAuthContext` recomputes `assignedLocationIds` = Branch B. They now read and, with `manage` permissions, change Branch B's mock inspections, evidence (and attachments), audits, CQC notifications (deaths, abuse allegations, service-user names), the CQC dashboard and evidence packs — and every other branch-scoped module (service users, incidents, eMAR). Setting it back restores their own scope, leaving one `USER_PROFILE_UPDATED` row as the only trace.
  - The same email match also binds the login to that carer's identity for "My CQC actions" (QM-GOV-04), so the attacker can complete regulatory actions in the carer's name.
  - If two staff records share an email, `findFirst` with no `orderBy` picks one arbitrarily, so scope can also change spontaneously.
- **Root cause:** Authorisation scope is *inferred* at request time from a mutable, user-controlled attribute (email) joined to HR data, instead of being an explicit grant on the identity. Identity linking (user ↔ employee) has no first-class, administered relationship, and the self-service profile endpoint treats email as cosmetic although it is a security principal attribute.
- **Why it matters:** Horizontal privilege escalation across branches by any authenticated office user, including the external regulator account, exposing special-category health data and allowing tampering with another location's regulatory evidence and notifications. UK GDPR Art. 32 failure; it would be a reportable breach and fails any enterprise multi-site penetration test (OWASP API1/API5, ASVS V4.1.3, V4.2.1, V2.5/V3.3 on account changes).
- **Enterprise fix:**
  - **Model:** make branch scope an explicit grant: `UserLocation` (or a new `UserScopeGrant { userId, scopeType: ORGANISATION|REGION|LOCATION, locationId?, regionId?, grantedById, grantedAt, expiresAt?, reason }`), administered only through the Users admin with the existing privilege/branch rules. Remove the email-based fallback in `resolveAssignedLocationIds`; a user without a grant has *no* branch access (fail closed — the code comment already says that is the intent).
  - **Identity link:** link office user ↔ employee only through the existing `EmployeePortalAccount.userId` (or a new `User.employeeId` FK) set by an administrator, never by email (shared with QM-GOV-04's `IdentityService`).
  - **Migration:** a one-off script that materialises today's inferred scopes into explicit grants for review (report of every user whose scope currently comes from email), signed off by an Admin before the fallback is removed.
  - **Email change:** treat email as a security attribute: require re-authentication, send a verification link to the new address and a notice to the old one, apply only after verification, revoke all other sessions (`SignInSessionsService`), and log a `SecurityEvent` (`EMAIL_CHANGED`, severity MEDIUM). Optionally allow organisations to disable self-service email change.
  - **Tests:** e2e — branch-scoped user changes email to a Branch-B employee's address → still 404 on Branch-B mock inspection, evidence and notification; user with no grant sees nothing branch-scoped.
- **Acceptance criteria:**
  - [ ] `resolveAssignedLocationIds` no longer reads `EmployeePersonalDetail`; a grep test forbids email-based scope or identity resolution.
  - [ ] Changing one's own email has no effect on branch scope or on "My CQC actions".
  - [ ] An email change is not applied until the new address is verified; the old address is notified; other sessions are signed out; a security event is recorded.
  - [ ] Migration report lists every user whose scope was email-derived; after migration their effective scope is unchanged until an admin edits it.
- **Related:** QM-GOV-04, QM-GOV-09, QM-GOV-10, QM-EVD-27, QM-SEC-02
- **Verified:** code-read + traced through call path (PATCH /auth/me → updateEmail → next request JwtStrategy.validate → getAuthContext → resolveAssignedLocationIds → OrgScope → Quality visibleWhere). Not exploited live (authenticated attacks out of scope for this review).
- **Lead check:** Confirmed in code (6 Dec 2026): `users.service.ts:356-380` resolves branch scope from explicit `UserLocation` rows, else from staff employment records matched by email; `auth.controller.ts:99-108` lets any non-inspector, non-employee, non-service-user account call `PATCH /auth/me`; `auth.service.ts` `updateProfile` changes the email after checking only the current password and uniqueness among user accounts, with no verification of the new address. Traced, not exploited.

### QM-SEC-02 — Scope and classify the audit log: it currently mirrors full Quality record snapshots to every holder of `audit_logs.read`, org-wide
- **Severity:** Critical
- **Capability:** security
- **Where:** `careflow-api/src/audit-logs/audit-logs.controller.ts:25-35,91-93` (`GET /audit-logs`, `GET /audit-logs/:id`, permission `audit_logs.read` only); `careflow-api/src/audit-logs/audit-logs.service.ts:483-541` (`findAuditLogs`: filters only pay modules and restricted surveys; returns `oldValues`/`newValues`), `:641-653` (`findAuditLogById`); `careflow-api/src/common/utils/audit-snapshot.util.ts:1-5` (full JSON clone); `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:432-439,551-559,771-778,1295-1314` (create/update/transition log `auditSnapshot(existing)` / `auditSnapshot(updated)`: summary, actions taken, details, linked incident/safeguarding ids, service user id); `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1745,1847-1848,1918-1919,1970-1971,2041-2042,2076,2162` (action and settings snapshots); `careflow-api/prisma/seed.ts:893-1041` (`serviceUserCoordinatorPermKeys` includes `audit_logs.read` at `:1000`) granted to Admin, **Manager and Care Coordinator** at `:1042-1054`; `:1241-1260` (`cqcInspectorKeys` includes `audit_logs.read`); `:803-804` (comment: CQC Inspector must not see mock inspections); `careflow-api/prisma/schema.prisma:2731-2758` (AuditLog has no location or classification column)
- **Current behaviour:**
  - Quality services write the *entire* before/after row into `AuditLog.oldValues/newValues`. For CQC notifications that is the free text copied from (possibly HIGHLY_CONFIDENTIAL) incidents and safeguarding cases, the service-user link and all type-specific answers; for mock inspections it is every action (title, detail, owner, assignees, due date, done note) and the scoring settings.
  - `GET /audit-logs` returns those payloads to anyone with `audit_logs.read`, with **no branch filter and no confidentiality filter** (only pay modules and restricted surveys are hidden).
  - The seed grants `audit_logs.read` to the branch-scoped Manager and Care Coordinator roles and to the external **CQC Inspector** role.
  - Result: a Care Coordinator at Branch A reads Branch B's draft notification about an abuse allegation, word for word; the CQC Inspector login reads every internal mock-inspection action the seed comment says the regulator must not see. Any future fix of QM-NOT-12 (notification confidentiality) or QM-EVD-08 (pack leaks mock data) is bypassed through this side channel.
- **Root cause:** The audit log was designed as a developer-style change journal (full row diffs) and exposed as an ordinary read API guarded by one coarse permission. It inherits neither the scope nor the classification of the records it copies, and the seed treats "can see the audit log" as a routine coordinator/inspector capability.
- **Why it matters:** Cross-branch and cross-classification disclosure of special-category data to internal roles and to an external regulator account; disclosure of the provider's internal self-assessment to the regulator. UK GDPR Art. 5(1)(f)/32, Caldicott principle 4 (need-to-know), DSPT 1.x; OWASP API3 (excessive data exposure) and API1.
- **Enterprise fix:**
  - **Data model:** add `locationIds`, `serviceUserId`, `classification` (NORMAL/CONFIDENTIAL/HIGHLY_CONFIDENTIAL/SPECIAL_CATEGORY) and `parentType/parentId` to `AuditLog` (migration with backfill for Quality record types via their parent rows); populate them in `logAudit` from the record being changed.
  - **Minimisation:** replace `auditSnapshot(row)` for Quality with per-record-type field allow-lists that record *which* fields changed and non-sensitive values; sensitive free text is stored as a hash or "changed" marker, or in an encrypted column readable only by holders of the source permission.
  - **Read authorisation:** `findAuditLogs` applies `OrgScope` (`locationIds` overlap or org-level only for company scope) and the source module's permission + classification rule (e.g. notifications linked to highly-confidential incidents need `incidents.view_highly_confidential`), through the central authorisation service of QM-EVD-27/QM-GOV-09.
  - **Roles:** split `audit_logs.read` into `audit_logs.read_own_scope` (per-record "History" tab, scoped) and `audit_logs.read_all` (Admin / DPO only). Remove audit-log access from the CQC Inspector role entirely; regulators receive curated exports, not raw journals.
  - **Tests:** role × branch × classification matrix over `/audit-logs` and `/audit-logs/:id`.
- **Acceptance criteria:**
  - [ ] A Care Coordinator scoped to Branch A receives no audit rows about Branch B records (list and by id → 404).
  - [ ] The CQC Inspector role has no audit-log permission; a seed test asserts it.
  - [ ] No Quality audit row contains notification `summary`, `actionsTaken` or `details` text in clear; a test inspects the stored JSON.
  - [ ] Reading an audit row about a highly-confidential-linked notification requires the same permission as reading the notification.
- **Related:** QM-GOV-20, QM-NOT-12, QM-NOT-22, QM-EVD-08, QM-EVD-27, QM-SEC-10
- **Verified:** code-read + traced through call path (service `log()` → `AuditLogsService.logAudit` → `findAuditLogs` → controller; seed grants checked)
- **Lead check:** Same root cause as QM-DPC-01, which was confirmed in code: `audit-logs.service.ts:483-500` has no branch or confidentiality filter and `CQC Inspector` holds `audit_logs.read`. Fix once, under both IDs.

### QM-SEC-03 — Make the shared upload and file-serving layer content-safe: verify type by content, never keep the client extension, never serve active content
- **Severity:** High
- **Capability:** security
- **Where:** `careflow-api/src/main.ts:39-45` (static headers: `Access-Control-Allow-Origin: *`, public cache, **no `X-Content-Type-Options`, no CSP, no `Content-Disposition`**), `:85-92` (`useStaticAssets` serves any file with a MIME type guessed from its extension); `careflow-api/src/files/files.controller.ts:14-22,60-80` (public, maps `.svg` → `image/svg+xml`); `careflow-api/src/service-user-documents/service-user-document-store.controller.ts:52-70` (filter checks only the client-declared `mimetype`; filename keeps `extname(file.originalname)`); `careflow-api/src/form-builder/form-builder.controller.ts:80-98` (accepts SVG; extension from client); live file `careflow-api/uploads/service-users/documents/store/doc-1790842385766-30245479.html`; contrast `careflow-api/src/cqc-evidence/cqc-evidence-upload.util.ts:17-37,51-68` (the one module that checks magic bytes)
- **Current behaviour:**
  - Several multer configs that write under the same `uploads/` root accept a file when the *client-declared* MIME type is on a list, and store it under the *client's* extension. Uploading `report.html` with `Content-Type: application/pdf` to the service-user document store produces `doc-<n>.html` (a real one exists in the local `uploads/`).
  - The static mount then serves that file publicly from the API origin as `text/html; charset=utf-8` (probe: 200, no auth, no `nosniff`, no CSP). SVG form icons are served as `image/svg+xml`, which also executes script when opened directly.
  - Stored filenames are `Date.now()-Math.round(Math.random()*1e9)` (non-cryptographic) in those modules, not UUIDs.
  - The evidence module does this properly (extension + MIME + magic bytes, server-chosen extension), but only for itself; the mount it shares has no defensive headers, and evidence PDFs and Office files are also served there (QM-GOV-19).
- **Root cause:** No platform file service. Each feature hand-rolls multer options and the static mount is a generic "serve the folder" with permissive headers, so the weakest uploader defines the security of the whole origin.
- **Why it matters:** Stored XSS / content spoofing on the CareFlow API domain (phishing pages hosted on a trusted health-care domain; in deployments that put the API behind the admin origin's `/api` proxy — the admin's own default `VITE_API_BASE_URL=/api`, `careflow-admin/.env.example:14` — script runs in the admin origin where tokens live, QM-SEC-08). Active content in evidence also reaches inspectors via packs. OWASP API8, ASVS V12.1-V12.5, V14.4.
- **Enterprise fix:**
  - **`FileStorageService` + `UploadPolicy` (platform):** one service all modules use: allow-list per purpose, type detection by content (magic bytes / `file-type`), server-chosen extension and UUID name, size caps, SVG either rejected or sanitised and rasterised, HTML/JS/XML never accepted, malware scan hook (QM-EVD-17), SHA-256 stored.
  - **Serving:** remove the generic static mount for anything but an explicit public-branding allow-list (QM-GOV-19). Every download goes through an authorised endpoint (or short-lived signed URL) that sets `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment` by default (inline only for PDF/PNG/JPEG), `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-site`, and `Cache-Control: private, no-store`.
  - **Separate origin:** serve user content from a dedicated cookieless domain (e.g. `files.<tenant>.careflow…`) so a parser bug cannot reach the app origins.
  - **Migration:** scan existing `uploads/` for extension/content mismatches and active types; quarantine and report.
- **Acceptance criteria:**
  - [ ] Uploading an HTML or script file with a PDF/PNG `Content-Type` to any endpoint is rejected (parameterised e2e across all upload endpoints).
  - [ ] No response that serves user-uploaded bytes lacks `nosniff` and a restrictive CSP; a test walks every download route.
  - [ ] No stored file name contains a client-supplied extension; all names are UUIDs.
  - [ ] Migration report lists and quarantines existing mismatched files.
- **Related:** QM-GOV-19, QM-EVD-17, QM-SEC-06, QM-SEC-08
- **Verified:** code-read + live probe (existing `.html` upload served as `text/html` with HTTP 200 and no authentication)

### QM-SEC-04 — Implement real server-side MFA and account protection; remove the client-side "2FA", IP allowlist and lockout demos from the live app
- **Severity:** High
- **Capability:** security
- **Where:** `careflow-admin/src/features/account/pages/AccountPage.tsx:340-372` ("Demo authenticator: enter 123456"); `careflow-admin/src/features/auth/store.ts:183-189,385-389,421-423,962-979` (`verifyTwoFactor` accepts the literal `'123456'`), `:998-1021` (IP allowlist with a *simulated* client IP), `:114-145` (client-side lockout), `:1068-1083` (all persisted to localStorage); `careflow-admin/src/features/admin/pages/SecurityAdminPage.tsx:40-70`; `careflow-admin/src/router.tsx:2365-2381` (live routes; comment "Client-side auth store demo — no server security config API"); `careflow-api/src/auth/auth.service.ts:85-124` (password-only login, no lockout or MFA step); `careflow-api/src/auth/auth.controller.ts:25-38` (only per-IP throttle, 21/min); no MFA code anywhere in `careflow-api/src` (grep for totp/otp/mfa/twoFactor finds only enum names)
- **Current behaviour:**
  - Staff, managers, Admins and the external CQC Inspector authenticate with a password only. The server has no second factor, no account lockout and no per-account throttle; brute force and credential stuffing are limited only by 21 attempts per minute *per IP*.
  - The admin app shows a "Two-factor authentication" tab that turns "2FA" on in the browser after typing `123456`, an "IP restriction" page that checks a *simulated* IP typed into a text box, and a "locked accounts" list — all client-side state in localStorage that the API never sees. A Security Admin page (gated by `security.admin`) presents these as controls.
- **Root cause:** Authentication hardening was prototyped in the front end and never implemented server-side; the prototype pages were left on live routes, so the product signals controls it does not have.
- **Why it matters:** Accounts that can read and export special-category data across branches (and a standing external inspector account) are protected by a single factor. NHS DSPT and most enterprise/NHS procurement questionnaires require MFA for remote access to health data; a buyer or auditor who toggles "2FA on" is misled, which is worse than an honest gap. OWASP API2, ASVS V2.2.1, V2.7/V2.8, V2.2.3.
- **Enterprise fix:**
  - **Server MFA:** TOTP (RFC 6238) enrolment with encrypted secret (`FIELD_ENCRYPTION_KEY`), recovery codes (hashed), WebAuthn/passkeys as a second option; login becomes two-step (`/auth/login` returns an MFA challenge token; `/auth/mfa/verify` issues the session). Organisation policy: MFA required for roles with `*.manage`, `*.export`, `audit_logs.*`, Admin, and all external roles; "remember this device" bound to the session record.
  - **SSO:** OIDC/SAML with Entra ID for enterprise tenants (MFA delegated to the IdP), with JIT provisioning mapped to explicit scope grants (QM-SEC-01).
  - **Account protection:** per-account progressive delay and temporary lock after N failures (stored server-side), notification to the user, `SecurityEvent` rows, breached-password check on set/reset.
  - **IP allowlisting:** if offered, enforce server-side per organisation (with trusted proxy handling) and audit changes.
  - **Remove** the demo tabs, simulated IP, client lockout and `care-admin-audit` localStorage log from production builds until the server features exist.
- **Acceptance criteria:**
  - [ ] A user in an MFA-required role cannot obtain an access token without a valid second factor (e2e).
  - [ ] Ten failed passwords for one account from rotating IPs trigger a server-side lock and a security event.
  - [ ] No production route or bundle contains the literal demo code or simulated-IP controls (bundle grep test).
  - [ ] MFA enrolment, reset and recovery-code use are audited.
- **Related:** QM-SEC-08, QM-SEC-10, QM-EVD-27
- **Verified:** code-read (both repos)

### QM-SEC-05 — Patch the vulnerable runtime dependencies on the Quality request path and add a dependency-risk gate to CI
- **Severity:** High
- **Capability:** security
- **Where:** `careflow-api/package.json:85-119`; `careflow-api/package-lock.json` (used by CI: `.github/workflows/ci.yml:30` `npm ci`) and `careflow-api/pnpm-lock.yaml` (a second, independently maintained lockfile); `.github/workflows/ci.yml` (no audit/SCA step); installed versions checked in `node_modules`
- **Current behaviour:** `npm audit --omit=dev --package-lock-only` reports 43 advisories (2 critical, 22 high, 19 moderate). Those that touch Quality routes or the whole API process:
  - `body-parser` 2.2.2 — GHSA-27r3-jxmh-p828 (DoS via trailing bytes after a compressed body; reachable **pre-auth** on every JSON route through the global parser, `main.ts:83-84`).
  - `multer` 2.1.1 (via `@nestjs/platform-express` 11.1.19) — GHSA-72gw-mp4g-v24j, GHSA-wc9g-mqfw-jrwm, GHSA-535w-7cp7-47q4, GHSA-q7qp-rjg7-q26m (DoS through crafted multipart field names / aborted uploads). Used by `POST /cqc-evidence/:id/attachments` (memory storage, 25 MB) and by public multipart routes elsewhere.
  - `ws` 8.18.3 / `engine.io` 6.6.7 / `socket.io-parser` — GHSA-58qx-3vcg-4xpx (uninitialised memory disclosure) and several memory-exhaustion DoS advisories on the Socket.IO endpoint the API exposes (`main.ts:23`).
  - `sanitize-html` 2.17.5 — GHSA-jxwj-j7wr-gfrw, GHSA-x3q4-9hxx-gx8m, GHSA-cv27-6wvh-8x7j (allow-list bypasses). This is the store-time sanitiser for policy HTML that the evidence pack renders in Puppeteer (QM-SEC-11) and the admin shows.
  - `puppeteer-core` 24.2.0 → `chromium-bidi`/`zod`/`@puppeteer/browsers` advisories; `exceljs` → `archiver`/`uuid`.
  - `proxy-addr` (critical, GHSA-jqcg-44mw-7w3h) applies to subnet-based `trust proxy`; the API uses a hop count (`config/trust-proxy.util.ts:14-21`), so it is not exploitable today, but it will be if trust is configured by subnet.
  - Two lockfiles that can drift; nothing in CI fails on a new advisory.
- **Root cause:** No software-composition-analysis policy: no automated advisory gate, no update cadence, no single source of truth for the dependency graph.
- **Why it matters:** Pre-auth DoS of the API that holds every provider's live care data; possible memory disclosure over WebSocket; sanitiser bypasses feeding a headless browser. Enterprise buyers ask for SCA evidence and SLA-bound patching (ASVS V14.2.1, OWASP A06).
- **Enterprise fix:**
  - Upgrade now: `@nestjs/platform-express` (bundles fixed multer), `body-parser` ≥ 2.4, `ws`/`engine.io`/`socket.io` to patched lines, `sanitize-html` ≥ 2.18.2, `puppeteer-core` to the patched major (with Chrome version pinning), `exceljs` replacement or patched transitive deps.
  - Keep one package manager and one lockfile; delete the other and enforce it in CI.
  - Add CI gates: `npm audit --audit-level=high --omit=dev` (or OSV-Scanner / Dependabot / Snyk) failing the build, GitHub Dependabot security updates, and CodeQL for JS/TS.
  - Patch SLA policy (critical 72 h, high 14 days) with an SBOM (CycloneDX) published per release.
- **Acceptance criteria:**
  - [ ] `npm audit --omit=dev` reports no high or critical advisories on the release branch.
  - [ ] CI fails on a newly introduced high/critical advisory.
  - [ ] Only one lockfile exists and CI uses it.
  - [ ] An SBOM is attached to each release artefact.
- **Related:** QM-SEC-09, QM-SEC-11
- **Verified:** code-read + `npm audit` against the committed lockfile (installed versions confirmed in `node_modules`)

### QM-SEC-06 — Add platform security headers and stop keying the security posture on `NODE_ENV`
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/main.ts:20-159` (no `helmet` or equivalent; `X-Powered-By` left on); `careflow-api/src/config/cors-origins.util.ts:22-28` (no `ALLOWED_ORIGINS` and NODE_ENV≠production ⇒ reflect any origin with credentials); `careflow-api/src/config/app.config.ts:23-25` (Swagger on unless NODE_ENV=production); `careflow-api/src/common/filters/http-exception.filter.ts:104-115` (raw exception messages unless NODE_ENV=production); `careflow-api/src/config/env.validation.ts:18` (only development/test/production); `careflow-admin/public/staticwebapp.config.json` (`globalHeaders` without `Content-Security-Policy`)
- **Current behaviour:**
  - API responses carry `X-Powered-By: Express` and no `Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options` (except on four Quality download handlers that set it by hand), `Referrer-Policy` or `frame-ancestors` (probe of `GET /cqc-evidence`). Swagger UI is a framable HTML page on the API origin.
  - A hosted test or staging environment running with `NODE_ENV=development` (the only non-production value besides `test`) silently gets: CORS reflecting *any* origin with `Access-Control-Allow-Credentials: true` (probe confirmed), public Swagger with the full Quality API map, and internal error messages in 500 responses. Such environments commonly hold copies of real data.
  - The admin's Static Web Apps config sets HSTS, nosniff and X-Frame-Options but no CSP.
- **Root cause:** Hardening is not a first-class configuration concern; behaviour is toggled by one coarse environment flag instead of explicit, validated settings with secure defaults.
- **Why it matters:** Missing CSP/HSTS removes the main mitigation for XSS (tokens live in localStorage, QM-SEC-08) and downgrade attacks; permissive CORS with credentials on a hosted non-prod tier lets any website drive the API for a logged-in tester. Routine findings in any external pen test (ASVS V14.4, OWASP API8).
- **Enterprise fix:**
  - Add `helmet` with an explicit policy: HSTS (1 year, includeSubDomains, preload when ready), `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy`, `frame-ancestors 'none'` for API routes, a dedicated CSP for Swagger; `app.disable('x-powered-by')`.
  - Admin: strict CSP (`default-src 'self'; script-src 'self'; connect-src` API origin only; `object-src 'none'; base-uri 'none'; frame-ancestors 'none'`), with Trusted Types where feasible.
  - Replace NODE_ENV toggles with explicit validated settings: `CORS_ALLOWED_ORIGINS` required in every hosted environment (fail startup if missing outside local), `SWAGGER_ENABLED` default false and, when on, behind authentication, `EXPOSE_ERROR_DETAILS` default false. Add an `APP_ENV` (local/dev/staging/prod) for non-security behaviour.
  - Header regression test (supertest) and a startup self-check that logs the effective security configuration.
- **Acceptance criteria:**
  - [ ] Every API response includes HSTS, nosniff, Referrer-Policy and no `X-Powered-By`; the admin serves a CSP without `unsafe-inline` for scripts.
  - [ ] A hosted environment without an explicit CORS allow-list fails to start.
  - [ ] Swagger is off by default everywhere and requires auth when enabled.
- **Related:** QM-SEC-03, QM-SEC-07, QM-SEC-08
- **Verified:** code-read + live probe (response and preflight headers)

### QM-SEC-07 — Stop error responses leaking query internals, schema details and resource existence
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/common/filters/http-exception.filter.ts:92-102` (`PrismaClientValidationError` → `errors: [exception.message]` returned in **every** environment), `:168-181` (P2021/P2022 return `{ code, meta }` with table/column names and operational instructions), `:104-115` (non-production returns `exception.message` for 500s); `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:154-176` and `cqc-mock-inspection.service.ts:409-428` / `quality-audit-scope.ts:25-45` (distinct 403 "only your own branches" vs 400 "Branch not found" reveal whether a location id exists)
- **Current behaviour:** A Prisma validation error's message contains the full invocation printout — model, `where` tree (including the caller's scope filter and location ids) and the offending values — and the filter sends it to the client verbatim. Missing-table/column errors expose schema names and remediation commands. In Quality write paths a branch-restricted user can distinguish "exists but not yours" (403) from "does not exist" (400) for arbitrary location ids.
- **Root cause:** The global filter mixes developer diagnostics with the client contract; there is no correlation-id pattern separating what the client sees from what is logged.
- **Why it matters:** Information disclosure that helps an attacker map the schema and scope model (ASVS V7.4.1, OWASP API8); in health systems, echoed values can themselves be personal data.
- **Enterprise fix:**
  - Client body for all non-HttpException errors: generic message + `errorId` (UUID); full detail only in structured server logs with that id (and PII scrubbing).
  - Map `PrismaClientValidationError` to a generic 400 without the message (it signals a server bug when DTOs are correct; alert on it).
  - Remove `meta` from P2021/P2022 responses; surface those through health checks and alerts instead.
  - Quality scope checks: return the same 404 "Branch not found" for "not in scope" and "does not exist".
  - Contract tests asserting no Prisma text, model names or stack fragments in any 4xx/5xx body.
- **Acceptance criteria:**
  - [ ] No API error body contains `prisma`, `invocation` or table names (test forces each error class).
  - [ ] 500 responses carry an `errorId` that matches a server log entry.
  - [ ] A branch-restricted user gets identical responses for an out-of-scope and a non-existent location id.
- **Related:** QM-SEC-06, QM-SEC-10
- **Verified:** code-read (the Prisma message content is documented Prisma behaviour; no quality call path was found that triggers a validation error with the current DTOs, so the leak is latent for Quality and live for any route with weaker DTOs)

### QM-SEC-08 — Move session tokens out of localStorage and bind refresh tokens to the client
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-admin/src/features/auth/store.ts:338-353` (zustand `persist` to `localStorage`), `:1068-1072` (`accessToken`, `refreshToken`, expiries persisted), `:38-39`; `careflow-api/src/auth/auth.service.ts:1053-1065` (7-day refresh token returned in the JSON body), `:334-462` (rotation per session, but no reuse detection beyond hash mismatch, no client binding); `careflow-admin/public/staticwebapp.config.json` (no CSP)
- **Current behaviour:** Both the access token and the 7-day refresh token are stored in `localStorage`, readable by any script on the admin origin. There is no CSP, and the admin renders third-party libraries and user rich text (sanitised by DOMPurify). A single XSS (including a dependency compromise, QM-SEC-05) yields a refresh token that keeps minting access tokens for a week from any machine; rotation means the legitimate user's next refresh fails, but nothing alerts or revokes the family.
- **Root cause:** SPA-held bearer tokens chosen for convenience; no backend-for-frontend or cookie-based session design, and no token-theft detection.
- **Why it matters:** Converts any XSS into durable account takeover of users who can export evidence packs and notifications containing special-category data (ASVS V3.2.3, V3.5.x; OWASP API2).
- **Enterprise fix:**
  - Issue the refresh token as an `HttpOnly; Secure; SameSite=Strict` cookie scoped to `/auth/refresh` on the API origin (or adopt a BFF that holds tokens server-side); keep the access token in memory only, short-lived (≤15 min, matching the server — the client currently assumes 60 min, `store.ts:38`).
  - Refresh-token family tracking: presenting an already-rotated token revokes the whole session and raises a `SecurityEvent`.
  - Optional binding (DPoP or device-bound session key) for high-privilege roles.
  - Strict CSP (QM-SEC-06); clear all auth state from storage on logout and on `storage` events from other tabs.
- **Acceptance criteria:**
  - [ ] No token is present in `localStorage`/`sessionStorage` after login (Playwright check).
  - [ ] Reusing a rotated refresh token revokes the session and logs a security event.
  - [ ] Refresh works across tabs without exposing the token to JavaScript.
- **Related:** QM-SEC-04, QM-SEC-06
- **Verified:** code-read (both repos)

### QM-SEC-09 — Put per-user throttles, concurrency limits and cost budgets on the expensive Quality endpoints
- **Severity:** Medium
- **Capability:** security / performance
- **Where:** `careflow-api/src/app.module.ts:173-186,337-341` (one global ThrottlerGuard: 200 requests/60 s **per IP**, `config/app.config.ts:34-36`); `careflow-api/src/main.ts:29-32` + `config/trust-proxy.util.ts:7-21` (trust-proxy hops default 0 ⇒ behind Azure ingress every user shares the proxy IP's bucket, or limits are meaningless); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.controller.ts:21-43` (pack up to 300 MB of files, PDF rendered twice, no route throttle); `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.controller.ts:240-272` (PDF export); `careflow-api/src/cqc-evidence/cqc-evidence.controller.ts:69-84` (export), `:138-150` (25 MB in-memory upload); `careflow-api/src/cqc-dashboard/cqc-dashboard.controller.ts:59-77` (reports); `careflow-api/src/cqc-notifications/cqc-notifications.controller.ts:70-79` (candidate scan across incidents/safeguarding/deaths/DoLS); `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:132-152` (`visibleWhere` loads every out-of-scope location and every survey source on each call)
- **Current behaviour:** Any user with `cqc_evidence.export` can request 200 packs a minute from one IP (more from several); each holds hundreds of MB and blocks the event loop with synchronous reads and compression (QM-EVD-09). Mock PDF exports, evidence exports, CQC reports and notification candidates have the same unbounded profile. Uploads buffer 25 MB in memory per request with no per-user concurrency cap. Limits are per IP, so they do not follow the user, and with the default proxy setting they are either shared by the whole organisation or trivially evaded.
- **Root cause:** Rate limiting is a single generic anti-flood setting; there is no notion of per-identity quotas, operation cost, or concurrency for heavy operations (OWASP API4 / API6).
- **Why it matters:** One compromised or careless account can make the platform unavailable to every care worker (eMAR, visit logging) during the exact window an inspection is announced; availability of care records is itself a clinical-safety and DSPT concern.
- **Enterprise fix:**
  - Named throttler profiles keyed by **user id + organisation** (custom `ThrottlerGuard.getTracker`), e.g. `export-heavy` (3 concurrent / 10 per hour per user, 10 concurrent per organisation), `report` and `upload`; applied with `@Throttle` on the routes above.
  - A concurrency semaphore (Redis-backed for multi-replica) around pack/PDF generation, returning 429 with `Retry-After`; long work moves to the job queue of QM-EVD-09.
  - Configure trusted proxies correctly per deployment (documented `TRUST_PROXY_HOPS` for Azure Container Apps) and assert it at startup.
  - Cache the per-request scope lookups in `visibleWhere` (QM-EVD-23).
  - Metrics and alerts on 429s and on heavy-endpoint latency.
- **Acceptance criteria:**
  - [ ] A user requesting more than the configured number of concurrent packs receives 429 while other users' requests keep normal latency (load test).
  - [ ] Throttling follows the user across IPs and does not penalise colleagues behind the same NAT/proxy.
  - [ ] Startup fails in hosted environments if trusted-proxy configuration is missing.
- **Related:** QM-EVD-09, QM-EVD-23, QM-SEC-05
- **Verified:** code-read

### QM-SEC-10 — Log, alert on and review authorisation failures and anomalous bulk access to Quality data
- **Severity:** Medium
- **Capability:** security / governance
- **Where:** `careflow-api/src/common/guards/permissions.guard.ts:83-93` (throws 403, logs nothing); `careflow-api/src/common/guards/jwt-auth.guard.ts:14-33` (reviewer refusals not logged); out-of-scope reads return 404 silently (`cqc-mock-inspection.service.ts:430-441`, `cqc-evidence.service.ts:178-185`, `quality-audits` `requireVisible`); `careflow-api/src/audit-logs/audit-logs.service.ts` (`logSecurityEvent` exists and is used by auth, e.g. `auth.service.ts:494-501`, but never by Quality); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:271-291` (export logged as an ordinary audit row; no volume monitoring)
- **Current behaviour:** A user probing other branches' mock inspections, evidence or notifications by id gets 404s that leave no trace; repeated 403s on Quality routes are not recorded; there is no alerting when one account downloads an unusual number of packs, attachments or notification details, and no periodic access review of who holds Quality export or audit-log permissions (including the external inspector role).
- **Root cause:** Audit logging is about business changes; there is no security-monitoring layer (denials, anomalies, privileged-access review) and no SIEM integration.
- **Why it matters:** BOLA enumeration, misuse by insiders and token theft (QM-SEC-01/-08) go undetected, and the provider cannot answer the ICO's "who accessed what, when" after an incident (ASVS V7.1.3–V7.2.2, OWASP API9/API10, DSPT 9.x).
- **Enterprise fix:**
  - An `AuthorizationFailure` security event emitted by the guards and by a shared `NotFoundInScope` exception (user, route, resource type/id, reason, IP, user agent), rate-aggregated.
  - A `DataAccessLog` for reads/exports of Quality records and attachments (aligns with QM-GOV-20) and detection rules: N denials in M minutes, exports above a per-role baseline, first-time access to another branch, out-of-hours exports by external roles.
  - Forward security events to Azure Monitor / Sentinel (or the customer's SIEM) with alert routing to the organisation's security contact.
  - Quarterly access-review report: users holding `*.export`, `audit_logs.*`, `cqc_*.manage`, external roles, with attest/revoke workflow.
- **Acceptance criteria:**
  - [ ] Requesting another branch's mock inspection by id writes a security event with the resource id.
  - [ ] Downloading more than the configured number of packs in an hour raises an alert.
  - [ ] An access-review report can be generated and its attestations are audited.
- **Related:** QM-GOV-20, QM-SEC-02, QM-SEC-04
- **Verified:** code-read

### QM-SEC-11 — Harden the headless-browser render used for policy files inside evidence packs
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/common/utils/html-to-pdf.util.ts:40-46` (`--no-sandbox`, `--disable-setuid-sandbox`, one shared long-lived browser), `:66-87` (`page.setContent` with JavaScript enabled, no request interception, no network/file blocking, 60 s timeout); `careflow-api/src/policies/policy-export.util.ts:191` (stored `contentHtml` injected raw, not re-sanitised at render); `careflow-api/src/policies/policies.service.ts:1089,1805,1896` (sanitised at write time only, older/cloned content reused); `careflow-api/src/policies/policy-export.service.ts:121-135`; `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:248-260` (pack ZIP calls `policyFile` for every policy); `careflow-api/src/common/utils/rich-text-html.util.ts` (sanitize-html 2.17.5 with known bypasses, QM-SEC-05)
- **Current behaviour:** Building a ZIP pack renders each linked policy to PDF in Chromium, running without its sandbox, with scripts enabled and unrestricted network access, inside the API process's host. The HTML is whatever was stored; the only protection is the write-time sanitiser (whose installed version has published bypasses) and any content written before that sanitiser existed. No current Quality path was found that bypasses the allow-list, so this is a defence-in-depth gap rather than a working exploit.
- **Root cause:** Server-side HTML rendering is treated as trusted formatting rather than as an untrusted-content parser with SSRF and local-file reach.
- **Why it matters:** A sanitiser bypass would give script execution in an unsandboxed browser that can reach internal Azure endpoints and services (SSRF with the response rendered into a PDF handed to an inspector) and amplify DoS via the shared browser (OWASP API7, ASVS V12.6, V5.2.x).
- **Enterprise fix:**
  - Re-sanitise at render time with the same allow-list (sanitise on output, not only input).
  - `page.setJavaScriptEnabled(false)`; `page.setRequestInterception(true)` aborting every request except `data:` URIs; block `file:`; set an offline network profile.
  - Run rendering in an isolated worker (separate container or Azure Function) with the Chromium sandbox enabled and no access to the database network or instance metadata; pool with per-render memory/time limits.
  - Pin and patch Chromium with the Puppeteer upgrade (QM-SEC-05).
- **Acceptance criteria:**
  - [ ] Rendering HTML that contains `<img src="http://169.254.169.254/">`, `<iframe src="file:///etc/passwd">` and `<script>` makes no network or file request and executes no script (test with a request-capturing server).
  - [ ] Chromium runs with its sandbox in a separate process boundary from the API.
- **Related:** QM-SEC-05, QM-EVD-09
- **Verified:** code-read (exploitability inferred: requires a sanitiser bypass)

### QM-SEC-12 — Enforce JWT key strength, token typing and claims; give keys a rotation path
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/config/env.validation.ts:39-45` (`JWT_ACCESS_TOKEN_SECRET` / `JWT_REFRESH_TOKEN_SECRET`: `@IsNotEmpty()` only; the `.env.example` placeholders `CHANGE_ME_ACCESS_SECRET` pass); `careflow-api/src/auth/auth.module.ts:22-30` and `strategies/jwt.strategy.ts:21-25` (no `algorithms`, `issuer`, `audience`; no token `typ` check); `careflow-api/src/auth/auth.service.ts:1053-1098` (access and refresh tokens carry the same `{sub, sid}` / `{sub, typ}` payload shape; no `kid`)
- **Current behaviour:** Startup accepts any non-empty secret, including the documented placeholder and short values, and does not reject access secret == refresh secret. If an operator sets them equal, a 7-day refresh token is accepted as an access token by `JwtStrategy` because nothing distinguishes the two. Tokens have no issuer/audience, so tokens from another CareFlow deployment that shares a secret (several deploy workflows exist: `deploy-api.yml`, `deploy-api-allforcare.yml`, `deploy-azure-api.yml`) are cryptographically valid everywhere. There is no `kid`, so rotating a secret logs everyone out at once and cannot be staged.
- **Root cause:** Token handling relies on library defaults and operator discipline instead of validated configuration and explicit token semantics.
- **Why it matters:** Misconfiguration silently turns into token forgery or long-lived access across tenants or environments (ASVS V3.5.3, V6.4.1, V2.10.4).
- **Enterprise fix:**
  - Env validation: secrets ≥ 32 random bytes, reject known placeholders, reject equal access/refresh secrets; prefer asymmetric keys (ES256) from Azure Key Vault with `kid` and a JWKS-style rotation window.
  - Add `typ: 'access' | 'refresh'`, `iss` (deployment URL) and `aud` (`careflow-admin`, `careflow-care-app`, `careflow-portal`) claims; verify all three plus `algorithms: ['ES256']` in the strategy and in `refresh()`.
  - Document and test key rotation without a mass sign-out.
- **Acceptance criteria:**
  - [ ] The API refuses to start with a placeholder, short or duplicated JWT secret.
  - [ ] A refresh token presented as a bearer token is rejected; a token minted for another `iss`/`aud` is rejected.
  - [ ] Keys can be rotated with overlapping validity (test).
- **Related:** QM-SEC-08
- **Verified:** code-read

### QM-SEC-13 — Make scope checks local to each data loader instead of relying on call order (evidence-pack key data and service details)
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:71-73` (`branchIds` returns `[locationId]` with no scope check), `:77-81` (`serviceDetails`), `:167-178` (`keyData` builds `branchScope = { ...scope, locationIds: ids }`, **replacing** the user's scope with the requested branch, then queries staff, incidents, safeguarding, complaints and other key figures with it); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:155-196` (safe today only because `buildExportPack` → `branchWhere` → `assertLocationAccess` runs and throws *before* the `Promise.all` that calls the context service); `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:154-158,605-611`
- **Current behaviour:** `GET /cqc-evidence-pack?locationId=<other branch>` is rejected only because an earlier, unrelated query happens to assert the branch. The context service itself would happily compute another branch's staffing, incident and safeguarding figures, because it overwrites the caller's scope rather than intersecting with it. QM-EVD-09 proposes rebuilding pack generation as a background job, which is exactly the kind of refactor (parallelising loaders, calling the context service from a worker) that would silently remove the protection.
- **Root cause:** Authorisation is performed once, implicitly, by whichever loader runs first, instead of each data-access function enforcing scope on its own inputs (no shared `ScopePolicy`, QM-GOV-09).
- **Why it matters:** A latent cross-branch disclosure of sensitive operational figures (safeguarding and incident counts) that a routine performance refactor would activate (OWASP API1, ASVS V4.1.3 "enforce on a trusted service layer for every request").
- **Enterprise fix:**
  - Validate `locationId` once at the controller/service boundary via `OrgScopeService.assertLocationAccess` and pass a *narrowed* `OrgScope` object (intersection of user scope and requested branch) to every loader; remove raw `locationId` parameters from context loaders.
  - Make `branchIds` intersect (`resolveListLocationIds`) rather than replace.
  - Unit tests per loader: called directly with an out-of-scope branch, each throws or returns nothing.
- **Acceptance criteria:**
  - [ ] `keyData` and `serviceDetails` called directly with a branch outside the user's scope return no data or throw (unit test, independent of `buildExportPack`).
  - [ ] No loader accepts a raw `locationId` without a scope object.
- **Related:** QM-GOV-09, QM-EVD-09, QM-EVD-27
- **Verified:** code-read + traced through call path

### QM-SEC-14 — Make authentication and authorisation deny-by-default instead of opt-in per controller and per route
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/app.module.ts:337-341` (only `ThrottlerGuard` is global; `JwtAuthGuard`/`PermissionsGuard` must be added per controller); `careflow-api/src/common/guards/permissions.guard.ts:64-66` (no permission metadata ⇒ `return true`); `careflow-api/src/cqc-mock-inspection/cqc-mock-actions-my.controller.ts:33,49-193` (authenticated, no permission; relies on an in-handler `accountKind` check); controllers without any guard: `files.controller.ts`, `body-map-video-file.controller.ts`, `health`, `careers`, `survey-unsubscribe`, `surveys-public`, `text-message-replies`
- **Current behaviour:** A new Quality controller or route is public unless the developer remembers `@UseGuards(JwtAuthGuard, PermissionsGuard)`, and authenticated-but-unrestricted unless they remember `@Permissions`. `PermissionsGuard` blocks Care-app and portal accounts only when a permission is declared, so a route without metadata is open to every account kind (`temporary_inspector`, `service_user`, `employee`) unless the handler checks. Today all Quality controllers do declare guards, but nothing enforces it.
- **Root cause:** Security is attached per route by convention rather than enforced globally with explicit exemptions.
- **Why it matters:** One missing decorator exposes special-category data publicly; reviews cannot prove completeness (ASVS V4.1.5 "fail securely", V1.4.4).
- **Enterprise fix:**
  - Register `JwtAuthGuard` and `PermissionsGuard` as `APP_GUARD`s; routes opt out only with `@Public()` (already supported) and must declare either `@Permissions`, `@AnyPermission` or an explicit `@AuthenticatedOnly({ accountKinds: ['user'] })`.
  - Change `PermissionsGuard` to deny when no metadata is present.
  - A test that enumerates every route from the Nest router and fails if a route lacks a declared policy, plus a list of approved public routes.
- **Acceptance criteria:**
  - [ ] Removing `@UseGuards` from a Quality controller still yields 401 for unauthenticated calls (e2e).
  - [ ] The route-policy test fails for any route without an explicit policy.
  - [ ] `my-cqc-actions` declares its allowed account kinds via metadata rather than an in-handler check.
- **Related:** QM-GOV-08, QM-SEC-10
- **Verified:** code-read

---

## Additions to existing items

- **QM-GOV-04** — New, easier vector: the email match is controllable by the *signed-in user themself*, not only by whoever edits HR records. `PATCH /auth/me` (`careflow-api/src/auth/auth.controller.ts:99-108`) changes the login email with only the current password, no verification of the new address, no session revocation and no security event (`auth.service.ts:515-564`). Any office user can therefore point their login at any colleague's staff email and read and complete that colleague's mock-inspection actions in their name, on a route that requires no permission at all. The same email match also drives branch scope, which is far worse (new item QM-SEC-01). The fix should land together with QM-SEC-01's identity and email-change controls.
- **QM-GOV-19** — Wider scope confirmed live (6 Dec 2026, unauthenticated `GET`): `/uploads/service-users/documents/store/…`, `/uploads/service-users/initial-assessments/<id>/…` and `/uploads/employees/compliance/…` all return 200 (service-user care documents, initial-assessment PDFs, staff compliance documents), as does `/files/uploads/…` for the same paths. So the deny list's gaps are not limited to `cqc-evidence` and policies. These folders also use `Date.now()-Math.random()*1e9` names (`service-user-document-store.controller.ts:62-66`), which are far easier to guess than UUIDs. An `.html` file in the document store is served as `text/html`, which makes the mount an XSS host too (QM-SEC-03). This supports Critical and argues for an allow-list mount (branding only) as the immediate structural step.
- **QM-GOV-20** — The audit trail is not just too coarse. It is an **unscoped disclosure channel**: full before/after snapshots of Quality records are readable org-wide by Manager, Care Coordinator and CQC Inspector through `audit_logs.read` (QM-SEC-02). Authorisation failures are not logged at all (QM-SEC-10). Severity should rise to High, because the granular-trail fix and the scoping fix share the same data-model change (location and classification columns on AuditLog).
- **QM-NOT-12** — Even with the proposed `confidentiality` field enforced in `visibleWhere`, the same notification text stays readable through `/audit-logs`, because `log()` stores `auditSnapshot(existing/updated)` (`cqc-notifications.service.ts:551-559,771-778`). The acceptance criteria should include "no notification free text in AuditLog readable without the source permission" (see QM-SEC-02).
- **QM-EVD-08** — Second leak path to the regulator login: the CQC Inspector role holds `audit_logs.read` (`prisma/seed.ts:1241-1247`), and mock-inspection action and settings changes are logged as full snapshots (`cqc-mock-inspection.service.ts:1745,1847-1848,1918-1919,2162`). The inspector can read internal mock actions with owner names without using the pack at all. Fix both together.
- **QM-EVD-27** — Severity challenge: should be **High**, not Medium. (1) The "Temporary Inspector" feature that looks like the time-boxed answer is a non-functional placeholder. Its sessions carry only `temporary_inspector.session` (`temporary-inspectors.service.ts:16,99-128`), which no endpoint accepts, and its "resident scope" refers to a hard-coded list of names in source (`temporary-inspectors/service-user-options.seed.ts:1-20`) rather than real service users. So the only working inspector path is the standing, non-expiring `CQC Inspector` role. (2) That role also holds `audit_logs.read` (QM-SEC-02). (3) It is branch-scoped by the email fallback, so it can widen its own scope (QM-SEC-01). (4) There is no MFA for it (QM-SEC-04). Standing, single-factor, self-widening external access to special-category data meets the High definition.
- **QM-EVD-09** — Rate and concurrency dimension: the only limit is the global 200 requests/min **per IP** (`app.module.ts:173-186`). With the default `trustProxyHops=0` behind Azure ingress, that bucket is shared by every user or meaningless. The pack route has no `@Throttle` or per-user cap. The same applies to mock PDF export, evidence export, reports and candidates (QM-SEC-09). The job redesign must also keep scope enforcement local to each loader (QM-SEC-13), or the parallelised context loaders will leak other branches' key data.
- **QM-EVD-17** — Upload type validation is weaker than the item states for risk to recipients. Legacy `.doc` (OLE2) is accepted on magic bytes alone (`cqc-evidence-upload.util.ts:19-22`), so macro-bearing documents pass. Any ZIP passes as `.docx`/`.xlsx` (`:23-30`), including documents with remote-template or external-link payloads. PDFs with embedded JavaScript are not inspected. All of these are redistributed to inspectors in ZIP packs. The scanning step should include content disarm (macro stripping, PDF JS removal), or at least rejection of macro/OLE content, not only AV signatures.
- **QM-GOV-09** — Scope semantics fail open for users with **no** branch: a branch-scoped role with `assignedLocationIds = []` (no grant, no email match, `users.service.ts:377-379`) still sees every organisation-wide record in every Quality module. Mock inspections and audits use `locationId null` (`cqc-mock-inspection.service.ts:402-407`, `quality-audit-scope.ts:11-18`). Evidence with `locationIds` empty passes the `NOT hasSome outside` filter (`cqc-evidence.service.ts:133-139`). Packs and the dashboard include org-wide mock ratings. The shared `ScopePolicy` should treat "no grant" as "no access" and require an explicit organisation-level grant for org-wide records.

## Out of scope / noticed elsewhere

- Service-user document store accepts any extension when the client declares an allowed MIME type, and serves the result publicly: `careflow-api/src/service-user-documents/service-user-document-store.controller.ts:52-70` (covered structurally by QM-SEC-03 / QM-GOV-19, but the module itself needs fixing).
- Form-builder icon upload accepts SVG (script-capable) into the public mount: `careflow-api/src/form-builder/form-builder.controller.ts:80-98`.
- Full-row audit snapshots likely exist in other sensitive modules too (incidents, safeguarding, HR), with the same unscoped `/audit-logs` exposure: `careflow-api/src/audit-logs/audit-logs.service.ts:483-541`.
- `DELETE /audit-logs` (clear all) exists behind `audit_logs.delete` (granted to Admin) and is blocked only by an environment flag shared with financial test resets: `careflow-api/src/audit-logs/audit-logs.controller.ts:37-45`, `audit-logs.service.ts:660-677`, `billing/financial-controls.util.ts:21-27`. Staging copies holding real data could have their audit trail wiped.
- Hard-coded resident names (apparently real people, one marked "PRIVATE") in source code: `careflow-api/src/temporary-inspectors/service-user-options.seed.ts:1-20` (DPC lens).
- Admin opens evidence previews with `window.open('', '_blank')` without `noopener` before loading the blob: `careflow-admin/src/features/cqc-evidence/hooks.ts:90-101` (low risk, same-origin blob).
- Client-side "audit" buffer of auth events, with emails and simulated IPs, persisted in `localStorage` (`care-admin-audit`): `careflow-admin/src/features/auth/audit.ts:1-30`.
- `PATCH /auth/me` is allowed for Independent-reviewer accounts (`@AllowIndependentReviewer`), so those external accounts can also change their sign-in email without verification: `careflow-api/src/auth/auth.controller.ts:99-103`.
