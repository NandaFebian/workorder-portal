import { Type } from 'class-transformer';
import {
  IsArray,
  IsMongoId,
  IsOptional,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { FieldDataDto, SubmissionItemDto } from 'src/form/dto/submit-form.dto';

/**
 * Body of POST /service-requests/service/:serviceId and POST /service-requests/:id/review.
 * Accepts the submission flat (`{ formId, fieldsData }`) or wrapped (`{ submission: {...} }`),
 * matching the two shapes clients already send. An empty body means "no form submitted".
 */
export class FormSubmissionBodyDto {
  @ValidateIf((o) => o.formId !== undefined || o.fieldsData !== undefined)
  @IsMongoId()
  formId?: string;

  @ValidateIf((o) => o.formId !== undefined || o.fieldsData !== undefined)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FieldDataDto)
  fieldsData?: FieldDataDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => SubmissionItemDto)
  submission?: SubmissionItemDto;
}
