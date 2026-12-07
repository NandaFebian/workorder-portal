import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
  Query,
} from '@nestjs/common';
import { ServiceRequestService } from './service-request.service';
import { AuthGuard } from 'src/auth/guards/auth.guard';
import { GetUser } from 'src/common/decorators/get-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { ResponseUtil } from 'src/common/utils/response.util';
import { ServiceRequestStatus } from 'src/common/enums/service-request-status.enum';
import { FormSubmissionBodyDto } from './dto/form-submission-body.dto';

@Controller()
@UseGuards(AuthGuard)
export class ServiceRequestPublicController {
  constructor(private readonly csrService: ServiceRequestService) {}

  // ─── Retrieve ────────────────────────────────────────────────────────────────

  @Get('service-requests/sent')
  @HttpCode(HttpStatus.OK)
  async getSent(@GetUser() user: AuthenticatedUser) {
    const data = await this.csrService.findAllByClientId(user._id.toString());
    return ResponseUtil.success('Load sent service requests success', data);
  }

  @Get('service-requests/:id')
  @HttpCode(HttpStatus.OK)
  async getDetailSr(
    @Param('id') id: string,
    @GetUser() user: AuthenticatedUser,
    @Query('notificationId') notificationId?: string,
  ) {
    const data = await this.csrService.getUnifiedDetail(
      id,
      user,
      notificationId,
    );
    return ResponseUtil.success('Load detail success', data);
  }

  // ─── Submissions ─────────────────────────────────────────────────────────────

  @Post('service-requests/service/:serviceId')
  @HttpCode(HttpStatus.CREATED)
  async submitIntake(
    @Param('serviceId') serviceId: string,
    @Body() body: FormSubmissionBodyDto,
    @GetUser() user: AuthenticatedUser,
  ) {
    const data = await this.csrService.submitIntake(serviceId, user, body);
    return ResponseUtil.success('Submit intake success', data);
  }

  @Post('service-requests/:id/review')
  @HttpCode(HttpStatus.CREATED)
  async submitReview(
    @Param('id') id: string,
    @Body() body: FormSubmissionBodyDto,
    @GetUser() user: AuthenticatedUser,
  ) {
    const data = await this.csrService.submitReview(id, user, body);
    return ResponseUtil.success('Submit review success', data);
  }

  // ─── Status Transitions ───────────────────────────────────────────────────────

  @Patch('service-requests/:id/cancel')
  @HttpCode(HttpStatus.OK)
  async cancelSr(@Param('id') id: string, @GetUser() user: AuthenticatedUser) {
    const data = await this.csrService.updateStatus(
      id,
      ServiceRequestStatus.CANCELLED,
      user,
    );
    return ResponseUtil.success('Cancel SR success', data);
  }

  // ─── Report for Requester ─────────────────────────────────────────────────────

  @Get('service-requests/:id/report')
  @HttpCode(HttpStatus.OK)
  async getReport(@Param('id') id: string, @GetUser() user: AuthenticatedUser) {
    const data = await this.csrService.getReportForRequester(id, user);
    return ResponseUtil.success('Report retrieved successfully', data);
  }
}
