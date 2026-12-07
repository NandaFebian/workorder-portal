import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { WorkReport, WorkReportDocument } from './schemas/work-report.schema';
import { CreateWorkReportDto } from './dto/create-work-report.dto';
import { WorkReportResource } from './resources/work-report.resource';
import {
  FormSubmission,
  FormSubmissionDocument,
} from '../form/schemas/form-submissions.schema';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { FormsService } from 'src/form/form.service';
import { SubmissionType } from '../common/enums/submission-type.enum';
import { validateFormSubmission } from 'src/form/helpers/form-validation.helper';
import { FcmService } from 'src/fcm/fcm.service';
import { UsersService } from 'src/users/users.service';
import { FormSubmissionStatus } from 'src/common/enums/form-submission-status.enum';
import { Role } from 'src/common/enums/role.enum';
import { WorkReportStatus } from 'src/common/enums/work-report-status.enum';
import { ApprovalAccessType } from 'src/common/enums/approval-access-type.enum';
import { WorkOrderService } from 'src/work-order/work-order.service';

@Injectable()
export class WorkReportService {
  constructor(
    @InjectModel(WorkReport.name)
    private workReportModel: Model<WorkReportDocument>,
    @InjectModel(FormSubmission.name)
    private readonly formSubmissionModel: Model<FormSubmissionDocument>,
    private readonly formsService: FormsService,
    private readonly fcmService: FcmService,
    private readonly usersService: UsersService,
    @Inject(forwardRef(() => WorkOrderService))
    private readonly workOrderService: WorkOrderService,
  ) {}

  async create(createDto: CreateWorkReportDto): Promise<WorkReportDocument> {
    const newReport = new this.workReportModel({
      workOrderId: createDto.workOrderId,
      companyId: createDto.companyId,
      reportFormId: createDto.reportFormId ?? null,
      status: createDto.status ?? WorkReportStatus.DRAFTED,
      workReportApprovalAccessType:
        createDto.workReportApprovalAccessType ?? ApprovalAccessType.AUTO,
      showReportToRequester: createDto.showReportToRequester ?? false,
    });
    return newReport.save();
  }

  async findOne(id: string): Promise<any> {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Invalid ID');
    const report = await this.workReportModel
      .findOne({ _id: id })
      .populate('approvedBy', 'name email role')
      .exec();
    if (!report) throw new NotFoundException('Work Report not found');
    return this._hydrateReport(report, null);
  }

  async findOneForCompany(id: string, user: AuthenticatedUser): Promise<any> {
    const report = await this._findOwnedReport(id, user);
    await report.populate('approvedBy', 'name email role');
    return this._hydrateReport(report, user);
  }

  /**
   * Loads a work report that belongs to the caller's company.
   * A report of another company is reported as not found, so its existence is not leaked.
   */
  private async _findOwnedReport(
    id: string,
    user: AuthenticatedUser,
  ): Promise<WorkReportDocument> {
    if (!Types.ObjectId.isValid(id) || !user?.company?._id)
      throw new NotFoundException('Work Report not found');
    const report = await this.workReportModel
      .findOne({ _id: id, companyId: user.company._id })
      .exec();
    if (!report) throw new NotFoundException('Work Report not found');
    return report;
  }

  async findOneQuietlyByWorkOrderId(
    workOrderId: string,
  ): Promise<WorkReportDocument | null> {
    if (!Types.ObjectId.isValid(workOrderId)) return null;
    return this.workReportModel
      .findOne({ workOrderId: new Types.ObjectId(workOrderId) })
      .exec();
  }

  async findByWorkOrderId(
    workOrderId: string,
    user: AuthenticatedUser,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(workOrderId))
      throw new NotFoundException('Invalid Work Order ID');

    // Mark notifications as read when report for a WO is fetched
    this.fcmService
      .markAsReadByResource(user._id.toString(), 'work_order', workOrderId)
      .catch(() => {});

    const report = await this.workReportModel
      .findOne({ workOrderId: new Types.ObjectId(workOrderId) })
      .populate('workOrderId')
      .populate('approvedBy', 'name email role')
      .exec();

    if (!report) throw new NotFoundException('Work Report not found');

