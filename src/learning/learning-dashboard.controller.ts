import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { LearningDashboardService } from './learning-dashboard.service';

@ApiTags('Learning — Dashboard')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('learning/dashboard')
export class LearningDashboardController {
  constructor(private readonly service: LearningDashboardService) {}

  @Get('summary')
  @Permissions('learning.dashboard.read')
  @ApiOperation({ summary: 'Learning dashboard KPI summary' })
  summary(@Query('locationId') locationId?: string) {
    return this.service.summary(locationId);
  }

  @Get('attention')
  @Permissions('learning.dashboard.read')
  @ApiOperation({ summary: 'Carers with overdue training or expired certificates (dashboard list)' })
  attention(
    @Query('locationId') locationId?: string,
    @Query('issue') issue?: string,
    @Query('limit') limit?: string,
  ) {
    const kind = issue === 'OVERDUE' || issue === 'EXPIRED' ? issue : 'ALL';
    const n = Number.parseInt(limit ?? '', 10);
    return this.service.attention(locationId, kind, Number.isFinite(n) ? n : 5);
  }
}
