# Frontend Implementation Report — Backend Refactor

Audience: frontend developers consuming the workorder-portal API.
Companion to: [refactor-plan.md](refactor-plan.md) (backend detail and reasons).

This report lists every API contract change from the refactor, what the frontend must change, and when. Changes ship in three phases. Each item names the phase and the backend ticket (P0-x, P1-x, P2-x).

**Legend**
- 🔴 **Breaking**: frontend must change before or with the backend release.
- 🟡 **Behavior change**: old code keeps working, but some responses are new (new status codes, new fields).
- 🟢 **Additive**: optional to adopt.

---

## 1. Summary table

| # | Change | Phase | Type | Frontend action |
|---|---|---|---|---|
| 1 | `POST /workreports`, `PUT /workreports/:id` removed | 0 | 🔴 | Stop calling them. Use the lifecycle endpoints. |
| 2 | `PATCH /workorders/:id/status` removed | 0 | 🔴 | Use `/sent /approve /reject /start /complete /fail /cancel`. |
| 3 | WO create/filter bodies are now validated; `PATCH /workorders/:id` accepts no fields | 0 | 🔴 | Send correct field names and types. Handle 400 field errors. See 3.3. |
| 4 | Cross-company access returns 404 (was sometimes 200) | 0 | 🟡 | Treat 404 on detail/actions as "not found / no access". |
| 5 | Wrong-actor WO approval returns 403 | 0 | 🟡 | Rely on the capability flags. Show the 403 message. |
| 6 | One-time forced logout (JWT secret rotation) | 0 | 🟡 | Make sure 401 redirects to login cleanly. |
| 7 | Concurrent/stale transitions return **409** | 1 | 🟡 | Refetch and show "status changed". |
| 8 | Error body gets `success:false`, `errorCode`, `requestId` | 1 | 🟢 | Switch error handling to `errorCode`. |
| 9 | List endpoints paginated (`page`, `limit`, `meta.total`) | 1 | 🔴* | Add paging UI. Without it, only page 1 (20 items) shows. |
| 10 | Logout really invalidates the token | 1 | 🟡 | Call `/auth/logout`, then drop the token. 401 after logout is expected. |
| 11 | Capability flags become authoritative | 2 | 🟢 | Drive every action button from `meta.*Capabilities`. |
| 12 | Unknown body fields rejected with 400 (optional, later) | 2 | 🔴 | Stop sending extra fields. |

\* Breaking only for screens that expect the full list in one response.

---

## 2. Response envelopes

### 2.1 Success (unchanged)
```json
{
  "success": true,
  "code": 200,
  "message": "Load data success",
  "data": { },
  "meta": { }
}
```

### 2.2 Error — today
```json
{
  "code": 400,
  "timestamp": "2026-12-07T10:00:00.000Z",
  "path": "/workorders",
  "message": "Validation failed",
  "errors": { "serviceId": ["serviceId must be a mongodb id"] }
}
```
`errors` is a map of field path to messages. Nested paths look like `fieldsData[0].value`.

### 2.3 Error — after Phase 1 (P1-3)
```json
{
  "success": false,
  "code": 409,
  "errorCode": "CONFLICT",
  "message": "Work order status has changed",
  "errors": {},
  "path": "/workorders/6a22.../approve",
  "timestamp": "2026-12-07T10:00:00.000Z",
  "requestId": "b1f0c2..."
}
```
- `code` stays numeric (the HTTP status), so existing checks on `code` keep working.
- **Branch on `errorCode`, not on `message`.** Messages are human text, partly Indonesian, and may change.
- Show `requestId` in error toasts or "copy details". Support uses it to find the server log.
- 500 responses will no longer contain internal error text. They say `"Internal server error"`.

### 2.4 `errorCode` values

