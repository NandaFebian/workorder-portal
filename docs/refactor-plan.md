# Backend Refactor Plan — workorder-portal

Status: proposal · Branch audited: `dev` @ `e9e6207` · Date: 2026-12-07

This plan comes from an audit of the NestJS + Mongoose backend. It is ordered by risk: Phase 0 closes security holes and broken endpoints, Phase 1 fixes correctness, Phase 2 restructures code so the same bugs do not come back.

Every item cites a file and line. "Verified" means it was reproduced by running code. "Code-read" means it was traced through the source but not executed against a database.

Frontend impact of every change is collected in [frontend-implementation-report.md](frontend-implementation-report.md).

---

## 1. Classification and scope

- **Type:** HTTP API (NestJS 11, Mongoose 8, BullMQ for FCM notifications, JWT auth).
- **Read in depth:** `app-setup.ts`, auth guards, JWT strategy and logout, `common/*`, `work-order/*`, `work-report/*`, and the authorization parts of `service-request/*`.
- **Skimmed:** the other modules (company, membership, invitations, faq, dashboard, storage, form, template). Claims about them are limited to what is cited.

## 2. Baseline (measured)

| Check | Result |
|---|---|
| `tsc --noEmit` | passes |
| `jest` (unit) | **8 of 17 suites fail, 29 of 123 tests fail**. Causes: missing providers in test modules (`dashboard.*.spec`, `users.controller.spec`), stale mocks (`membership.service.spec`, `form.service.spec`), and ~100 s timeouts (`companies.internal`, `invitations`, `services.internal`). |
| e2e | not run (needs DB) |

The unit suite cannot currently protect a refactor. Fixing it is step 0 of Phase 2, and every Phase 0 fix ships with its own regression test.

---

## 3. Audit summary

### Invariants and data model
- **Schema-enforced:** WO/SR `code` unique (sparse); WO `status` enum + required; useful compound indexes on `companyId`, `status`, `deletedAt`.
- **Gap — one work report per work order** is assumed everywhere (`findOneQuietlyByWorkOrderId`) but not enforced. `work-report.schema.ts:73` indexes `workOrderId` without `unique`, and `POST /workreports` lets a client create a second report.
- **Gap — status transitions** are enforced only in application code with read-check-save (no conditional update). See P1-1.
- **Soft delete:** `soft-delete.plugin.ts` hooks `find`, `findOne`, `countDocuments` and `aggregate` only. `findOneAndUpdate`/`findByIdAndUpdate`/`updateOne`/`updateMany` are not filtered, so `work-report.service.ts:240` can update a deleted report. 12 call sites use `deletedAt: { $exists: true }` as an undocumented "include deleted" switch.

### Authorization — **Risk**
- Principal identified at entry: OK (`AuthGuard` + `JwtStrategy` loads the user on each request).
- Tenant scope on reads: OK for WO (`work-order.service.ts:549-553`).
- Tenant scope on writes: **missing** for WO actions and for work reports. Details in P0-1 and P0-2.
- Token revocation: none. `POST /auth/logout` is a no-op (`auth.service.ts:499-507`), and password reset does not invalidate tokens. Tokens live 7 days (`auth.module.ts:36`). The `ActiveToken` schema is registered but never read.
- Enforcement point: app-only, scattered across `_checkOwnership`, `_checkOnlyStaffPic`, `DepartmentAuthHelper`, and inline checks in each service.

### Error handling — **Gap**
- Validation at the boundary is **silently bypassed** for 4 DTOs (P0-3, verified).
- `http-exception.filter.ts:61-63` returns `exception.message` of any non-HTTP error to the client (Mongo/driver messages leak), and **does not log 500s at all**.
- The validation pipe sets `code: 'VALIDATION_ERROR'` (`app-setup.ts:60`), but the filter overwrites `code` with the numeric status (`http-exception.filter.ts:66`). The client gets no stable error code.
- The success envelope has `success: true`; the error envelope has no `success` field.

