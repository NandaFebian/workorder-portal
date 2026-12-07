import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { WorkReportService } from './work-report.service';
import { WorkReportController } from './work-report.controller';
import { Role } from 'src/common/enums/role.enum';
import { WorkReportStatus } from 'src/common/enums/work-report-status.enum';
import { ApprovalAccessType } from 'src/common/enums/approval-access-type.enum';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

const COMPANY_A = new Types.ObjectId();
const COMPANY_B = new Types.ObjectId();
const WR_ID = new Types.ObjectId().toString();

function queryOf<T>(doc: T) {
  const q: any = Promise.resolve(doc);
  q.populate = () => q;
  q.exec = () => q;
  return q;
}

function makeReport() {
  return {
    _id: new Types.ObjectId(WR_ID),
    companyId: COMPANY_A,
    status: WorkReportStatus.SUBMITTED,
    workReportApprovalAccessType: ApprovalAccessType.MANAGER,
    save: jest.fn().mockResolvedValue(undefined),
    populate: jest.fn().mockResolvedValue(undefined),
  };
}

function makeUser(role: Role, companyId: Types.ObjectId): AuthenticatedUser {
  return {
    _id: new Types.ObjectId(),
    role,
    company: { _id: companyId },
  } as unknown as AuthenticatedUser;
}

// The model answers like MongoDB would: a filter on another company's id finds nothing.
function makeService(report: ReturnType<typeof makeReport>) {
  const workReportModel = {
    findOne: jest.fn((filter: any) => {
      const sameId = filter._id?.toString() === WR_ID;
      const companyOk =
        !('companyId' in filter) ||
        filter.companyId?.toString() === report.companyId.toString();
      return queryOf(sameId && companyOk ? report : null);
    }),
  };
  return new WorkReportService(
    workReportModel as any,
    {} as any,
    {} as any,
    { sendToUser: jest.fn() } as any,
    {} as any,
    {} as any,
  );
}

describe('WorkReport authorization', () => {
  it.each([
    [
      'approve',
      (s: WorkReportService, u: AuthenticatedUser) => s.approve(WR_ID, u),
    ],
    [
      'reject',
      (s: WorkReportService, u: AuthenticatedUser) => s.reject(WR_ID, u),
    ],
    [
      'markAsSent',
      (s: WorkReportService, u: AuthenticatedUser) => s.markAsSent(WR_ID, u),
    ],
    [
      'findOneForCompany',
      (s: WorkReportService, u: AuthenticatedUser) =>
        s.findOneForCompany(WR_ID, u),
    ],
  ])(
    '%s by an owner of another company returns 404 and writes nothing',
    async (_name, run) => {
      const report = makeReport();
      const service = makeService(report);

      await expect(
        run(service, makeUser(Role.CompanyOwner, COMPANY_B)),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(report.save).not.toHaveBeenCalled();
      expect(report.status).toBe(WorkReportStatus.SUBMITTED);
    },
  );

  it('exposes no generic create or update route', () => {
    const proto = WorkReportController.prototype as any;
    expect(proto.create).toBeUndefined();
    expect(proto.update).toBeUndefined();
  });
});
