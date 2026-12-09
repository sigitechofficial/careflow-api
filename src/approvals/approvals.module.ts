import { Global, Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ApprovalsController, FinancialApprovalSettingsController } from './approvals.controller';
import { ApprovalsService } from './approvals.service';

/**
 * RP-37: the maker / checker mechanism. Global so every feature that handles money (billing, funding,
 * quotes) can register its approval handler and ask for approval without importing this module.
 */
@Global()
@Module({
  imports: [AuditLogsModule],
  controllers: [ApprovalsController, FinancialApprovalSettingsController],
  providers: [ApprovalsService],
  exports: [ApprovalsService],
})
export class ApprovalsModule {}
