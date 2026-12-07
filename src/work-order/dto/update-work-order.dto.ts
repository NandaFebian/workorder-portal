/**
 * Body of PATCH /workorders/:id.
 *
 * Intentionally has no fields. The documented `description` and `priority` do not exist on the
 * WorkOrder schema, and every other field is owned by a dedicated endpoint (assign-staffs,
 * submissions, the status transitions). Do not extend CreateWorkOrderDto here: that would let
 * any company user rewrite serviceId or the approval access type, which decides who may approve.
 */
export class UpdateWorkOrderDto {}
