import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { UsersModule } from '../../users/users.module';
import { SignInLockModule } from '../sign-in-lock/sign-in-lock.module';
import { MyTwoStepController, OfficeTwoStepController } from './two-step.controller';
import { TwoStepService } from './two-step.service';

@Module({
  imports: [AuditLogsModule, UsersModule, SignInLockModule],
  controllers: [MyTwoStepController, OfficeTwoStepController],
  providers: [TwoStepService],
  exports: [TwoStepService],
})
export class TwoStepModule {}
