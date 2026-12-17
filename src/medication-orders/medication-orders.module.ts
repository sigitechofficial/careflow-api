import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { MedicationOrdersController } from './medication-orders.controller';
import { MedicationOrdersService } from './medication-orders.service';

@Module({
  imports: [PrismaModule, AuditLogsModule],
  controllers: [MedicationOrdersController],
  providers: [MedicationOrdersService],
})
export class MedicationOrdersModule {}
