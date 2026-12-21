import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { EmployeeBecameActive } from './employee-became-active';

@Module({
  imports: [MailModule],
  providers: [EmployeeBecameActive],
  exports: [EmployeeBecameActive],
})
export class EmployeeBecameActiveModule {}
