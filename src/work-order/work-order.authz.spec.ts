import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { WorkOrderService } from './work-order.service';
import { Role } from 'src/common/enums/role.enum';
import { WorkOrderStatus } from 'src/common/enums/work-order-status.enum';
import { ApprovalAccessType } from 'src/common/enums/approval-access-type.enum';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

const COMPANY_A = new Types.ObjectId();
const COMPANY_B = new Types.ObjectId();
const WO_ID = new Types.ObjectId().toString();

// A thenable that behaves like a Mongoose query for `await`, `.populate()` and `.exec()`.
function queryOf<T>(doc: T) {
  const q: any = Promise.resolve(doc);
  q.populate = () => q;
  q.exec = () => q;
  return q;
}

function makeWo(overrides: Record<string, any> = {}) {
  return {
    _id: new Types.ObjectId(WO_ID),
    code: 'WO-TEST',
    companyId: COMPANY_A,
    serviceId: { isActive: true },
    createdBy: new Types.ObjectId(),
    staffPIC: null,
    assignedStaff: [],
    status: WorkOrderStatus.SENT,
    workOrderApprovalAccessType: ApprovalAccessType.STAFF_PIC,
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeUser(role: Role, companyId: Types.ObjectId): AuthenticatedUser {
  return {
    _id: new Types.ObjectId(),
    name: 'Test',
    email: 't@example.com',
    role,
    company: { _id: companyId },
  } as unknown as AuthenticatedUser;
}

// The model answers like MongoDB would: a filter on another company's id finds nothing.
function makeService(wo: ReturnType<typeof makeWo>) {
  const workOrderModel = {
    findOne: jest.fn((filter: any) => {
      const sameId = filter._id?.toString() === WO_ID;
      const companyOk =
        !('companyId' in filter) ||
        filter.companyId?.toString() === wo.companyId.toString();
      return queryOf(sameId && companyOk ? wo : null);
    }),
    find: jest.fn(() => ({ sort: () => Promise.resolve([wo]) })),
    updateMany: jest.fn().mockResolvedValue(undefined),
  };
  const workReportService = {
    findOneQuietlyByWorkOrderId: jest
      .fn()
      .mockResolvedValue({ status: 'approved', _id: new Types.ObjectId() }),
    update: jest.fn(),
    create: jest.fn(),
  };
  const service = new WorkOrderService(
    workOrderModel as any,
    {} as any,
    {} as any,
    { findAllByCompanyId: jest.fn().mockResolvedValue([]) } as any,
    workReportService as any,
    { updateSRStatusSystemically: jest.fn() } as any,
    { sendToUser: jest.fn() } as any,
  );
  // The detail re-read after an action is out of scope here.
  jest.spyOn(service, 'findOneInternal').mockResolvedValue({} as any);
  return { service, workOrderModel };
}

describe('WorkOrderService authorization', () => {
  describe('mutations are scoped to the caller company', () => {
    const actions: Array<
      [
        string,
        Partial<ReturnType<typeof makeWo>>,
        (s: WorkOrderService, u: AuthenticatedUser) => Promise<any>,
      ]
    > = [
      [
        'approve',
        { status: WorkOrderStatus.SENT },
        (s, u) => s.approve(WO_ID, u),
      ],
      [
        'reject',
        { status: WorkOrderStatus.SENT },
        (s, u) => s.reject(WO_ID, u),
      ],
      [
        'recreate',
        { status: WorkOrderStatus.REJECTED },
        (s, u) => s.recreate(WO_ID, u),
      ],
      [
        'cancel',
        { status: WorkOrderStatus.DRAFTED },
        (s, u) => s.cancel(WO_ID, u),
      ],
      [
        'start',
        { status: WorkOrderStatus.APPROVED },
        (s, u) => s.start(WO_ID, u),
      ],
      [
        'complete',
        { status: WorkOrderStatus.ON_PROGRESS },
        (s, u) => s.complete(WO_ID, null, u),
      ],
      [
        'fail',
        { status: WorkOrderStatus.ON_PROGRESS },
        (s, u) => s.fail(WO_ID, 'broken', u),
      ],
    ];

    it.each(actions)(
      '%s by an owner of another company returns 404 and writes nothing',
      async (_name, woState, run) => {
        const wo = makeWo(woState);
        const { service, workOrderModel } = makeService(wo);
        const outsider = makeUser(Role.CompanyOwner, COMPANY_B);

        await expect(run(service, outsider)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect(wo.save).not.toHaveBeenCalled();
        expect(workOrderModel.updateMany).not.toHaveBeenCalled();
      },
    );
  });

  it('denies approval when the work order has no known access type', async () => {
    const wo = makeWo({ workOrderApprovalAccessType: 'unknown' });
    const { service } = makeService(wo);

    await expect(
      service.approve(WO_ID, makeUser(Role.CompanyStaff, COMPANY_A)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(wo.save).not.toHaveBeenCalled();
  });

  describe('approval on a manager-type work order', () => {
    it('rejects a staff member', async () => {
      const wo = makeWo({
        workOrderApprovalAccessType: ApprovalAccessType.MANAGER,
      });
      const { service } = makeService(wo);
      const staff = makeUser(Role.CompanyStaff, COMPANY_A);

      await expect(service.approve(WO_ID, staff)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(wo.save).not.toHaveBeenCalled();
    });

    it('allows a manager of the same company', async () => {
      const wo = makeWo({
        workOrderApprovalAccessType: ApprovalAccessType.MANAGER,
      });
      const { service } = makeService(wo);
      const manager = makeUser(Role.CompanyManager, COMPANY_A);

      await service.approve(WO_ID, manager);
      expect(wo.status).toBe(WorkOrderStatus.APPROVED);
      expect(wo.save).toHaveBeenCalled();
    });
  });
});
