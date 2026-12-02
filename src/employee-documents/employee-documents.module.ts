import { Module } from '@nestjs/common';
import { EmployeeDocumentsController } from './employee-documents.controller';
import { EmployeeDocumentsService } from './employee-documents.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { EmployeeComplianceModule } from '../employee-compliance/employee-compliance.module';

@Module({
  imports: [AuditLogsModule, EmployeeComplianceModule],
  controllers: [EmployeeDocumentsController],
  providers: [EmployeeDocumentsService],
  // Used by the carer app upload (employee-app/me/documents), 1 Dec 2026.
  exports: [EmployeeDocumentsService],
})
export class EmployeeDocumentsModule {}