| errorCode | HTTP | Meaning | Suggested UI |
|---|---|---|---|
| `VALIDATION_ERROR` | 400 | Field errors in `errors` | Inline field messages |
| `INVALID_ID` | 400 | Malformed ID in the URL | "Not found" page |
| `UNAUTHORIZED` | 401 | Missing, expired or revoked token | Clear the session and go to login |
| `FORBIDDEN` | 403 | Logged in, but not allowed for this action | Toast with `message`, hide the action |
| `NOT_FOUND` | 404 | Missing or belongs to another company | "Not found" page |
| `CONFLICT` | 409 | State changed or duplicate | Refetch and show "this item was updated" |
| `UNPROCESSABLE` | 422 | Business rule (e.g. report not approved yet) | Toast with `message` |
| `RATE_LIMITED` | 429 | Too many auth attempts | "Try again in a minute" |
| `INTERNAL` | 500 | Server bug | Generic error + `requestId` |

---

## 3. Endpoint changes in detail

### 3.1 🔴 Removed: `POST /workreports` and `PUT /workreports/:id` (P0-1)
These endpoints let any logged-in user change any company's report, including setting `status: "approved"`. They are removed.

| If the frontend did… | Use instead |
|---|---|
| Create a report | Nothing. The report is created with its work order. Fetch it with `GET /workorders/:id/report`. |
| Fill or submit report fields | `PUT /workorders/:id/report` (body below) or `POST /workreports/:id/submit` |
| Change status to sent | `PATCH /workreports/:id/sent` |
| Approve or reject | `PATCH /workreports/:id/approve`, `PATCH /workreports/:id/reject` |

`GET /workreports/:id` stays for owner, manager and staff. It now returns **404** for reports of another company and **403** for clients. Clients read a report through `GET /service-requests/:id/report`.

### 3.2 🔴 Removed: `PATCH /workorders/:id/status` (P0-4)
Today this endpoint returns 500 on every call (its body is stripped, see 3.3), so working screens are not using it. Use the lifecycle endpoints:

| Target status | Endpoint | Who | Precondition |
|---|---|---|---|
| `sent` | `PATCH /workorders/:id/sent` | owner, manager, staff | WO `drafted` |
| `approved` | `PATCH /workorders/:id/approve` | per `workOrderApprovalAccessType` | WO `sent` |
| `rejected` | `PATCH /workorders/:id/reject` | per `workOrderApprovalAccessType` | WO `sent` |
| new draft from a rejected WO | `POST /workorders/:id/recreate` | owner, manager, staff | WO `rejected`, latest version |
| `on_progress` | `PATCH /workorders/:id/start` | PIC / assigned staff | WO `approved`, siblings ready |
| `completed` | `PATCH /workorders/:id/complete` body `{ "issue": "..." }` | owner, manager, staff | WO `on_progress`, report `approved` |
| `failed` | `PATCH /workorders/:id/fail` body `{ "issue": "..." }` | owner, manager, staff | WO `on_progress`, report `approved` |
| `cancelled` | `PATCH /workorders/:id/cancel` | owner, manager, staff | see `can_cancel` |

### 3.3 🔴 Work order bodies and filters are now validated (P0-3) — shipped
**Before this fix the server discarded these bodies completely**, so the frontend may be sending wrong names or types without noticing. Wrong input now returns 400 `VALIDATION_ERROR` with per-field messages. Unknown fields are still dropped silently (see 3.8).

`POST /workorders`
```json
{
  "serviceId": "<mongoId, required, must belong to your company>",
  "serviceRequestId": "<mongoId, optional, must belong to your company>",
  "configId": "<string, optional>",
  "workOrderApprovalAccessType": "auto | manager | staff_pic | staff_any",
  "workReportApprovalAccessType": "auto | manager | staff_pic | staff_any"
}
```
- A `serviceId` or `serviceRequestId` of another company returns **404**.
- `description` and `priority` (listed in `docs/endpoint bab 4`) do **not** exist on the work order. The server never stored them. Remove them from forms, or raise it if the product needs them.

`PATCH /workorders/:id`: accepts **no fields**. The route stays so old calls do not 404, but it changes nothing, as before. Use the dedicated endpoints: staff via `PUT /workorders/:id/assign-staffs`, form data via `PUT /workorders/:id/submissions`, status via section 3.2.

