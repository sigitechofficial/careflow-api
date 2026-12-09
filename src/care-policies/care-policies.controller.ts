import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { CarePolicyService } from './care-policy.service';
import { CARE_POLICY_GROUP_LABELS } from './care-policy.catalog';
import {
  CarePolicyScopeQueryDto,
  SetCarePolicyDto,
} from './dto/care-policy.dto';

/** RC14: Settings › Care policies, plus branch and client overrides. */
@ApiTags('Care policies')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('care-policies')
export class CarePoliciesController {
  constructor(private readonly policies: CarePolicyService) {}

  @Get()
  @AnyPermission('settings.general.read', 'lookups.read')
  @ApiOperation({
    summary:
      'Rules allowed at a level, with the value set there and what it inherits',
  })
  async list(@Query() q: CarePolicyScopeQueryDto) {
    return {
      data: {
        groups: CARE_POLICY_GROUP_LABELS,
        rules: await this.policies.listForScope(q.level, q.scopeId),
      },
    };
  }

  @Put(':ruleKey')
  @AnyPermission('settings.general.update', 'lookups.manage')
  @ApiOperation({ summary: 'Set a rule at a level (audited)' })
  async set(
    @CurrentUser() user: RequestUser,
    @Param('ruleKey') ruleKey: string,
    @Body() dto: SetCarePolicyDto,
  ) {
    return {
      data: await this.policies.set(
        ruleKey,
        dto.level,
        dto.scopeId,
        dto.value,
        user.id,
      ),
    };
  }

  @Delete(':ruleKey')
  @AnyPermission('settings.general.update', 'lookups.manage')
  @ApiOperation({
    summary: 'Remove the value set at a level, so it inherits again (audited)',
  })
  async clear(
    @CurrentUser() user: RequestUser,
    @Param('ruleKey') ruleKey: string,
    @Query() q: CarePolicyScopeQueryDto,
  ) {
    return {
      data: await this.policies.clear(ruleKey, q.level, q.scopeId, user.id),
    };
  }
}