### Idempotence and side effects
- WO/WR transitions are not idempotent under concurrency (P1-1).
- `_checkAndUpdateSRStatus` runs after `wo.save()` with no transaction. A crash between them leaves SR status stale. The recompute is idempotent, so the next WO change heals it. Accept, and document it.
- FCM goes through BullMQ (`fcm.service.ts:227`) with a direct-send fallback. OK.

### Queries and data access
- Unbounded lists: `work-order.service.ts:462 findAllInternal`, `service-request.service.ts:545 findAllByClientId`, `:595 findAllByCompanyId`. Only 2 `skip/limit` calls exist in all services.
- Sequential `await` per notification target in loops, for example `work-report.service.ts:450-462`.
- Indexes back the main list queries: OK.

### Observability — **Gap**
- 12 `console.*` calls in `src`, for example `work-order.service.ts:581 .catch(console.error)`. Only 9 `new Logger` instances exist.
- No request/trace ID. No healthcheck endpoint. 500s are not logged (see above).

### Boring-tech check — complexity not paying rent
- `ApiKeyGuard` (`common/guards/api-key.guard.ts`) always returns `true` and is used nowhere. It looks like security but does nothing.
- `ActiveToken` schema (`auth/schemas/active-token.schema.ts`) is registered and never used.
- Unused dependencies: `nestjs-rate-limiter` (duplicates `@nestjs/throttler`), `mongodb` (Mongoose bundles its own), `mongoose-erd-generator` (a dev tool in `dependencies`). `helmet` is installed but never applied.
- Two invitation schema files: `company/schemas/invitation.schema.ts` (imported nowhere) and `invitation.schemas.ts` (used).

---

## 4. Phase 0 — security and broken endpoints

One small PR per item, each with a regression test that fails before the fix.

**Status (2026-12-07): code changes done, not yet committed or deployed.**

| Item | Done | Regression test | Notes |
|---|---|---|---|
| P0-1 | `POST`/`PUT /workreports` removed; `GET /workreports/:id`, `sent`, `approve`, `reject`, `delete` load through `_findOwnedReport` (company-scoped). `GET` limited to owner/manager/staff. | `work-report/work-report.authz.spec.ts` (fails 4/5 on old code) | `WorkReportService.update` kept: only `WorkOrderService.start` calls it. |
| P0-2 | 7 WO actions load through `_findOwnedWorkOrder`. `_checkOnlyStaffPic` gained a `MANAGER` case and denies by default. | `work-order/work-order.authz.spec.ts` (8/9 failed on old code) | Item 3 (SR client cancel) needed no change: it already checks the requester. |
| P0-3 | `CreateWorkOrderDto`, `WorkOrderFilterDto` decorated. New `CreateManualWorkOrderDto`, `FormSubmissionBodyDto` replace `body: any`. `create()` checks the service and SR belong to the caller's company and no longer spreads the body into the model. | `common/dto-validation.spec.ts`, including a guard that scans every controller for `@Body/@Query` DTOs with no rules | `UpdateWorkOrderDto` is now an explicit empty class: `description`/`priority` are not schema fields, and inheriting Create would let staff rewrite the approval access type. |
| P0-4 | `PATCH /workorders/:id/status`, `updateStatus()` and `UpdateWorkOrderStatusDto` deleted. | covered by the DTO guard | |
| P0-5 | Placeholders for `JWT_SECRET` and `MONGO_URI` in `.env.example`. Boot fails without `MONGO_URI`/`JWT_SECRET`/`ENCRYPTION_KEY` (`core/env.validation.ts`). Fallback secrets removed. `helmet` applied. CORS `credentials` only with an explicit origin list. `ApiKeyGuard` deleted. | `core/env.validation.spec.ts` | **Still manual:** rotate `JWT_SECRET` and the MongoDB password in every environment; both are in git history. |

Unit suite after Phase 0: 20 suites, 149 tests; the same 29 tests in the same 8 suites fail as before (P2-0). Typecheck passes. Not run: e2e (it connects to the real database in `.env`) and an app boot.

