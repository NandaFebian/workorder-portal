import {
  Controller,
  Get,
  Post,
  Delete,
  Patch,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { WorkReportService } from './work-report.service';
import { SubmitWorkReportFormDto } from './dto/submit-work-report-form.dto';
import { AuthGuard } from 'src/auth/guards/auth.guard';
import { ResponseUtil } from 'src/common/utils/response.util';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enums/role.enum';
import { GetUser } from 'src/common/decorators/get-user.decorator';
import type { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
// import { RolesGuard } from 'src/auth/guards/roles.guard'; // Jika perlu role specific

@Controller('workreports')
@UseGuards(AuthGuard) // Amankan endpoint dengan token
export class WorkReportController {
  constructor(private readonly workReportService: WorkReportService) {}

  // GET {{base_url}}/workreports/{{id}}
  // Reports are created together with their work order and change state only
  // through the lifecycle endpoints below, so there is no generic create/update route.
  @Get(':id')
  @UseGuards(RolesGuard)
  @Roles(Role.CompanyOwner, Role.CompanyManager, Role.CompanyStaff)
  @HttpCode(HttpStatus.OK)
  async findOne(@Param('id') id: string, @GetUser() user: AuthenticatedUser) {
    const data = await this.workReportService.findOneForCompany(id, user);
    return {
      message: 'Work report retrieved successfully',
      data,
    };
  }

  // POST {{base_url}}/workreports/:id/submit
  @Post(':id/submit')
  @UseGuards(RolesGuard)
  @Roles(Role.CompanyOwner, Role.CompanyManager, Role.CompanyStaff)
  @HttpCode(HttpStatus.OK)
  async submitForm(
    @Param('id') workReportId: string,
    @Body() submitDto: SubmitWorkReportFormDto,
    @GetUser() user: AuthenticatedUser,
  ) {
    // Override workReportId from params
    const dto = { ...submitDto, workReportId };
    const result = await this.workReportService.submitReportForm(dto, user);
    return ResponseUtil.success(
      'Work report form submitted successfully',
      result,
    );
  }

  @Patch(':id/sent')
  @UseGuards(RolesGuard)
  @Roles(Role.CompanyOwner, Role.CompanyManager, Role.CompanyStaff)
  @HttpCode(HttpStatus.OK)
  async markAsSent(
    @Param('id') id: string,
    @GetUser() user: AuthenticatedUser,
  ) {
    const data = await this.workReportService.markAsSent(id, user);
    return ResponseUtil.success('Work report marked as sent', data);
  }

  @Patch(':id/approve')
  @UseGuards(RolesGuard)
  @Roles(Role.CompanyOwner, Role.CompanyManager)
  @HttpCode(HttpStatus.OK)
  async approve(@Param('id') id: string, @GetUser() user: AuthenticatedUser) {
    const data = await this.workReportService.approve(id, user);
    return ResponseUtil.success('Work report approved', data);
  }

  @Patch(':id/reject')
  @UseGuards(RolesGuard)
  @Roles(Role.CompanyOwner, Role.CompanyManager)
  @HttpCode(HttpStatus.OK)
  async reject(@Param('id') id: string, @GetUser() user: AuthenticatedUser) {
    const data = await this.workReportService.reject(id, user);
    return ResponseUtil.success('Work report rejected', data);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(Role.CompanyOwner, Role.CompanyManager)
  async remove(@Param('id') id: string, @GetUser() user: AuthenticatedUser) {
    const data = await this.workReportService.remove(id, user);
    return ResponseUtil.success('Work report deleted successfully', data);
  }
}
