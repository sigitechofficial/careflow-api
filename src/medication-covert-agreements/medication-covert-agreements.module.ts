import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { MedicationCovertAgreementsController } from './medication-covert-agreements.controller';
import { MedicationCovertAgreementsService } from './medication-covert-agreements.service';

@Module({
  imports: [PrismaModule, AuditLogsModule],
  controllers: [MedicationCovertAgreementsController],
  providers: [MedicationCovertAgreementsService],
})
export class MedicationCovertAgreementsModule {}
