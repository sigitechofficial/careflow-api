import { Module } from '@nestjs/common';
import { TemporaryInspectorsController } from './temporary-inspectors.controller';
import { TemporaryInspectorsService } from './temporary-inspectors.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';

@Module({
  imports: [AuditLogsModule],
  controllers: [TemporaryInspectorsController],
  providers: [TemporaryInspectorsService],
  exports: [TemporaryInspectorsService],
})
export class TemporaryInspectorsModule {}
