import { IsEnum, IsMongoId, IsOptional, IsString } from 'class-validator';
import { ApprovalAccessType } from 'src/common/enums/approval-access-type.enum';

export class CreateWorkOrderDto {
  @IsMongoId()
  serviceId: string;

  @IsOptional()
  @IsMongoId()
  serviceRequestId?: string;

  @IsOptional()
  @IsString()
  configId?: string;

  @IsOptional()
  @IsEnum(ApprovalAccessType)
  workOrderApprovalAccessType?: ApprovalAccessType;

  @IsOptional()
  @IsEnum(ApprovalAccessType)
  workReportApprovalAccessType?: ApprovalAccessType;
}