`GET /workorders` query:

| Param | Type | Notes |
|---|---|---|
| `status` | one of the WO statuses (§5) | Unknown values (for example `in_progress`) now return 400. |
| `startDate`, `endDate` | ISO date string | Invalid dates return 400. |
| `assignedStaffId` | mongoId | |
| `page`, `limit` | integer | Phase 1, see 3.6 |

`priority` and `clientId` filters do not exist; they are dropped.

`POST /services/:serviceId/create-work-order`: body is only `{ "serviceRequestId"?: "<mongoId>" }`. Every other field comes from the service config, and extra fields are dropped. A `serviceRequestId` of another company returns 404.

`POST /service-requests/service/:serviceId` and `POST /service-requests/:id/review`: the form submission is accepted in either shape, unchanged:
```json
{ "formId": "<mongoId>", "fieldsData": [{ "order": 1, "value": "..." }] }
{ "submission": { "formId": "<mongoId>", "fieldsData": [{ "order": 1, "value": "..." }] } }
```
An empty body `{}` still means "no intake form". A malformed `formId` or a `fieldsData` item without a numeric `order` now returns 400.

### 3.4 🟡 Access control tightened (P0-1, P0-2)
- Any work order or work report of another company returns **404**, on detail and on every action. Before the fix, some actions (approve, start, complete…) **succeeded** and then returned 404. Users may have reported "error but it changed anyway". That stops.
- On WOs with `workOrderApprovalAccessType: "manager"`, only owner or manager can approve or reject. Staff now get **403**.
- Frontend action: no new code is needed if you already hide buttons using the capability flags (§4) and show 403/404 messages.

### 3.5 🟡 Concurrent actions return 409 (P1-1)
Two clicks, two tabs, or a stale screen acting on a WO/WR whose status already changed now get **409 `CONFLICT`** instead of running the action twice (duplicate notifications, double SR updates).

Frontend:
1. Disable the action button while the request is pending.
2. On 409: refetch the detail, re-render the buttons from the new capability flags, and show "This work order was updated by someone else".

### 3.6 🔴* List pagination (P1-4)
Affected: `GET /workorders`, `GET /staff/work-orders`, `GET /service-requests/inbox`, `GET /service-requests/sent`.

Request: `?page=1&limit=20` (defaults `1` and `20`, max `limit` 100).
Response:
```json
{
  "success": true,
  "code": 200,
  "message": "Load data success",
  "data": [ ],
  "meta": { "page": 1, "limit": 20, "total": 137 }
}
```
- `data` stays an array.
- Screens that do not send `page` get the **first 20 only**. Add a pager or infinite scroll, using `meta.total` to know when to stop.
- Dashboard counters must use the dashboard endpoints, not `data.length` of a list.

### 3.7 🟡 Auth and session (P0-5, P1-6)
- **One-time forced logout:** the JWT secret is rotated, so every existing token becomes invalid at deploy. Test that a 401 on any request clears the stored token and goes to login without a loop.
- **Logout:** call `POST /auth/logout` with the bearer token, then delete the token locally. After Phase 1 the token is invalid server-side right away.
- Password reset, removal from a company, or role change also invalidate existing tokens. The user gets a 401 on the next request. Handle it the same way.
- Token lifetime may be shortened later. Do not assume 7 days.
- `/auth/*` stays rate-limited (60/min). Handle 429 on the login and OTP screens.
- **CORS (shipped):** when the server runs with `CORS_ALLOWED_ORIGINS="*"`, it no longer advertises `Access-Control-Allow-Credentials`. Browsers already refused credentialed requests to a `*` origin, so nothing that worked breaks. Send the token in the `Authorization` header; do not use cookies or `withCredentials`. If a deployment lists explicit origins, the web app origin must be in that list.

### 3.8 🔴 (later, optional) Unknown fields rejected (Phase 2)
If the team enables `forbidNonWhitelisted`, sending a field the API does not know returns 400 instead of being ignored. Before that switch, make sure forms send only the documented fields. In particular, do not spread whole objects such as `{...workOrder, description}` into request bodies.