    const wo = report.workOrderId as any;
    if (wo && typeof wo === 'object' && wo._id) {
      const isPIC =
        wo.staffPIC && wo.staffPIC.toString() === user._id.toString();
      const isAssigned =
        wo.assignedStaff &&
        wo.assignedStaff.some((s: any) => s.toString() === user._id.toString());
      if (
        !isPIC &&
        !isAssigned &&
        user.role !== Role.CompanyOwner &&
        user.role !== Role.CompanyManager
      ) {
        throw new ForbiddenException(
          'Only assigned staff, PIC, or manager can access this report.',
        );
      }
      report.workOrderId = wo._id;
    }

    return this._hydrateReport(report, user);
  }

  private async _hydrateReport(
    report: WorkReportDocument,
    user: AuthenticatedUser | null,
  ): Promise<any> {
    const base = WorkReportResource.transformWorkReport(report);

    // Parallelize form hydration and submissions fetch
    const [reportFormResult, submissions] = await Promise.all([
      report.reportFormId
        ? this.formsService
            .findTemplateById(report.reportFormId.toString())
            .catch(() => null)
        : Promise.resolve(null),
      this.formSubmissionModel
        .find({ ownerId: report._id, submissionType: SubmissionType.Report })
        .lean()
        .exec(),
    ]);

    let reportForm: any = null;
    if (reportFormResult) {
      const t = (reportFormResult as any).toObject
        ? (reportFormResult as any).toObject()
        : reportFormResult;
      reportForm = {
        _id: t._id,
        title: t.title,
        description: t.description,
        formType: t.formType,
        fields: t.fields,
      };
    }

    return {
      ...base,
      reportFormDetail: reportForm,
      submissions,
    };
  }

  async submitReportFormByWorkOrderId(
    workOrderId: string,
    dto: any,
    user: AuthenticatedUser,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(workOrderId)) {
      throw new NotFoundException('Invalid work order ID');
    }

    const workReport = await this.workReportModel
      .findOne({ workOrderId: new Types.ObjectId(workOrderId) })
      .populate('workOrderId')
      .exec();

    if (!workReport)
      throw new NotFoundException('Work report not found for this work order');

    if (user.company?._id?.toString() !== workReport.companyId.toString()) {
      throw new ForbiddenException(
        'Unauthorized to submit this work report form',
      );
    }

    const wo = workReport.workOrderId as any;
    if (wo && typeof wo === 'object' && wo._id) {
      const isPIC =
        wo.staffPIC && wo.staffPIC.toString() === user._id.toString();
      const isAssigned =
        wo.assignedStaff &&
        wo.assignedStaff.some((s: any) => s.toString() === user._id.toString());
      if (
        !isPIC &&
        !isAssigned &&
        user.role !== Role.CompanyOwner &&
        user.role !== Role.CompanyManager
      ) {
        throw new ForbiddenException(
          'Only assigned staff, PIC, or manager can submit this report.',
        );
      }
      workReport.workOrderId = wo._id;
    }

    const { formId, fieldsData } = dto;
    if (formId && Types.ObjectId.isValid(formId)) {
      // Validate that this form matches the report form
      const reportFormTemplate = workReport.reportFormId
        ? await this.formsService.findTemplateById(
            workReport.reportFormId.toString(),
          )
        : null;

      if (
        !reportFormTemplate ||
        (reportFormTemplate._id as any).toString() !== formId
      ) {
        throw new NotFoundException(
          `Form ${formId} is not the report form for this work report`,
        );
      }

      validateFormSubmission(reportFormTemplate.fields, fieldsData);

      const submission = new this.formSubmissionModel({
        submissionType: SubmissionType.Report,
        ownerId: workReport._id,
        formId: new Types.ObjectId(formId),
        submittedBy: user._id,
        fieldsData,
        status: FormSubmissionStatus.SUBMITTED,
        submittedAt: new Date(),
      });
      await submission.save();

      workReport.submittedAt = new Date();
      await workReport.save();
    }

    return this.findByWorkOrderId(workOrderId, user);
  }

  async update(id: string, updateDto: any): Promise<WorkReportDocument> {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Invalid ID');
    const updatedReport = await this.workReportModel
      .findByIdAndUpdate(id, updateDto, { new: true })
      .exec();
    if (!updatedReport) throw new NotFoundException('Work Report not found');
    return updatedReport;
  }

  async submitReportForm(dto: any, user: any): Promise<any> {
    const { workReportId, submissions } = dto;
    if (!Types.ObjectId.isValid(workReportId)) {
      throw new NotFoundException('Invalid work report ID');
    }
    const workReport = await this.workReportModel
      .findOne({ _id: workReportId })
      .populate('workOrderId')
      .exec();
    if (!workReport) throw new NotFoundException('Work report not found');
    if (user.company?._id?.toString() !== workReport.companyId.toString()) {
      throw new ForbiddenException(
        'Unauthorized to submit this work report form',
      );
    }

    const wo = workReport.workOrderId as any;
    if (wo && typeof wo === 'object' && wo._id) {
      const isPIC =
        wo.staffPIC && wo.staffPIC.toString() === user._id.toString();
      const isAssigned =
        wo.assignedStaff &&
        wo.assignedStaff.some((s: any) => s.toString() === user._id.toString());
      if (
        !isPIC &&
        !isAssigned &&
        user.role !== Role.CompanyOwner &&
        user.role !== Role.CompanyManager
      ) {
        throw new ForbiddenException(
          'Only assigned staff, PIC, or manager can submit this report.',
        );
      }
      workReport.workOrderId = wo._id;
    }

    const { formId, fieldsData } = dto;

    if (formId && Types.ObjectId.isValid(formId)) {
      const formTemplate = await this.formsService.findTemplateById(
        workReport.reportFormId?.toString() ?? '',
      );
      if (!formTemplate) throw new NotFoundException(`Form template not found`);
      validateFormSubmission(formTemplate.fields, fieldsData);
      const submission = new this.formSubmissionModel({
        submissionType: SubmissionType.Report,
        ownerId: workReport._id,
        formId: new Types.ObjectId(formId),
        submittedBy: user._id,
        fieldsData,
        status: FormSubmissionStatus.SUBMITTED,
        submittedAt: new Date(),
      });
      await submission.save();

      workReport.submittedAt = new Date();
      await workReport.save();
    }

    return this.findOne((workReport._id as any).toString());
  }

  async markAsSent(id: string, user: AuthenticatedUser): Promise<any> {
    const report = await this._findOwnedReport(id, user);
    await report.populate('workOrderId');

    if (
      report.status !== WorkReportStatus.ON_PROGRESS &&
      report.status !== WorkReportStatus.DRAFTED &&
      report.status !== WorkReportStatus.REJECTED
    ) {
      throw new BadRequestException(
        'Only on_progress, drafted, or rejected report can be sent',
      );
    }

    const wo = report.workOrderId as any;
    if (wo && typeof wo === 'object' && wo._id) {
      const isPIC =
        wo.staffPIC && wo.staffPIC.toString() === user._id.toString();
      const isAssigned =
        wo.assignedStaff &&
        wo.assignedStaff.some((s: any) => s.toString() === user._id.toString());
      if (
        !isPIC &&
        !isAssigned &&
        user.role !== Role.CompanyOwner &&
        user.role !== Role.CompanyManager
      ) {
        throw new ForbiddenException(
          'Only assigned staff, PIC, or manager can send this report.',
        );
      }
      report.workOrderId = wo._id;
    }

    report.submittedAt = new Date();
    if (report.workReportApprovalAccessType === ApprovalAccessType.AUTO) {
      report.status = WorkReportStatus.APPROVED;
      report.approvedAt = new Date();
      report.approvedBy = user._id as any;
    } else {
      report.status = WorkReportStatus.SUBMITTED;
    }
    await report.save();

    // Auto-complete the parent WO when report is auto-approved
    if (
      report.status === WorkReportStatus.APPROVED &&
      wo &&
      typeof wo === 'object' &&
      wo._id
    ) {
      await this.workOrderService.autoCompleteByWorkReport(wo._id.toString());
    }

    // Notify about status change
    if (wo && typeof wo === 'object' && wo._id) {
      if (report.status === WorkReportStatus.SUBMITTED) {
        // Notify managers about report submission
        const managers = await this.usersService.findAllByCompanyId(
          report.companyId as any,
          [Role.CompanyOwner, Role.CompanyManager],
        );
        for (const manager of managers) {
          const m = manager;
          const isOwner = m.role === Role.CompanyOwner;
          const isCreator =
            wo.createdBy && wo.createdBy.toString() === m._id.toString();
          const isSystemGenerated = !wo.createdBy;
          const isPIC =
            wo.staffPIC && wo.staffPIC.toString() === m._id.toString();

          if (isOwner || isCreator || isSystemGenerated || isPIC) {
            await this.fcmService.sendToUser(
              m._id.toString(),
              'Laporan Penugasan Lapangan Masuk',
              `Staf ${user.name} telah mengirimkan laporan untuk Perintah Kerja (${wo.code}).`,
              {
                resource: 'work_order',
                resourceId: wo._id.toString(),
                status: 'report_submitted',
              },
            );
          }
        }
      } else if (report.status === WorkReportStatus.APPROVED) {
        // Notify PIC/Staff about auto-approval
        const targets = wo.staffPIC
          ? [wo.staffPIC.toString()]
          : (wo.assignedStaff || []).map((s: any) => s.toString());
        for (const userId of targets) {
          await this.fcmService.sendToUser(
            userId,
            'Laporan Penugasan Lapangan Disetujui (Otomatis)',
            `Laporan penugasan lapangan Anda untuk Perintah Kerja (${wo.code}) telah disetujui secara otomatis.`,
            {
              resource: 'work_order',
              resourceId: wo._id.toString(),
              status: 'complete_needed',
            },
          );
        }
      }
    }

    return this.findOne(id);
  }

  async approve(id: string, user: AuthenticatedUser): Promise<any> {
    const report = await this._findOwnedReport(id, user);

    if (report.status !== WorkReportStatus.SUBMITTED) {
      throw new BadRequestException(
        'Work Report status harus SUBMITTED sebelum dapat di-approve',
      );
    }

    if (report.workReportApprovalAccessType === ApprovalAccessType.AUTO) {
      throw new BadRequestException(
        'Report is set to auto approve, manual action not allowed',
      );
    }
    if (user.role !== Role.CompanyOwner && user.role !== Role.CompanyManager) {
      throw new ForbiddenException(
        'Only managers can approve this work report',
      );
    }

    report.status = WorkReportStatus.APPROVED;
    report.approvedAt = new Date();
    report.approvedBy = user._id as any;
    await report.save();

    // Populate workOrderId directly without a second DB query
    await report.populate('workOrderId', 'code staffPIC assignedStaff');
    const wo = report.workOrderId as any;
    if (
      wo &&
      (wo.staffPIC || (wo.assignedStaff && wo.assignedStaff.length > 0))
    ) {
      const targets = wo.staffPIC
        ? [wo.staffPIC.toString()]
        : wo.assignedStaff.map((s: any) => s.toString());
      for (const userId of targets) {
        await this.fcmService.sendToUser(
          userId,
          'Laporan Penugasan Lapangan Disetujui',
          `Laporan penugasan lapangan Anda untuk Perintah Kerja (${wo.code}) telah disetujui.`,
          {
            resource: 'work_order',
            resourceId: wo._id.toString(),
            status: WorkReportStatus.APPROVED,
          },
        );
      }
    }

    return this.findOne(id);
  }

  async reject(id: string, user: AuthenticatedUser): Promise<any> {
    const report = await this._findOwnedReport(id, user);

    if (report.status !== WorkReportStatus.SUBMITTED) {
      throw new BadRequestException('Only submitted report can be rejected');
    }

    if (report.workReportApprovalAccessType === ApprovalAccessType.AUTO) {
      throw new BadRequestException(
        'Report is set to auto approve, manual action not allowed',
      );
    }
    if (user.role !== Role.CompanyOwner && user.role !== Role.CompanyManager) {
      throw new ForbiddenException('Only managers can reject this work report');
    }

    report.status = WorkReportStatus.REJECTED;
    report.rejectedAt = new Date();
    await report.save();

    // Populate workOrderId directly without a second DB query
    await report.populate('workOrderId', 'code staffPIC assignedStaff');
    const wo = report.workOrderId as any;
    if (
      wo &&
      (wo.staffPIC || (wo.assignedStaff && wo.assignedStaff.length > 0))
    ) {
      const targets = wo.staffPIC
        ? [wo.staffPIC.toString()]
        : wo.assignedStaff.map((s: any) => s.toString());
      for (const userId of targets) {
        await this.fcmService.sendToUser(
          userId,
          'Laporan Penugasan Lapangan Ditolak',
          `Laporan penugasan lapangan Anda untuk Perintah Kerja (${wo.code}) telah ditolak. Harap periksa kembali.`,
          {
            resource: 'work_order',
            resourceId: wo._id.toString(),
            status: WorkReportStatus.REJECTED,
          },
        );
      }
    }

    return this.findOne(id);
  }

  async remove(id: string, user: AuthenticatedUser): Promise<any> {
    const report = await this._findOwnedReport(id, user);

    // Capture full detail before deletion
    const reportDetail = await this._hydrateReport(report, user);

    const deletedAt = new Date();
    report.deletedAt = deletedAt;
    await report.save();
    return { ...reportDetail, deletedAt };
  }
}
