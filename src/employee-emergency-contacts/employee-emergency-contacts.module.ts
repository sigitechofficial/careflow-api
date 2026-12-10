import { Module } from '@nestjs/common';
import { EmployeeEmergencyContactsController } from './employee-emergency-contacts.controller';
import { EmployeeEmergencyContactsService } from './employee-emergency-contacts.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';

@Module({
  imports: [AuditLogsModule],
  controllers: [EmployeeEmergencyContactsController],
  providers: [EmployeeEmergencyContactsService],
  // ME-P2 (D42): the carer app adds and corrects the carer's own contacts through the same service.
  exports: [EmployeeEmergencyContactsService],
})
export class EmployeeEmergencyContactsModule {}

