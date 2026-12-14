import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission } from '../common/decorators/permissions.decorator';
import { ServiceUserVisitPlansService } from './service-user-visit-plans.service';

/**
 * Organisation-wide visit plan governance (read-only). RP-90: there is deliberately no organisation-wide
 * rota delete here — the developer wipe that lived on this controller is gone; one person's rota is reset
 * through POST /service-users/:id/visit-plans/rota-reset, and dev/test databases are cleared with
 * prisma/scripts/clear-visit-plans-and-rota.ts.
 */
@ApiTags('Visit Plans Governance')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('visit-plans')
export class VisitPlanGovernanceController {
  constructor(private readonly service: ServiceUserVisitPlansService) {}

  @Get('suspension-reviews-overdue')
  @AnyPermission('service_users.visit_plan.read', 'service_users.read', 'scheduling.read')
  @ApiOperation({ summary: 'List suspended visit plans with overdue suspension review dates' })
  listSuspensionReviewsOverdue() {
    return this.service.listSuspensionReviewsOverdue();
  }
}
