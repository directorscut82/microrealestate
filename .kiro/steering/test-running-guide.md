---
inclusion: always
---
# MRE — Test Running Guide

## STOP — pre-flight rule for any test work in this session

If your task involves writing new tests, modifying tests, or judging test coverage:

1. **Read the "MANDATORY pre-merge checklist for every new spec" section in this file FIRST.** Not later, not after authoring, NOW.
2. **A spec is not a spec until it has run green at least once on the live NAS.** Counting "tests authored" without running them is a documented multi-session failure pattern; don't repeat it.
3. **If you cannot run a spec to green in the same session** (because infra is missing, fixtures don't exist, the canonical seed doesn't fit your case) — BUILD THE INFRA FIRST. Mongo backdoor seeder, real PDF fixtures, ephemeral-realm-with-correct-signin pattern — all live in `tests/lib/`. Extend them; do not paper over their absence with stub specs.
4. **Real-data scenarios** (multi-property tenants, partially-corrupt legacy data, unusual PDF shapes) MUST seed via `mongoExec` direct insert, not via API POST. The API correctly rejects bad data — that's the point of validators. The point of the test is that the UI handles bad data that already exists in production.
5. The cycle "agent claims X tests written → agent runs them → 50% fail → agent says they're spec infra problems → next session repeats" has burned multiple weeks. The rule that breaks the cycle is "no claim of coverage without a green run."

## Two test surfaces

1. **Unit tests** — `services/<svc>/jest` per service. Run on local Node, no containers needed.
2. **E2E tests** — Playwright at `e2e-playwright/`, runs against the **live NAS** (not a local stack).

The old Cypress suite at `e2e/` was deleted in commit `e478a59` (May 2026). Don't look for it. The historic context is captured in [`documentation/E2E_TESTING.md`](../../documentation/E2E_TESTING.md).

## Definition of "done" (non-negotiable, READ FIRST)

**Nothing is "done", "fixed", "working", "shipped", or "verified" until a real Playwright browser drives the actual user flow end-to-end through deployed NAS UI and the assertions hold.** A green test suite is NOT proof of correctness. Five categories of evidence are required for every claim:

1. **A spec exists for the user flow** — not just the underlying API call, the actual click-by-click journey a landlord takes (open page → click button → fill form → submit → see result → re-open and verify).
2. **The spec asserts set-narrowing or value-delta** — not existence. `expect(rows).toHaveCount(N)` after a search, `expect(balance).toBe(grandTotal - paid)` after a payment. **`toBeVisible()` on a single row when the unfiltered list also contains that row is a tautology and does not count as coverage.** This is what spec 03 was for two months and what shipped the search bug.
3. **The spec exercises refetch resilience for any UI that holds state** — type → wait past staleTime / blur+focus / trigger mutation → re-assert state holds. React Query background refetch is the #1 footgun in this codebase; flows that don't simulate it haven't tested anything that matters in production.
4. **The spec runs against the deployed revision** — verify Portainer revision matches the commit BEFORE running the spec (see "Verifying a deploy" below). A spec that passes against stale code is worse than no spec.
5. **Manual browser spot-check of the same flow** — at least once per substantive change. Open the deployed app at http://192.168.0.96:1350/landlord/, sign in, do the thing the user would do. Five minutes of human use beats every test suite.

**No test counts as a pass if it was made green by:**
- Loosening assertions (`toBeTruthy()` on a status, `toBeVisible().or(...)` on outcomes that should be deterministic).
- Conditional pass-on-either-outcome (`if (patchHappened) annotate else assert button enabled`).
- Hacks like overly-long timeouts that mask races.
- Skipping an assertion because "the test itself was wrong" without writing the correct assertion in the same PR.
- Reverting to a baseline that "had this passing" without verifying the revert actually restores the user flow.

**No claim of "fixed" or "shipped" without:**
- Naming the spec(s) that prove it.
- Showing the green run output AND the deployed revision they ran against.
- A second pair of eyes (or workflow) that didn't write the fix doing the verification.

**These are the surfaces that MUST have refetch-resilience coverage** (the surfaces that have been bitten in production):
- Tenants index search by name / phone / email
- Tenants index filter chips (Lease running / Lease ended / archived toggle)
- Properties index search by name / atak / address / surface
- Properties index filter chips (vacant / occupied / by type)
- Buildings index search by name / address
- Buildings index filter chips (hasElevator / hasCentralHeating)
- Rents index search by tenant name / payment reference
- Rents index filter chips (notpaid / partiallypaid / paid)
- Payment dialog: open / fill / record / re-open / edit / delete / record again
- Express drawer: open / multi-tenant settle / verify each row
- Cross-page invalidation: record on /rents → /dashboard / /accounting / /tenants/:id within same session

If you ship a change to any of those surfaces and the spec covering it doesn't exist or doesn't assert refetch resilience, **write the spec in the same PR or the change is not done.** This is the rule that would have caught the search/filter bug on day 1 instead of day 3.

## Search / filter scenario catalog (REQUIRED coverage)

The bug that shipped on suite #6 and lived through 12 suite runs was caught by zero of 155 tests because the canary asserted `toBeVisible()` on a row that was visible in the unfiltered list anyway. The catalog below MUST be implemented as actual specs. Each one is a separate `test(...)` block.

### Tenants index (`/[org]/tenants`)

1. Type 6 chars of a phone1 → list narrows to 1 row by `toHaveCount(1)` (NOT `toBeVisible`). Assert a known non-matching tenant is `not.toBeVisible`.
2. Type 6 chars of a phone1, wait 30s past React Query staleTime → list still shows the same 1 row. Assert search input still has the typed text.
3. Type a substring in name → list narrows. Then trigger a mutation in another tab (or `page.evaluate(queryClient.invalidateQueries)`) → list still narrows.
4. Type, then click "Lease running" filter chip → list narrows further (filter AND search compose). Assert toHaveCount.
5. Click "Lease running" filter chip with empty search → list filters by status. Toggle off → full list returns.
6. Click "Lease ended" filter chip when 0 tenants are terminated → list shows empty state.
7. Click "Show archived" toggle → archived tenants appear. Toggle off → archived disappear.
8. Type a substring, click on a tenant card → navigate to detail. Click Back → search input still populated, list still narrowed.
9. Type a query that matches 0 tenants → empty state visible, paginator absent.
10. Type, then clear the input → full list restored.

### Properties index (`/[org]/properties`)

11. Type 4 chars of property name → list narrows by toHaveCount.
12. Type 4 chars of `atakNumber` → list narrows.
13. Type 4 chars of `address.street1` → list narrows.
14. Type a 2-digit `surface` value → list narrows.
15. Click "vacant" filter chip → only vacant properties (server `status='vacant'`).
16. Click "occupied" filter chip → only occupied.
17. Click an apartment-type filter (e.g. "apartment") → only that type.
18. Click multiple filter chips (multi-select) → AND'd filter.
19. Type a substring + click a filter chip → both apply, count is intersection.
20. Type, navigate to detail, Back → state preserved.
21. Type → wait past staleTime → search still active.

### Buildings index (`/[org]/buildings`)