### P0-1 Work reports: any logged-in user can read and change any report (code-read)
`work-report.controller.ts:28-66` guards `GET /workreports/:id`, `POST /workreports` and `PUT /workreports/:id` with `AuthGuard` only: no roles, no company check. `work-report.service.ts:240-247` runs `findByIdAndUpdate(id, updateDto)`. `UpdateWorkReportDto` accepts `status: 'approved'`, `companyId` and `workOrderId`.

**Attack:** a `client` account from any company sends `PUT /workreports/<id> {"status":"approved"}`. The report is approved, and the owning company's WO can then be completed (`work-order.service.ts:1483`).

`approve`, `reject` and `markAsSent` (`work-report.service.ts:311, 422, 476`) check role but not company, so an owner or manager of company A can approve company B's reports.

**Fix:**
1. Delete `POST /workreports` and `PUT /workreports/:id`. Reports are created by WO creation and moved by `/sent`, `/approve` and `/reject`. **The frontend must confirm it does not call them.**
2. Add `companyId: user.company._id` to every work-report lookup, `findOne` included. Pass `user` into `findOne`.
3. Test: a user from another company gets 404 on GET, approve, reject and sent.

### P0-2 Work order actions are not tenant-scoped (code-read)
`approve`, `reject`, `recreate`, `cancel`, `start`, `complete`, `fail` and `remove` load with `findOne({ _id: id, deletedAt: null })`, with no `companyId` (`work-order.service.ts:1163, 1193, 1222, 1279, 1389, 1475, 1513` …).
- `_checkOwnership` (`:1724`) and `_checkOnlyStaffPic` (`:1745`) return early for `CompanyOwner`. **Any company owner can approve, start, complete or cancel any other company's WO.** A manager can do the same on any system-generated WO.
- The write happens first. The trailing `findOneInternal` (which is scoped) then returns 404, so the attacker sees an error while the change is already saved.
- `_checkOnlyStaffPic` falls through and allows the action when `workOrderApprovalAccessType` is `manager`. Any staff member passes.

**Fix:**
1. Add one private loader, `loadForMutation(id, user)`, that queries `{ _id, companyId: user.company._id, deletedAt: null }`, and route every mutation through it. This mirrors the read path at `:549`.
2. Make `_checkOnlyStaffPic` deny by default. Add an explicit `case MANAGER` that requires owner or manager. Remove the dead `isManagerWithRights` expression at `:1750-1752` (`isCreator` has already returned).
3. Apply the same company check in `service-request.service.ts updateStatus` for the client-cancel path. It is present for provider actions (`:936-943`); verify the requester path.
4. Test: an owner of company B gets 404 and the WO is unchanged in the DB. A staff member on a `manager`-type WO gets 403.

### P0-3 Four request DTOs are stripped to `{}` (**verified**)
`ValidationPipe({ whitelist: true })` (`app-setup.ts:13`) removes every property that has no class-validator decorator. These DTOs have none:

| DTO | Endpoint | Effect today |
|---|---|---|
| `CreateWorkOrderDto` | `POST /workorders` | body arrives empty, WO created without `serviceId`/`description`/`priority` |
| `UpdateWorkOrderDto` (inherits) | `PATCH /workorders/:id` | updates are silently dropped |
| `UpdateWorkOrderStatusDto` | `PATCH /workorders/:id/status` | `status` becomes `undefined`, the required-field check fails, 500 |
| `WorkOrderFilterDto` | `GET /workorders?status=…` | all filters ignored |

Reproduced with the project's pipe config: `{serviceId:'x', serviceRequestId:'y'}` becomes `{}`, and `{status:'completed'}` becomes `{}`. `POST /services/:serviceId/create-work-order` takes `@Body() body: any`, which skips validation entirely. That is probably why the broken route went unnoticed.