---

## 4. Capability flags — use them for every button

`GET /workorders/:id` returns:
```json
{
  "data": { },
  "meta": {
    "workOrderCapabilities": {
      "can_start": false,
      "can_complete": false,
      "can_fail": false,
      "can_recreate": false,
      "can_cancel": false
    },
    "workOrderSiblings": [],
    "reportNeedReview": false
  }
}
```

Rules for the frontend:
1. Show or enable lifecycle buttons **only** from these flags. Do not re-derive them from `status` + `role` on the client. The rules include sibling WOs, report state and approval type, and copies drift.
2. After any action, use the WO returned in the response (actions return the refreshed detail) or refetch. Do not patch the status locally.
3. `reportNeedReview: true` means the report is `submitted` and waits for a manager. Show a "Review report" call to action.

In Phase 2 (P2-1) the backend computes these flags from the same policy code that guards the actions, so a visible button will no longer fail with 403/422. Planned additions (🟢, additive): `can_send`, `can_approve`, `can_reject`, `can_assign` on the WO, and `reportCapabilities { can_submit, can_send, can_approve, can_reject }`. Ignore unknown keys until they are adopted.

---

## 5. Enum reference (string values on the wire)

**Work order `status`:** `drafted`, `sent`, `approved`, `rejected`, `cancelled`, `on_progress`, `completed`, `failed`
(`in_progress` and `on_hold` in older docs do not exist.)

**Work report `status`:** `drafted`, `on_progress`, `submitted`, `approved`, `rejected`

**Service request `serviceRequestStatus`:** `received`, `cancelled`, `rejected`, `approved`, `unprocessable`, `on_progress`, `partial_completed`, `failed`, `completed`, `closed`

**Approval access type:** WO `workOrderApprovalAccessType`: `auto`, `manager`, `staff_pic`, `staff_any`. WR `workReportApprovalAccessType`: `auto`, `manager`.

**Roles:** `client`, `admin_app`, `owner_company`, `manager_company`, `staff_company`, `staff_unassigned`

**WO priority:** `low`, `medium`, `high`

---

## 6. Work order lifecycle (for UI flow)

```
drafted ──sent──▶ sent ──approve──▶ approved ──start──▶ on_progress ──complete──▶ completed
   │                │                   │                    └──fail──────▶ failed
   │                └──reject──▶ rejected ──recreate──▶ (new drafted WO, next version)
   └──────────────cancel (when can_cancel)──────────────▶ cancelled
```
- `complete`/`fail` require the work report in `approved`, unless the report approval type is `auto`, in which case the buttons stay hidden.
- Service request status is recomputed by the server from its WOs. Never set it from the client.

---

## 7. Release checklist for the frontend

**Before Phase 0 deploy**
- [ ] Search the code for `/workreports` POST/PUT and `/workorders/:id/status`, and migrate them (§3.1, §3.2).
- [ ] Fix WO create/update payload field names and types (§3.3).
- [ ] 401 handler: clear the session and redirect without loops (§3.7).
- [ ] Show 403/404 messages on WO/WR actions (§3.4).

**Before Phase 1 deploy**
- [ ] Error handling branches on `errorCode`, with fallback to `code` (§2.3).
- [ ] 409 handler: refetch and re-render (§3.5).
- [ ] Action buttons disabled while pending.
- [ ] Pagination on the 4 list screens (§3.6).
- [ ] Logout calls the API, then clears the token (§3.7).

**Phase 2**
- [ ] All lifecycle buttons driven by capability flags (§4).
- [ ] No extra fields in request bodies (§3.8).

## 8. Questions for the frontend team
1. Does any screen call `POST /workreports`, `PUT /workreports/:id`, or `PATCH /workorders/:id/status` today?
2. Can paging UI ship in the same release as Phase 1? If not, the backend can temporarily default `limit` to 100 for those endpoints.
3. Which screens filter `GET /workorders` by `status`/`priority`/date? Those filters never worked, and the result sets will change once they do.
