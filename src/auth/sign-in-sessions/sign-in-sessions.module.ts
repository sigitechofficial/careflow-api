import { Global, Module } from '@nestjs/common';
import { SignInSessionsService } from './sign-in-sessions.service';
import { EmergencyLockdownService } from './emergency-lockdown';
import { CarerWebLoginService } from './carer-web-login';
import { CarerPeopleService } from '../../employee-app/carer-visible-people';

/** Signed-in devices (office website and Care app): used by sign-in, renewal, every request, and account changes. */
@Global()
@Module({
  providers: [
    SignInSessionsService,
    EmergencyLockdownService,
    CarerWebLoginService,
    CarerPeopleService,
  ],
  exports: [
    SignInSessionsService,
    EmergencyLockdownService,
    CarerWebLoginService,
    CarerPeopleService,
  ],
})
export class SignInSessionsModule {}
