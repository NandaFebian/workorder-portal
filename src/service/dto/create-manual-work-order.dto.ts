import { IsMongoId, IsOptional } from 'class-validator';

/**
 * Body of POST /services/:serviceId/create-work-order.
 * Everything else (company, forms, approval types, staffing) comes from the service config.
 */
export class CreateManualWorkOrderDto {
  @IsOptional()
  @IsMongoId()
  serviceRequestId?: string;
}
