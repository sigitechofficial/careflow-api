import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { OrgScopeModule } from '../common/org-scope/org-scope.module';
import { SignInSessionsModule } from '../auth/sign-in-sessions/sign-in-sessions.module';
import { TextMessagesModule } from '../text-messages/text-messages.module';
import { CareAlertsModule } from '../care-alerts/care-alerts.module';
import { ApprovalsModule } from '../approvals/approvals.module';
import { CARE_ALERT_ROUTE_RESOLVER } from '../care-alerts/care-alert.service';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyAlertRouteResolver } from './care-policy.service';

describe('RC14 module wiring', () => {
  it('the care-alert pipeline reads routes from the care policy service', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ScheduleModule.forRoot(),
        OrgScopeModule,
        SignInSessionsModule,
        TextMessagesModule,
        // Global in the app (RP-37); billing, reached through the alert graph, asks for it.
        ApprovalsModule,
        CareAlertsModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    expect(moduleRef.get(CARE_ALERT_ROUTE_RESOLVER)).toBeInstanceOf(
      CarePolicyAlertRouteResolver,
    );
  });
});