22. Type 3 chars of building name → toHaveCount narrows.
23. Type a city → narrows.
24. Click "hasElevator" filter chip → only buildings with elevator.
25. Click "hasCentralHeating" filter chip → only those with heating.
26. Both chips selected → intersection.
27. Type + chip → both apply.
28. Type → trigger refetch → narrowing holds.

### Rents index (`/[org]/rents/:yyyy.mm`)

29. Type tenant name in search → row narrows.
30. Click "In arrears" filter chip → only `status='notpaid'` rows.
31. Click "Partially settled" → only `status='partiallypaid'`.
32. Click "Settled" → only `status='paid'`.
33. Multi-select 2 status chips → union.
34. Type a payment reference → row matching that reference is shown.
35. Type, then record a payment via the cash icon → after drawer closes and rents refetch, search input still populated AND the row reflects the new payment AND list still narrowed.
36. Type, navigate to next month, navigate back → search preserved.
37. Click filter chip → record a payment that flips status of one tenant → that tenant's row leaves the filtered list (status changed) → assert.

### Cross-surface (where the bug actually compounds)

38. Tenants page filter active → record a payment for the FIRST tenant in the filtered list (via the row's cash icon if exposed there, or via deep-link to /rents) → return to /tenants → filter still active.
39. Open Express drawer with rents-page filter active → only filtered tenants appear in Express list.
40. Search active on tenants → click a tenant → terminate them → Back → tenant either still in filtered set (if filter doesn't include status) or removed (if it does). Either way, deterministic, asserted.

The catalog targets ~40 distinct scenarios. Group them into specs `25_search_filter_tenants.spec.ts`, `26_search_filter_properties.spec.ts`, `27_search_filter_buildings.spec.ts`, `28_search_filter_rents.spec.ts`, `29_search_filter_cross_surface.spec.ts` to parallelize and keep file sizes manageable. Each spec must use `toHaveCount` / `not.toBeVisible` set-narrowing assertions, NOT `toBeVisible` on a single matching row.

These scenarios are NOT optional. If you change anything in `ResourceList/List.js`, `SearchFilterBar.js`, or any consumer's `_filterData`, the relevant scenarios from this catalog must run green against the deployed revision before the change ships. If they don't exist yet, write them in the same PR.

## Rules (non-negotiable)

1. **Never weaken assertions to make a test pass.** If a test fails, decide whether it's a real app bug or a real test-shape problem before touching anything. Both fix paths exist; "delete the assertion" is not one of them.
2. **Never call `cy.resetAppData()` or `DELETE /api/reset` against NAS.** The endpoint doesn't exist on NAS (resetservice isn't deployed) but if it did, it would wipe production data.
3. **The mandatory mongodump backup must run before every Playwright invocation.** The backup script (`e2e-playwright/backup-nas-before-tests.sh`) exits non-zero on any failure; the runner refuses to start if a valid archive isn't on disk in `e2e-playwright/backup/`.
4. **Test data lives in a dedicated realm** (`CYPRESS-TEST-DO-NOT-USE`) under a bot account. Credentials are in `.secrets/cypress-test-account` (gitignored). Specs scope all writes by `realmId`.
5. **Status assertions on every awaited HTTP response.** `expect(resp.status(), 'descriptive label').toBe(200)` — never `toBeTruthy()` on a status. A 422 silently passing `cy.wait('@alias')` is what made the old Cypress suite useless.
6. **Round-trip read-back after every write.** Edit → submit → re-open the dialog or re-GET the resource → assert the value is what you submitted. Saving and rendering are two failure modes; assert both.
7. **No arbitrary `waitForTimeout(N)`.** Wait on `page.waitForResponse(...)`, locator visibility, or `expect.poll()`. If you need a wall-clock wait, you have a real race condition in the app — surface it, don't paper over it.

## Running E2E tests

### Prereqs (one-time)

- `~/Development/microrealestate/.secrets/portainer-token` — Portainer API token used by the backup script.
- `~/Development/microrealestate/.secrets/cypress-test-account` — bot account credentials (realm `CYPRESS-TEST-DO-NOT-USE`). Created by the harness; if missing, ask before regenerating.
- `~/Development/microrealestate/.secrets/landlord-account` — the REAL landlord realm credentials. Read-only inspection only; see below.
- The NAS must be reachable on LAN (`http://192.168.0.96:1350`).

### NEVER hardcode credentials in a spec or a doc

`.secrets/` is gitignored; this repo is **public**. Every credential is read from
a `.secrets/` file at run time and reaches specs as an env var —
`playwright.config.ts` parses `.secrets/cypress-test-account` and exports
`TEST_EMAIL` / `TEST_PASSWORD` / `TEST_ORG_NAME`. ~40 specs already do this;
match them. A plaintext password in a tracked file was published for 63 days
because this rule was not written down.

### You CAN drive the user's REAL realm with Playwright — do it for any "verify the actual surface" ask

Do NOT claim "I can't log in to the real account" — that is FALSE and has wasted the user's trust. The real realm (`landlord`) signs in with **email + password**, not Google-only OAuth. Credentials live in `.secrets/landlord-account` (`EMAIL` / `PASSWORD` / `REALM`) — read that file at run time, never paste its contents into a spec. The canonical signin:

```ts
// Load from .secrets/landlord-account (NOT the config's TEST_* vars — those are
// the bot realm). dotenv.parse it in the spec, or export it before the run.
const EMAIL = process.env.LANDLORD_EMAIL!;
const PASSWORD = process.env.LANDLORD_PASSWORD!;
await page.goto('signin');
await page.locator('input[name=email]').fill(EMAIL);
await page.locator('input[name=password]').fill(PASSWORD);
await page.locator('button[type=submit]').click();
// then, if landed on the org chooser:
await page.locator('[data-cy=organizationCard]').first().click();
await page.waitForURL(/\/dashboard/);
```

```bash
# one-liner to export them for a scratch inspection run
set -a; . ./.secrets/landlord-account; set +a
LANDLORD_EMAIL="$EMAIL" LANDLORD_PASSWORD="$PASSWORD" yarn playwright test tests/_inspect.spec.ts
```

Gotchas learned the hard way:
- **URL shape is `/landlord/<locale>/<org>/...`** — the realm slug is `landlord` and the locale `el` is a SEPARATE segment (`/landlord/el/landlord/dashboard`). Parse the org as the segment immediately before `/dashboard`, not the first segment after `/landlord`.
- The owner card on `/owners` navigates via `router.push` (NOT an `<a href>`), so `a[href*="/owners/"]` finds 0 — click by visible text (`text=/ΔΟΚΙΜΗ ΒΗΤΑ/`) instead.
- To read a surface's real data, intercept the XHR: `page.waitForResponse(r => r.url().includes('/api/v2/dashboard'))` then `.json()` — far more reliable than scraping DOM.
- Keep inspection specs **read-only** (no writes) and prefix them `_`. ⚠️ **The `_` prefix is a naming
  convention only — the runner does NOT treat it as scratch.** This line used to claim it did, which is
  false and dangerous: `playwright.config.ts` sets only `testDir: './tests'` (no `testIgnore`,
  `testMatch`, `grep` or `grepInvert`), so a bare `npx playwright test` / `yarn test:nas` collects every
  `_*.spec.ts` too and runs it against the **live NAS**. Measured 2026-08-02: 484 tests across 142
  files, ~87 of those files untracked scratch. Always pass explicit paths — run one with
  `yarn playwright test tests/_inspect.spec.ts --reporter=line`.
- This is REQUIRED, not optional, whenever the user says "check the surfaces with my account" or reports a visual bug: drive it, screenshot it (`page.screenshot({path, fullPage:true})`), READ the screenshot, and report what you actually saw before changing code.

### Backup + run the full suite

```bash
cd /Users/epitrogi/Development/microrealestate/e2e-playwright
export PATH="/usr/local/opt/node@20/bin:$PATH"   # required

# COUNT the fleet, don't trust a number in a doc (this block said "38 specs,
# 00..50" long after it stopped being true):
git ls-files 'tests/*.spec.ts' | wc -l    # tracked, numbered specs
ls tests/*.spec.ts | wc -l                # on disk, incl. untracked scratch

# ⚠️ `yarn test:nas` chains backup-nas-before-tests.sh && `playwright test` with
# NO path filter, and the config excludes nothing — so it also runs every
# untracked tests/_*.spec.ts against the LIVE NAS (484 tests / 142 files as
# measured 2026-08-02). To run the real fleet, pass explicit paths:
bash ./backup-nas-before-tests.sh
npx playwright test --project=chromium $(git ls-files 'tests/[0-9]*.spec.ts')
# The whole fleet takes minutes, not seconds — usually run one spec at a time.
```

### Run a single spec

```bash
cd /Users/epitrogi/Development/microrealestate/e2e-playwright
bash ./backup-nas-before-tests.sh
yarn playwright test tests/01_expense_edit.spec.ts --reporter=list
```

The backup is required even for a single spec. Don't skip it.

### Open the Playwright UI

```bash
cd /Users/epitrogi/Development/microrealestate/e2e-playwright
yarn test:nas:ui
```

Useful for selector-debugging. Same backup gate.

### Open a failure trace

When a spec fails, Playwright drops a trace at `e2e-playwright/test-results/<spec>/trace.zip`.

```bash
cd /Users/epitrogi/Development/microrealestate/e2e-playwright
yarn playwright show-trace test-results/01_expense_edit.../trace.zip
```

Trace UI shows DOM at every step + network + console — usually enough to identify the failure mode in 30 seconds.

## Writing a new spec

Use the canonical example: `e2e-playwright/tests/01_expense_edit.spec.ts`. The pattern is:

1. **Arrange** — call an `ensureSeedX` helper from `tests/lib/api.ts` to set up test data idempotently. Add a new helper if no existing one fits; don't inline 50 lines of seed code per spec.
2. **Act** — sign in via UI (or call `getAccessToken` for API-only specs), navigate, perform the user action.
3. **Assert** — status code on the response, then a round-trip read-back of the persisted state.

### MANDATORY pre-merge checklist for every new spec — DO NOT SKIP

This rule exists because the agent has a documented multi-session pattern of authoring specs that **never run cleanly on real data**, then claiming "X tests authored" as if that were coverage. Specs that pass-on-paper but fail-on-execution are worse than no specs because they create a false sense of safety. **A spec is not a spec until it runs green at least once on the live NAS against the canonical test realm.**

For every NEW spec file, in the same session you author it:

1. **Run the spec against deployed NAS** (`yarn playwright test tests/<file>`). Every test must either PASS or be explicitly marked `test.fixme(...)` with a one-line reason. **Author-time pass count is the only number that counts — counting "tests written" without running them is forbidden.**
2. **If a test fails, classify it before adding any new test:**
   - **App bug** → fix the app code in the same PR; re-run.
   - **Spec infra missing** (e.g., needs a fixture helper that doesn't exist, a backdoor seeder, a real PDF fixture, mongo direct access) → BUILD THE INFRA FIRST, then re-run. Do NOT ship a spec that depends on infra you didn't build.
   - **Wrong selector / timing** → fix the spec; re-run.
   - **Setup pattern broken** (e.g., signs in to account A but creates ephemeral realm B that A can't see) → fix the pattern across ALL specs that share it; re-run all of them.
3. **Required helpers — use these or extend, never re-implement inline:**
   - `getAccessToken(request)` — authenticator signin
   - `ensureSeed(request)` — base realm + building + expense (CYPRESS-TEST-DO-NOT-USE realm)
   - `ensureSeedRichBuilding`, `ensureSeedLeasedTenant`, `ensureSeedLeasedTenantWithPayment` — common shapes
   - `mongoExec(script)` from `tests/lib/mongoExec.ts` — direct mongo readback / backdoor seeding for cases the API can't express (e.g., creating a tenant with intentionally-invalid data so a "missing-fields" warning can be tested). Returns `null` if `.secrets/portainer-token` is missing — handle that branch with `test.skip(!result, '...')` rather than throwing.
4. **Real-data scenarios are required for any spec touching:**
   - PDF parser (Greek leases, E9) — ⚠️ **`e2e-playwright/fixtures/pdfs/` does not exist** and this line invented it (`documentation/E2E_TESTING.md` explicitly says not to reference it). The real fixtures are redacted **text** dumps under `services/api/src/__tests__/fixtures/e9/`, exercised by jest; the Playwright specs (`33_import_extend_lease`, `45_round1_pdf_import`) mock `POST /api/v2/tenants/import-pdf` via `page.route()` and assert the review-dialog behaviour, not the parser. Do not commit real bill/lease PDFs to the repo — it is public, and those are a live account's tax documents. Tests that "would parse a PDF" without an actual fixture still do not count.
   - Real-tenant data shapes (multi-property, co-tenants, partial-data legacy rows) — seed via `mongoExec` direct insert, not via API POST (which validators correctly reject). The point of the spec is to verify the UI handles the bad-data case it must already cope with in production.
5. **Anti-patterns that cause silent test rot — REJECT in review:**
   - Tests that create an ephemeral realm but sign in with the canonical account → canonical account can't see ephemeral data, every assertion fails. If a spec needs ephemerality, sign in to the ephemeral realm, OR don't use ephemeral realms.
   - Tests that try to POST data the server validator rejects (intentional bad-data fixtures) — use `mongoExec` instead.
   - Tests that mock the network for a UI flow that exists to catch real-network bugs — drive the real endpoint or skip the test.
   - Tests with `{ ... }` placeholder bodies, `// TODO: implement`, or function stubs without `expect()` — these are not tests, they're scaffolding.
   - Tests counted in a "X tests added" claim that have not passed at least once on the live NAS.
6. **A jest/API test is NEVER sufficient sign-off for a bug the user hit in the UI.** If the reported symptom was observed in the browser (a button that fails, a wrong amount on screen, a toast, an express/payment/import flow), the fix is NOT verified until a **Playwright browser spec drives that exact flow in Greek (`/el/...`), passes on the live NAS, AND the agent has opened the resulting screenshot and confirmed the rendered state.** An API-contract test (`request.post(...)` asserting HTTP 200) proves the server; it does NOT prove the user's button works, and reporting it as "verified" is the documented multi-session failure. Do not tell the user to "click it yourself to confirm" — that IS the agent's job. Anchor: `tests/63_express_past_month_ui.spec.ts` (drives signin → past-month rents page → «Έξπρες εξόφληση» drawer → «Εκτέλεση» → asserts 200 + persisted payment + zero error toasts, and the screenshots are read).

### When a previously-passing spec starts failing

The spec is the source of truth, not the app. If a spec that was green last week is red today:

1. Classify per step 2 above.
2. If app bug — fix the app; do not weaken the assertion.
3. If spec infra drifted (e.g., the realm got polluted, a fixture leaked) — fix the cleanup, not the spec.
4. If the test is genuinely stale (the feature was intentionally removed) — DELETE the spec. Don't disable it with `test.skip` and forget; that compounds.

### Test categories — UI vs API-only

- **UI specs** drive the browser: `await page.goto(...)`, `page.locator(...)`, `page.waitForResponse(...)`. Use when the bug is in the form-to-API wiring (e.g., RHF dropping a field).
- **API specs** call `request.newContext()` then `apiCtx.post/patch/get(...)`. Use when the bug is purely server-side (validators, auth guards, response shape). Same harness, no browser, ~10× faster per spec.

### Common URL gotcha

The Playwright `baseURL` ends with `/landlord/` (trailing slash matters — without it, `goto('signin')` would replace the `/landlord` segment instead of appending). The `[organization]` URL segment is the realm **name** (not its `_id`); use `encodeURIComponent(realmName)` because the test realm name contains dashes.

### Common API gotcha

The API's `_stringToDate` parser is strict on `DD/MM/YYYY`. ISO `YYYY-MM-DD` will return 422 with `Invalid date: ...`. Use the `toDDMMYYYY` shim in `lib/api.ts` for any date field on tenant/lease/property POSTs.

## Running unit tests

> **⚠️ The suite requires node@20.** `services/api` is `type: module`; the system node has drifted to v25, which breaks jest with `ERR_REQUIRE_ESM` on the winston mock the moment any suite imports `@microrealestate/common` (i.e. nearly all of them). node@20 is installed at `/usr/local/opt/node@20/bin/node`. Running `npx jest` under v25 will fail — this is NOT a code problem, it is the node version. (Infra repaired in commit `a6fd2567`.)

```bash
export PATH="/usr/local/opt/node@20/bin:$PATH"
cd services/api && node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --no-coverage
```

(The `test` npm script is `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js`, so `yarn workspace @microrealestate/api test` works too — but only under node@20.)

Per-service jest, no Docker. **This is the one dated baseline in the repo — every other figure in
every other doc has been deleted in favour of the command, because a snapshot number reads as current
for months.**

Full suite, measured **2026-08-02** with the command above: **883 passed / 17 skipped / 900 total,
54 of 55 suites passed + 1 skipped suite** (e9parser, skipped when the /tmp fixtures are absent),
0 failed, 12.74s. 55 api test files on disk.

Growth: 431 (May) → 609 (June) → ~628/644 (July 1) → 875 (July 31) → 883 (Aug 2). **Re-run to get the
live count.** A count that DROPS is not automatically a regression — a deleted duplicate, a `.skip`, or
an untracking can each do it — but it is never a pass either: find out which one it was.

**Jest mock infra (don't regress this):** the winston / express-winston / jsonwebtoken mocks are `.cjs` (`services/api/src/__mocks__/*.cjs`) mapped via `moduleNameMapper` — a `.js` mock is loaded as ESM under `type: module` and the real CJS express-winston cannot `require()` it. `jest.mock`-using suites need `import { jest } from '@jest/globals'` (jest is not an ambient global under ESM). Factory-mock suites (`realmmanager.test.js`, `propertymanager.classifyExpense.test.js`) use `jest.unstable_mockModule` + dynamic `import()` inside `beforeAll`. ESM test files use `import.meta.url`, not `__dirname`.

**Mock-factory trap — a factory that spreads `...real` still carries the real singletons.** A `jest.unstable_mockModule('@microrealestate/common', () => ({ ...real, Collections: fake }))` looks conservative but leaks the genuine `Service` singleton. The suite stays green until *a later, unrelated commit* adds a `Service.getInstance()` call to an exercised path — then it breaks with an error that points at the new commit, not at the mock. (Hit in `mediumBatch.test.js`, 2026-07.) Enumerate the exports the code-under-test actually imports and mock each explicitly. Same root cause as the `ShareBasis` breakage noted in CLAUDE.md: **a factory mock must provide EVERY export the module under test imports**, or you get `SyntaxError: does not provide an export named 'X'`.

### A new schema field needs a rebuilt shared library

`services/api` loads the Mongoose schemas from `services/common/dist`, not from
`services/common/src`. The schemas are strict: a field the BUILT schema does not
declare is dropped on save without an error. So after adding a field to a collection:

- rebuild the library before running anything that saves (`yarn lint` does it, the
  commit hook included; `tsc --noEmit` does not), and restart a running api;
- write one test that puts the field through the REAL model
  (`new Collections.X({...}).toObject()`), next to the plain-object tests.

Watched on 2026-11-23: a new mark on building rows (`carry`) was set by the statement
save and never stored, because the local api ran a `dist` from before the field
existed. Every unit test was green — they exercise plain objects — and the feature
did nothing. The first end-to-end run on the laptop caught it; `chargeCarry.test.js`
(«the mark on a building row, through the real schema») now pins it. CI and the
images build `types → common → api` in order, so a deploy is not affected; a laptop
is.

### Mutation-test your own regression tests

A new test that passes proves nothing — it may be asserting something that was already true, or nothing at all. Before claiming a test covers a fix: **break the fix on purpose and confirm the test fails, and that the RIGHT subset fails.**

Procedure (used on all four 2026-07 audit fixes):

1. `cp` the source file to `/tmp/<name>.bak`.
2. Introduce one mutant that neuters exactly one property of the fix (return early; revert a threshold; drop a rounding; add the behavior to a path that must NOT have it). Mark it `// MUTANT` so it's greppable.
3. Run the suite. **Record which tests fail.** The count and the identity both matter: 4 mutants on the overpay fix killed exactly 4 / 1 / 2 / 1 tests respectively, each the intended subset — that is what proves the *other* tests aren't vacuously green.
4. Restore from the backup and `grep -c MUTANT` → must be 0.

A mutant that kills *nothing* means the test is decoration. A mutant that kills *everything* means the tests aren't isolating behavior. Both are findings.

**Corollary — when your own new test fails, suspect the code first.** The overpay threshold was written as `> 0.005` (copied from the shortfall tolerance) and the new one-cent-split test caught it. The fix was to the code, not the assertion. Editing a fresh test to match the code you just wrote destroys the only independent check you had.

**Notable suites:**

- `src/businesslogic/__tests__/rent.test.js` — full computation pipeline (taskBase → taskDebts → taskDiscounts → taskVATs → taskBalance → taskPayments → taskTotal)
- `src/businesslogic/__tests__/dashboardManagerComputePaidByBucket.test.js` — round-3i accuracy: walks `rent.payments[]` with allocation-aware spreading or oldest-debt-first auto-spread, distributes per `rent` / `charges` / `building:<type>` buckets. Run when changing `dashboardmanager.ts:_computePaidByBucket()` or the rent-pipeline category mapping.
- `src/businesslogic/__tests__/contract-freeze-past-unpaid.test.js` — past-unpaid-month freeze (term-based `_isFrozen`).
- `src/__tests__/managers/paymentEdgeCases.test.js` — settlement edge cases, allocation surplus, partial-payment carry-forward. (Manager tests live under `src/__tests__/managers/`, not `businesslogic/__tests__/`.)
- `src/__tests__/expenseBreakdown.test.js`, `buildingChargesScenarios.test.js`, `buildingChargesGroupCarrier.test.js`, `repairCharges.test.js`, `moneyFlowLifecycle.test.js`, `validators.test.js` — building-expense allocation + vacant-owner billing + allocation validators.

Imports in the test files reference the **source** TS files (`../../managers/dashboardmanager.js`); jest resolves them through `@swc/jest`, no separate build step needed.

## Production database protection

E2E tests target the **live NAS**, but writes are scoped to a dedicated test realm. Three independent layers prevent collateral damage to your real data:

1. **Pre-test mongodump backup** — runs before every spec invocation; archive saved to `e2e-playwright/backup/mredb_pre_test_<ts>.archive`. Backups are local-only (gitignored).
2. **Realm scoping** — every API call from a spec carries `organizationid: <test_realm_id>`. The test account is the only admin of that realm and has zero membership in your real org.
3. **Discipline** — never POST `DELETE /api/reset` from a spec. The endpoint isn't deployed on NAS, but the harness has no business calling it regardless.

If a spec ever appears to write to your real data: **stop, restore from the most recent backup**:

```bash
finch cp e2e-playwright/backup/<archive> mongo-container:/tmp/restore.archive
finch exec mongo-container mongorestore --archive=/tmp/restore.archive --drop
```

(On NAS, replace `finch exec` with the Portainer container-exec API or SSH.)

## Discipline rule audit (when reviewing a spec)

Before merging a new spec, grep it for:

- `cy.wait(` — should be 0 occurrences (Cypress-ism, the file should use Playwright APIs).
- `waitForTimeout(` — should be 0; if present, the author is papering over a race.
- `\.toBeTruthy\(\)` on a `.status()` — should be 0; demand a numeric status.
- A `page.waitForResponse(...)` that isn't followed by an `expect(resp.status(), ...).toBe(...)` — that's a toothless test, the old Cypress trap.
- `force: true` on a click — should be 0; if a click is unstable, find the real cause (viewport, hidden parent, animation).
- `hasText: '<tenantName>'` on a span locator — substring-match. Use `:text-is("<tenantName>")` instead. **The June 2026 substring-trap incident**: when spec 19 leaves `E2E-LeasedTenant-B` in the realm, a `hasText: 'E2E-LeasedTenant'` selector matches the *wrong* tenant first; the dialog opens on B, the seed clear-PATCH targets A, and every assertion downstream is wrong.
- `moment(date, 'YYYY-MM-DD', true)` next to a `moment.utc(other, ...)` — timezone mismatch. Both anchors must use `.utc(...)` OR neither.
- `getUTCMonth()` next to a URL navigation that uses `getMonth()` — the seed and the test's UI navigation must agree on which month they target.

## Suite-level realm hygiene

E2E tests target the live NAS. The realm `CYPRESS-TEST-DO-NOT-USE` accumulates state across runs:

- `ensureSeedLeasedTenant` is idempotent on tenant *creation* but does NOT reset all fields on every run. If a prior spec set `terminationDate`, `guarantyPayback`, etc., those persist.
- The Mongoose update path doesn't `$unset` when you PATCH a field with `null` — `_stringToDate(null) → undefined → setOps drop the field → Mongoose preserves existing value`. Workaround for stuck state: drop into mongo directly:

```bash
PT=$(cat .secrets/portainer-token)
MONGOID=$(curl -s "http://192.168.0.96:9000/api/endpoints/3/docker/containers/json?all=true" \
  -H "X-API-Key: $PT" | jq -r '.[] | select(.Names[0] | test("mongo")) | .Id')
PAYLOAD=$(jq -n '{
  AttachStdout: true, AttachStderr: true,
  Cmd: ["mongo", "mredb", "--quiet", "--eval",
        "printjson(db.occupants.updateOne({_id: ObjectId(\"<TID>\")}, {$unset: {terminationDate: \"\"}}))"]
}')
EXEC=$(curl -s -X POST -H "X-API-Key: $PT" -H "Content-Type: application/json" \
  "http://192.168.0.96:9000/api/endpoints/3/docker/containers/$MONGOID/exec" \
  -d "$PAYLOAD" | jq -r .Id)
curl -s -X POST -H "X-API-Key: $PT" -H "Content-Type: application/json" \
  "http://192.168.0.96:9000/api/endpoints/3/docker/exec/$EXEC/start" \
  -d '{"Detach":false,"Tty":false}'
```

The mongo container ships mongo 4.4's legacy `mongo` CLI (not `mongosh`). Database is `mredb`. Collection is `occupants` (Mongoose-side, the model name is `'Occupant'`; even though TypeScript types call it `Tenant`).

## Verifying a deploy actually landed before running E2E

`yarn deploy:nas` is a foreground script that orchestrates merge-to-nas → push → CI wait → image pull → Portainer stack update → container revision verification. If you background it (`& yarn deploy:nas`), bash returns exit 0 the instant it backgrounds — the actual deploy may still be in CI wait for ~5 minutes. **Never run E2E against a stale revision.**

```bash
# Always verify the NAS runs what the commit you pushed builds (exit 0 = it does):
node scripts/ci-images.mjs nas
```

Since 2026-11-28 a push builds, and a deploy replaces, only the images whose sources changed, so
the containers do NOT all carry the same revision label any more, and a container whose label is
older than HEAD can be exactly up to date. Do not compare labels by eye: the command compares each
container's revision with HEAD over the files its image's Dockerfile copies, and prints
`<app> <revision> fresh|behind`. Every line must say `fresh` before re-running tests.

## Known stable failures — the list is STALE; re-measure before trusting it

⚠️ **This section was a June-2026 snapshot and three of its four entries had been fixed in the
specs without anyone updating it** (audited 2026-08-02 by reading each spec). A stale
known-failures list is worse than no list: it tells you to ignore a failure that is now a real
regression. Only one entry survives.

**Still true:**

- **spec 17 C28 `double-clicking Record does not double-fire PATCH`**
  (`e2e-playwright/tests/17_payment_combinatorial.spec.ts:912`) — flaky timing race against the
  80ms `submittingRef` fallback in `NewPaymentDialog.js:88-93`. Don't tighten the timeout (see
  AGENTS.md "saga"); accept the flake.

**Withdrawn (the spec was fixed; a failure here is now a REAL signal):**

- **spec 03 `tenant search by partial phone1`** — was resolved in `5cc27004`; the whole entry was
  archaeology about an `e11a4bc8` race that no longer applies.
- **spec 15 S36/S37** — the doc said the dates were hardcoded to "month end" and would fail on
  days 1–22. They are computed dynamically now (`15_payment_matrix.spec.ts:724` and `:742` build
  from `new Date(Date.UTC(...))`), and `c2f1f9af` split off `S37b` for the outside-the-cushion
  case. The prescribed fix had already been applied.
- **spec 19 L06** — the doc said the assertion needed to PATCH the next month. The spec
  (`19_lifecycle_ui_scenarios.spec.ts:804`) already forces recomputation via a tenant PATCH and
  polls `paymentTerm` (the CURRENT month, from `ensureSeedLeasedTenantWithPayment` in
  `tests/lib/api.ts:932`) — hardened in `3f8e44ea`. Note the spec title still says "next-rent",
  which is what made this entry read as unfixed; the title is wrong, the assertion is right.

If a failure appears outside the one surviving entry, treat it as a real regression — **and if you
find an entry here that no longer matches the spec, delete the entry rather than working around
it.** Every stale line in this list is a live instruction to ignore a real failure.

## Behaviours verified correct as-is — do NOT "fix" these

Each item below is a deliberate design decision that an agent has previously mistaken for a bug and
tried to "fix". They were confirmed correct during the May–June 2026 audit waves and re-anchored to
code on **2026-08-02**. This is not a dated snapshot — it is a standing do-not-touch list, and each
entry names the probe to re-run if you think you've found a counterexample.

**Every entry cites a symbol or a grep, not a bare line number** — the `_isFrozen` entry below was
pointing at `:315` long after the function moved to `:472`, and two places in
`documentation/DEFERRED_DECISIONS.md` copied that dead anchor. Cite the symbol.

- **What a closed month BILLED is frozen; what it CARRIES IN is not** — `_isFrozen`
  is purely TERM-based (Tier I-1, commit `2ad674cc`): a future term is never frozen,
  a PAST term is always frozen (paid OR unpaid), and the current term is frozen only
  if fully paid (`_isFullyPaid`). A frozen month's line items, payments and note are
  never re-priced by a later edit. This guard is intentional and load-bearing: do not
  thaw it.
  Since 2026-11 (owner decision, `documentation/DEFERRED_DECISIONS.md` D-8) the
  carried balance of a frozen month FOLLOWS the month before it, in two situations
  only: a payment, write-off or extra charge saved on an older month (`payTerm`),
  and lease dates edited so that closed months were added or removed in front of it
  (`update`). Never floored at zero: an overpayment on an older month is a credit
  for the months after it. Every other recompute leaves every closed month exactly
  as stored (the exceptions are damaged rows that exist on no realm today, listed
  under D-8). Before "fixing" a later month that moved after a payment on an older
  one, read `contract-carry-through-closed-months.test.js`; before "fixing" a
  negative «Προηγούμενο υπόλοιπο», read `expressCreditCarry.test.js`.
  Find the functions with
  `grep -n '_isFrozen\|_isFullyPaid\|_followPreviousRent' services/api/src/managers/contract.ts`
  rather than trusting a line number (this entry once pointed at `:315` long after
  the function had moved).
  **A share of a building charge for a closed month is NOT added to that month** —
  it is billed on the tenant's next open month, as a line that says which month it
  is for (2026-11-23, DEFERRED_DECISIONS D-10; `1_base.ts` `_carriedInto`,
  `tests/69_bill_charge_closed_month.spec.ts`). Before that it reached no rent at
  all. Do not "fix" the line by moving it back to its own month, and do not store
  the month it is billed on: where it is billed is worked out from the ledger every
  time, on purpose (`building-charge-carried.test.js` says what a stored month
  broke).
- **`submittingRef` 80ms reset fallback** — load-bearing. It lives in
  `webapps/landlord/src/components/payment/NewPaymentDialog.js:79-94` (the
  OUTER dialog — `grep -rn submittingRef webapps/landlord/src` confirms it
  is NOT in `PaymentTabs.js`, which several docs implied). Several attempts
  to tighten or remove this timeout broke the entire dialog flow. The C28
  double-click race remains a known test flake; accept it. See AGENTS.md
  "saga" section.
- **Greek lease parser, IRIS QR generation, RF payment codes** — covered
  by the manager unit tests under `services/api/src/__tests__/managers/`
  (`greekleaseparser.test.js` 20 tests, `e9parser.test.js` **14**, `contract.test.js`
  17, `inferPropertyType.test.js` 23 — measured 2026-08-02 with
  `grep -cE '^\s*(it|test)\(' <file>`). Don't rewrite the parser regexes
  without re-running those.
- **Frontend store reactivity (`InjectStoreContext` /
  `useSyncExternalStore`)** — current shape (subscribe + notify, plain
  classes) is a deliberate replacement for MobX. Don't reintroduce
  `mobx` or `mobx-react-lite`.
- **`destructUrl()` port handling and CORS origins are TWO separate
  mechanisms** — don't conflate them (this entry used to).
  `destructUrl()` (`services/common/src/utils/url.ts:9`) returns
  `domain = url.host` so the port is preserved — but note it still
  collapses a 3+-label hostname to its last two labels (`:13-20`), which
  is exactly why CORS stopped using it. `configureCORS()` lives in
  **`services/gateway/src/index.ts:65`** (not in `common`) and deliberately
  bypasses the helper: it takes `new URL(DOMAIN_URL).host` directly
  (`:87-90`), falling back to `destructUrl` only on a malformed URL
  (`:95`). It also regex-escapes each domain and anchors the pattern
  (`:104-110`) so `attacker.com.example.com` can't slip past.
  `APP_DOMAIN=host:port` (comma-separated) is the multi-origin allowlist
  for NAS deploys, not a bug workaround.
- **Dashboard pie tooltip layout** — kept as 3-column table per round-3o
  decision. ⚠️ The old text here said segments "still use the `paidRatio`
  estimate"; the code comment at
  `services/api/src/managers/dashboardmanager.ts:456-458` says the
  per-bucket paid amount is computed exactly **instead of** `paidRatio`
  estimates. Read that comment before changing segment math, and re-run
  `services/api/src/businesslogic/__tests__/dashboardManagerComputePaidByBucket.test.js`
  (11 tests) — note the path is `businesslogic/__tests__/`, not
  `__tests__/managers/`.
- **Auto-spread payment allocation order (oldest-debt-first)** — used by
  both `paymentAllocation.js` (frontend) and `_computePaidByBucket`
  (backend). They operate on different bucket spaces (rent-pipeline
  category space vs dashboard-display category space) — kept separate
  intentionally. See round-3i comment block in
  `services/api/src/managers/dashboardmanager.ts`.
- **Multi-document updates without MongoDB transactions** — see §4.10
  note in roadmap-hardening.md. The deployed Mongo is a single-node,
  not a replica set; transactions cannot be enabled without a
  topology change. Optimistic concurrency on individual documents is
  the current correctness mechanism.

If you are about to "fix" one of these: stop, re-run the named probe, and confirm the regression you
think you see is real. Re-verification is cheaper than regressing a deliberate decision.

**But do not treat this list as evidence.** The 2026-08-02 audit found that three of its entries had
drifted off the code they described — a dead `_isFrozen` line number, a CORS claim that named the
wrong file and the wrong mechanism, and a pie-segment claim that asserted the *opposite* of what the
code comment says. A do-not-touch list whose citations have rotted defends the wrong thing. If you
open a cited symbol and it doesn't say what the entry says, **the entry is wrong — fix the entry**,
and say so rather than quietly working around it.

## Canonical fix-and-test procedure (June 2026 onward) — READ BEFORE TOUCHING ANY CODE

This is the protocol that every fix session in this codebase MUST follow. It exists because of a documented multi-month track record of agents shipping fixes that introduced regressions in adjacent surfaces, declaring "fixed" without driving the user flow, and skipping the read-existing-code step. The procedure is non-negotiable.

### Phase 0 — Enumerate before touching anything

1. **Run a read-only audit agent** that lists every form/dialog/edit-page touching the entity tree the user has reported a bug on. Output: a table of `{file, formName, entity, currentlyRequired, currentlyOptional, duplicateGuard, formatValidators, gapsVsMinimum, importPathCarriesField}`. The agent must check `webapps/landlord/src/components/**`, `webapps/landlord/src/pages/**`, `webapps/tenant/src/**`.
2. **Cross-check every "required at creation" rule against the AADE PDF import paths** (`services/api/src/managers/pdfimportmanager.ts`, `greekleaseparser.ts`, `e9parser.ts`). If a field is NOT in the parsed import output, it cannot be required at entity creation — only at first manual edit, or as a tile warning. Phone, email, energy cert are NOT carried by AADE imports.
3. **Compose the work-list** as one tier per fix-cluster (server validation, UI tile state, format validators, cross-entity bugs). Each tier is one PR, one deploy, one verification pass.

### Per-tier verification — every tier must run all six steps

Every tier deploys foreground (NOT backgrounded — `bash` returns exit 0 the moment it backgrounds the deploy script, but the deploy is still running). Then:

1. **Build locally first.** `yarn workspace <package> build` for every package touched. Type errors and lint errors block deploy. No exceptions.
2. **Deploy foreground.** `yarn deploy:nas` (no `&`). Wait for it to print the verification line.
3. **Portainer revision check.** `node scripts/ci-images.mjs nas` must exit 0 ("Verifying a deploy actually landed", above): every app container runs what the commit you pushed builds. The containers do not all carry that commit's label any more: only the images whose sources changed are rebuilt and replaced.
4. **Tier-specific tests.** Per-entity validation: jest unit tests for the schema; UI test runs through the form; mongo readback to confirm the document state. Per-locale: `curl -s` the rendered URL, grep for the expected string. Per-format: run the validator with 3 valid + 5 invalid samples. Each tier's required tests are listed in the table below.
5. **Lawnmower spec.** `e2e-playwright/tests/67_lawnmower_surface_sweep.spec.ts` — a broad sign-in-and-click-everywhere spec. Visits every top-level menu item, opens each "+" dialog, opens the first edit page for each entity. Asserts: no `{{...}}` template literals leak to DOM, no `lang="en"` on `/el/...` URLs, no console errors, no `500` responses, no broken images. **MUST pass after every tier deploy.** This is how we catch the "you fixed X but Y is now broken" class of regression.
6. **Manual 5-minute browser drive.** Open `http://192.168.0.96:1350/landlord/`, sign in, navigate the surface that was changed AND two adjacent surfaces. Document what was clicked. Sign out, sign in as a fresh visitor on `/landlord/el/<...>`, repeat.

A tier is not "done" until all six steps pass and a mongo readback confirms the persisted state.

### Tier-by-tier verification matrix

| Tier | Surface | Tier-specific tests | Mongo readback |
|---|---|---|---|
| **T2.2 cleanup** | Locale-prefixed URLs, signin, organization redirect | `curl -s /landlord/el/signin \| grep "Συνδεθείτε"` ≥1; `curl -sIL -b 'NEXT_LOCALE=el; locale=el' /landlord` redirect chain ≤2 hops; `curl -sI -b 'locale=../foo' /landlord/signin` does NOT interpolate `..`; `curl -sI -b 'locale=el' /landlord/<en-realm>` redirects via realm.locale not cookie | n/a — pure SSR redirect changes |
| **A1 — Tenant min-required** | Server: occupantmanager.add; UI: NewTenantDialog + TenantForm | jest: POST tenant with each required field missing → 422 + missing-field name. UI: zod schema rejects bare `{name}` payload. Browser: try to save name-only stub → button disabled OR toast fires AND no network call (intercept). | `db.occupants.countDocuments({...})` before/after — confirm zero document inserted on invalid POST |
| **A2 — Property min-required** | Server: propertymanager.add; UI: NewPropertyDialog + PropertyForm | jest: POST property without surface → 422 (when type is one that requires surface). UI: form blocks save without address.street1+city+zipCode. Rent stays optional per user decision. | `db.properties.findOne({_id})` after save — confirm address fields persisted |
| **A3 — Building min-required** | Server: buildingmanager.add; UI: NewBuildingDialog + BuildingForm | jest: POST building without atakPrefix → 422. UI: form requires name+atakPrefix+address. Units optional. | `db.realms.findOne({_id})` — buildings array updated correctly |
| **A4 — Lease min-required** | LeaseForm + NewLeaseDialog | jest: POST lease without numberOfTerms → 422. UI: form blocks save. Duplicate-guard already verified by T1.5. | `db.leases.findOne({_id, realmId})` — name unique within realm |
| **A5 — Expense window** | propertymanager and tenant property expenses | jest: PATCH tenant.properties[0].expenses with beginDate > endDate → 422. UI: form rejects inverted dates. | `db.occupants.findOne({_id, "properties.expenses.beginDate": ...})` — invalid dates rejected at write |
| **A6 — Bill date validity** | billmanager | jest: POST bill with periodStart > periodEnd → 422; with totalAmount ≤ 0 → 422. | `db.bills.findOne({_id})` — confirm valid dates persisted |
| **B7/B8 — Tenant tile** | TenantListItem.js | UI: 3 fixtures (terminated, active, future-start). `expect(pill).toHaveAttribute('data-state', 'terminated')`. NEVER `toBeVisible()` on a row already in unfiltered list. | `db.occupants.findOne({_id, terminationDate: {$exists: true}})` — fixture confirmed terminated |
| **B9 — Building tile warning** | BuildingListItem.js | UI: building with no units → `expect(warning).toHaveText('Ελλειπή στοιχεία (διαμερίσματα)')`. Building with no manager → `(...διαχειριστής)`. Building complete → warning has `toHaveCount(0)`. Refetch resilience: type in filter → wait → re-assert warning persists. | `db.realms.findOne({"buildings.units": {$size: 0}})` — confirm fixture has no units |
| **C — Format validators** | All forms touching AFM/ATAK/DEH/postal/IBAN/phone/email/surface/money | Per format: 3 valid + 5 invalid samples in jest. Browser: type invalid value, blur → error in DOM. Type valid → error gone. AADE PDF re-import → import-only fields show warning on tile, NOT creation block. | n/a — pure validation changes; no schema changes |
| **D-B1 — Retroactive zero-bill** | 1_base.ts + frontdata.ts | jest: tenant with beginDate 3 months past, no property → all 3 months exist with `totalAmount: 0`, NONE marked `paid`. Add property with entryDate=today → 3 months reflect rent value, NONE remain zero-paid. | `db.occupants.findOne({_id, "rents.paid": {$exists: false}})` |
| **D-B5 — terminationDate ≠ beginDate** | contract.ts:29-33 | jest: PATCH tenant with terminationDate === beginDate → 422 with explicit message. | n/a |
| **D-B6 — Energy cert** | propertymanager.ts validator | jest: POST property without energy cert → success (warning, not blocker). Server validation order verified energy cert is LAST in priority list. | n/a |
| **D-Q1 — Stepper graduation** | TenantStepper, tenant.stepperMode flag | UI: create tenant → mongo `stepperMode: true`. Fill all 4 steps + Save on step 4 → mongo `stepperMode: false`. Reload page → `<TenantTabs />` rendered, NOT `<TenantStepper />`. | `db.occupants.findOne({_id})` before and after step-4 save |

### Lawnmower spec — the regression backstop

`e2e-playwright/tests/67_lawnmower_surface_sweep.spec.ts` is a single test that runs after every tier deploy. It MUST be kept up to date as new top-level surfaces are added.

**Three known infra-noise classes are filtered** so the spec only fires on real regressions:

| Noise | Why filtered | Where to escalate |
|---|---|---|
| React `#418` / `#423` / `#425` hydration mismatches | Pre-existing — `<Link>` SSR edge cases or moment.js relative time strings on first load. Reproduces on master without any change. | Separate cleanup task; do not block deploys |
| `Failed to load resource: 401 (Unauthorized)` on `/api/v2/*` | Built-in axios interceptor in `webapps/landlord/src/utils/fetch.js` retries 401s after a token refresh. First call fails, refresh succeeds, retry succeeds — user experience is correct; browser console still logs the original 401. | Real bug only if non-401 / non-/api/v2 status appears |
| favicon 404s | LAN IP vs Tailscale IP host mismatch | Ignore |

**The actual spec is the source of truth** — `e2e-playwright/tests/67_lawnmower_surface_sweep.spec.ts`. The skeleton below documents the shape; do not duplicate.

```ts
import { test, expect } from '@playwright/test';
import { signIn } from './lib/api';

test('lawnmower: every top-level surface renders without literals or console errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`); });

  await signIn(page);

  for (const path of ['/dashboard', '/tenants', '/properties', '/buildings', '/rents/2026.06', '/accounting/2026', '/settings/landlord', '/settings/billing', '/settings/contracts', '/settings/access', '/settings/organizations']) {
    await page.goto(`/landlord/el/<test-realm>${path}`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'el');
    const body = await page.content();
    expect(body, `template literal leaked on ${path}`).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(body, `English bleed on ${path}`).not.toContain('Sign in to your account');
  }

  for (const dialogPath of ['/tenants', '/properties', '/buildings', '/settings/leases']) {
    await page.goto(`/landlord/<test-realm>${dialogPath}`);
    await page.locator('[data-cy="add"]').click();
    await expect(page.locator('[role="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
  }

  expect(errors, 'no console errors during lawnmower sweep').toEqual([]);
});
```

Run before declaring any tier complete:

```bash
cd /Users/epitrogi/Development/microrealestate/e2e-playwright
yarn playwright test tests/67_lawnmower_surface_sweep.spec.ts --reporter=list
```

If the lawnmower fails on a surface unrelated to your tier, **stop, investigate, fix in the same PR.** That's the bug you would have shipped if you didn't run it.

### Full-sweep audit (June 2026 — June onward — every 2 months)

Every two months, an audit-mode workflow MUST be run that re-reviews every commit landed in the prior 60 days for AI-introduced regressions. The mode is read-only; it produces a punch-list of suspect commits. Each suspect must be re-tested against the lawnmower + tier-specific tests.

⚠️ **Three of the four filenames this section used to cite have never existed** — there is no
`documentation/AUDIT_PROCEDURE.md`, no `verified-clean-summary.md`, no `documentation/audit-2026-08.md`.
The one real precedent is the **directory** form: `documentation/audit-2026-06/` (`round1-punchlist.md`,
`round1-raw.json`, `round2-*`, `step7-r7-raw.json`, `FIX-LOG.md`) and `documentation/ui-audit-2026-06/`
(`catalogue.md`, `findings.json`). Follow that shape.

1. `git log --since='60 days ago' --pretty='%h %s'` — full commit list.
2. For each commit: read the diff, identify the surface, run the corresponding tier-specific test on the current `nas` revision (NOT against the historic commit — what we care about is whether today's behavior is correct).
3. Fail-list commits whose tier-specific test fails today get a fix in a new tier; pass-list commits go in that audit's own punchlist file so the next sweep doesn't re-do the work.
4. The sweep result is one **directory** per audit — `documentation/audit-YYYY-MM/` with a punchlist + raw JSON + FIX-LOG — and one PR per fix.
5. ⚠️ **Diff review alone cannot find the class of bug that leaked credentials for 3.5 months.** A secret (or any defect) introduced in commit A and never removed appears only in A's diff, while every later commit's *tree* still carries it. A 60-day `log -p` sweep is structurally blind to it. Add a tree-state pass: scan the current checkout and the current tip's tree, not just the window's diffs.

This 2-month cadence is the rule that catches the "T2.2 made signin worse" class of regression before the user finds it manually. **Skipping the sweep is not an option.**

### Anti-patterns (banned, every session)

- Pattern-matching on log lines instead of reading the file emitting the error
- Treating "stale cookie / rate limit / cache" as default explanations without verifying with `curl` first
- Claiming a fix worked without re-running the failing command end-to-end
- Backgrounding `yarn deploy:nas` and trusting bash exit-0
- Mixing `moment.utc(...)` and `moment(...)` in the same comparison
- `hasText: '<name>'` substring-match selectors; use `:text-is("<name>")`
- `toBeVisible()` on a row visible in the unfiltered list (tautology)
- Skipping mongo readback after a write
- Skipping the lawnmower spec because "the change was small"
- Adding GSSP to a page without testing that next-translate-plugin's loader-injection wraps it (T2.2 R1 — the `pageProps:{}` failure mode)
- Adding required-at-creation fields without cross-checking the PDF-import carrier (will block legitimate imports)

## Test inventory

`e2e-playwright/tests/` is the inventory — read it, don't read a count here. Every numbered spec's
leading comment names the bug it covers and the trigger condition (see
`58_settlements_xlsx_owed_strip.spec.ts` for the shape). Enumerate with:

```bash
git ls-files 'e2e-playwright/tests/[0-9]*.spec.ts' | wc -l   # tracked fleet
ls e2e-playwright/tests/*.spec.ts | wc -l                    # + untracked scratch specs
```

The gap between those two numbers is untracked `_*` scratch specs that a bare `playwright test`
would also run against the LIVE NAS — see the warning in "Backup + run the full suite".

⚠️ The old text here pointed at a PR description on `master` as the coverage summary. Don't: this
fork's `master` is not upstream (`origin/master` == `origin/nas`, hundreds of commits ahead), and a
PR body is not a maintained artifact. The specs are.

The old "when the count grows past ~30 specs, consider Page Object classes" note is **past due** —
the tracked fleet was 55 when measured on 2026-08-02. Treat the duplication as a known debt, not as
a still-open decision; extract Page Objects when a spec batch makes it cheap, and don't re-litigate
the threshold.
