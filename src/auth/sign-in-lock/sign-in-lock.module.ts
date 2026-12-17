import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { SignInLockService } from './sign-in-lock.service';

@Module({
  imports: [AuditLogsModule],
  providers: [SignInLockService],
  exports: [SignInLockService],
})
export class SignInLockModule {}
