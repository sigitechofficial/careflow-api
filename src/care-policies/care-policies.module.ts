import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CarePoliciesController } from './care-policies.controller';
import {
  CarePolicyAlertRouteResolver,
  CarePolicyService,
} from './care-policy.service';

/** RC14: care-policy settings (the rules every restriction and routing choice reads). */
@Module({
  imports: [PrismaModule],
  controllers: [CarePoliciesController],
  providers: [CarePolicyService, CarePolicyAlertRouteResolver],
  exports: [CarePolicyService, CarePolicyAlertRouteResolver],
})
export class CarePoliciesModule {}