**Fix:**
1. Add decorators (`@IsMongoId`, `@IsOptional`, `@IsEnum(WorkOrderStatus)`, `@IsIn(['low','medium','high'])`, `@Type(() => Date)` for filter dates).
2. Replace `body: any` in `services.internal.controller.ts:94` and `service-request.public.controller.ts:55,66` with real DTOs.
3. Add a guard test: a spec that loads every `*.dto.ts` used as `@Body`/`@Query` and asserts that class-validator metadata exists. This stops the bug class from coming back.

### P0-4 `PATCH /workorders/:id/status` bypasses the state machine
`work-order.service.ts:850` sets `wo.status = dto.status` with no transition check, no report check and no PIC check. Once P0-3 is fixed, this route lets any company staff member mark a WO `completed` with no approved report. Today it returns 500 (see P0-3), so no working client depends on it.

**Fix:** delete the route and `updateStatus`. Every legitimate transition already has its own endpoint (`/sent /approve /reject /start /complete /fail /cancel`). The doc also lists a non-existent status `in_progress` (`docs/endpoint bab 4/work_order_endpoints.md:129`).

### P0-5 Secrets and transport
- **A real-looking `JWT_SECRET` is committed** in `.env.example:5` and present in 6 commits of history. If any environment uses this value, anyone with repo access can mint tokens for any user. **Rotate it in every environment** and replace the value with a placeholder. Rotation logs every user out once.
- **`MONGO_URI` with a database password is also committed** in `.env.example:2`, pointing at a public Railway host. Anyone with repo access can read and write the database directly, bypassing every check above. **Rotate the database password.**
- `jwt.strategy.ts:22` falls back to `'default-secret-key'`, and `crypto.util.ts:8` falls back to a fixed encryption key. Fail at boot when either variable is missing (`ConfigModule` validation).
- CORS uses `origin: '*'` with `credentials: true` when `CORS_ALLOWED_ORIGINS` is unset (`app-setup.ts:67-77`). Require an explicit list outside development.
- Apply `helmet()` (already installed). Delete `ApiKeyGuard` and its spec.

---

## 5. Phase 1 — correctness

### P1-1 Make status transitions atomic
Every action does `findOne → check status → save`. Two concurrent `start` or `approve` calls both pass the check, and both fire notifications and SR recomputes. Replace the load-and-save with a conditional update:

```ts
const wo = await this.workOrderModel.findOneAndUpdate(
  { _id: id, companyId, deletedAt: null, status: WorkOrderStatus.SENT },
  { $set: { status: WorkOrderStatus.APPROVED, approvedBy: user._id, approvedAt: now } },
  { new: true },
);
if (!wo) throw new ConflictException('WORK_ORDER_STATE_CHANGED');
```

Apply the same pattern to work-report `sent`, `approve` and `reject`. Clients get **409** on double-click or stale screens.

### P1-2 Enforce one active report per work order
Run a pre-check query for duplicates `{workOrderId, deletedAt:null}` with count > 1 and resolve them by hand. Then add:

```ts
WorkReportSchema.index(
  { workOrderId: 1 },
  { unique: true, partialFilterExpression: { deletedAt: null } },
);
```

Build the index in a deploy step, not in `autoIndex` on boot. Rollback: drop the index.

### P1-3 Error envelope with stable codes
- The filter emits `{ success:false, code, errorCode, message, errors, path, timestamp, requestId }`. `errorCode` is a string (`VALIDATION_ERROR`, `NOT_FOUND`, `FORBIDDEN`, `CONFLICT`, `INVALID_ID`, `UNAUTHORIZED`, `RATE_LIMITED`, `INTERNAL`). `code` stays numeric, so existing clients keep working.
- For non-HTTP errors, return a generic `"Internal server error"`. Log the full error with the stack and the request ID.

### P1-4 Pagination on list endpoints
`GET /workorders`, the client and company service-request lists, and the staff WO lists accept `?page&limit` (default 20, max 100) and return `meta: { page, limit, total }`. `data` stays an array, so a client that ignores `meta` still works but only sees the first page.

### P1-5 Soft-delete consistency
Extend the plugin to `findOneAndUpdate`, `updateOne`, `updateMany` and `deleteOne`. Replace the 12 `deletedAt: { $exists: true }` bypasses with an explicit query option (`.setOptions({ withDeleted: true })`) that the plugin reads.

### P1-6 Real logout and token invalidation
`JwtStrategy.validate` already loads the user on each request (`jwt.strategy.ts:33`). Add `tokenVersion: number` to the user, put it in the JWT payload, and reject tokens whose version does not match. Increment it on logout, password reset and role/company removal. This adds no extra query and no new infrastructure. Delete the unused `ActiveToken` schema. Consider shortening `JWT_EXPIRATION` once the frontend handles 401 by re-login.

---

## 6. Phase 2 — structure

### P2-0 Get the test suite green
Fix the 8 failing suites (provide missing mocks, update stale ones, find the 100 s hang, likely an open handle or a real DB connection in a unit test). Without this, the refactors below have no safety net.

### P2-1 One source of truth for "who can do what to a WO"
`work-order.service.ts` is 1,800 lines. Its guards (`_checkOwnership`, `_checkOnlyStaffPic`, the status checks in each action) and the `meta.workOrderCapabilities` computation in `findOneInternal` (`:644-820`) re-implement the same rules separately, so they drift. The UI then shows a button the API rejects, or the reverse.

Extract `work-order.policy.ts` with pure functions, `canApprove(wo, user, ctx)`, `canStart(...)` and so on. Use them **both** as action guards and to build `workOrderCapabilities`. Do the same for work reports. This is the main structural change. It removes duplication, it is unit-testable without a DB, and the capability flags the frontend relies on become trustworthy.

### P2-2 Split the work-order service by responsibility
After P2-1, split along existing seams: `work-order.query.service.ts` (list, detail, siblings, capabilities), `work-order.lifecycle.service.ts` (transitions, SR recompute), and assignment/submissions. Pure moves, with no behavior change in the same PR.

### P2-3 Remove `any` at boundaries
`create(createWorkOrderDto: any)`, `updateStatus(dto: any)`, `update(id, updateDto: any)`, `submitReportForm(dto: any, user: any)`. Type them with the DTOs from P0-3.

### P2-4 Observability
- Replace `console.*` with the Nest `Logger`. Add a request-ID middleware (`x-request-id` in and out) and include the ID in error logs and in the error envelope.
- Add `GET /health` that pings Mongo and Redis.

### P2-5 Cleanup
- Delete `company/schemas/invitation.schema.ts` (unused) and the unused dependencies (`nestjs-rate-limiter`, `mongodb`). Move `mongoose-erd-generator` to `devDependencies`.
- Sync `docs/endpoint bab 4/*` with the routes removed in Phase 0.

---

## 7. Top 5 to pick up first

1. **P0-1** Work-report cross-tenant write and approve (`work-report.controller.ts:44-66`, `work-report.service.ts:240, 422`).
2. **P0-2** WO mutations not company-scoped, plus the default-allow in `_checkOnlyStaffPic` (`work-order.service.ts:1163…, 1745-1781`).
3. **P0-5** Rotate the committed `JWT_SECRET` and remove the secret fallbacks.
4. **P0-3 + P0-4** Undecorated DTOs (verified), then delete the raw status endpoint.
5. **P1-1** Atomic status transitions (double-submit races).

## 8. Open decisions for the team

- Delete `POST /workreports`, `PUT /workreports/:id` and `PATCH /workorders/:id/status`? This plan assumes yes. It needs confirmation that no client uses them.
- Pagination rollout: does the frontend ship paging UI in the same release, or first accept `meta` and keep showing page 1?
- `forbidNonWhitelisted: true` on the validation pipe (unknown fields return 400 instead of being dropped silently). It is stricter and catches client bugs, but it can break clients that send extra fields today. Recommended after the frontend migrates.
