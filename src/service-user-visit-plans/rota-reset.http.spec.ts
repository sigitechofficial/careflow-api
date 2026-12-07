/**
 * RP-90 over HTTP: the organisation-wide rota wipe and the per-person developer reset are gone (404),
 * and the governed reset needs scheduling.rota.reset (the real PermissionsGuard runs here), a reason,
 * and stays behind RecordScopeGuard with the service user scope.
 */
import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ServiceUserVisitPlansController } from './service-user-visit-plans.controller';
import { VisitPlanGovernanceController } from './visit-plan-governance.controller';
import { ServiceUserVisitPlansService } from './service-user-visit-plans.service';
import { RotaResetService } from './rota-reset.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard, recordScopeRulesFor } from '../common/scope/record-scope.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';

const SU = '3f0c8b1e-7d0a-4c55-9a3e-2a9a2f0c1b11';
const REASON = 'Rota generated from the wrong plan version';

const COORDINATOR = {
  id: 'coord',
  roles: ['Care Coordinator'], roleKeys: ['CARE_COORDINATOR'],
  permissions: ['service_users.visit_plan.write', 'service_users.update', 'scheduling.write', 'scheduling.read'],
  accountKind: 'staff',
  assignedLocationIds: null,
};
const MANAGER = { ...COORDINATOR, id: 'mgr', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [...COORDINATOR.permissions, 'scheduling.rota.reset', 'scheduling.rota.reset.override'] };

let current: Record<string, unknown> = MANAGER;
const authAs: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    ctx.switchToHttp().getRequest().user = current;
    return true;
  },
};
const allow: CanActivate = { canActivate: () => true };

describe('RP-90 rota reset routes over HTTP', () => {
  let app: INestApplication;
  const rotaReset = {
    preview: jest.fn(async () => ({ data: { canReset: true } })),
    reset: jest.fn(async () => ({ message: 'Rota reset', data: { override: false } })),
  };
  const orgScope = { fromRequestUser: jest.fn(() => ({})), assertServiceUserInScope: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ServiceUserVisitPlansController, VisitPlanGovernanceController],
      providers: [
        { provide: ServiceUserVisitPlansService, useValue: {} },
        { provide: RotaResetService, useValue: rotaReset },
        { provide: OrgScopeService, useValue: orgScope },
        { provide: PermissionsGuard, useFactory: (r: Reflector) => new PermissionsGuard(r), inject: [Reflector] },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(authAs)
      .overrideGuard(RecordScopeGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.clearAllMocks();
    current = MANAGER;
  });

  const http = () => request(app.getHttpServer() as App);

  it('the organisation-wide wipe is not reachable at all (404), dry run included', async () => {
    await http().post('/visit-plans/dev/clear-visit-plans-and-rota').expect(404);
    await http().post('/visit-plans/dev/clear-visit-plans-and-rota?dryRun=true').expect(404);
  });

  it('the per-person developer reset is gone (404)', async () => {
    await http().post(`/service-users/${SU}/visit-plans/dev/clear-visit-plans-and-rota`).expect(404);
  });

  it('a coordinator with the everyday scheduling permissions is refused (403) and nothing runs', async () => {
    current = COORDINATOR;
    await http().post(`/service-users/${SU}/visit-plans/rota-reset`).send({ reason: REASON }).expect(403);
    await http().get(`/service-users/${SU}/visit-plans/rota-reset/preview`).expect(403);
    expect(rotaReset.reset).not.toHaveBeenCalled();
    expect(rotaReset.preview).not.toHaveBeenCalled();
  });

  it('a manager reaches the governed reset with the reason, the override reason and branch scope checked', async () => {
    await http()
      .post(`/service-users/${SU}/visit-plans/rota-reset`)
      .send({ reason: REASON, overrideReason: 'Branch manager approved this on the phone' })
      .expect(200);
    expect(orgScope.assertServiceUserInScope).toHaveBeenCalledWith(expect.anything(), SU);
    expect(rotaReset.reset).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mgr' }),
      SU,
      expect.objectContaining({ reason: REASON, overrideReason: 'Branch manager approved this on the phone' }),
      expect.anything(),
    );
    await http().get(`/service-users/${SU}/visit-plans/rota-reset/preview`).expect(200);
  });

  it('a missing or short reason, an unknown field, or a bad id is refused before the service', async () => {
    await http().post(`/service-users/${SU}/visit-plans/rota-reset`).send({}).expect(400);
    await http().post(`/service-users/${SU}/visit-plans/rota-reset`).send({ reason: 'too short' }).expect(400);
    await http().post(`/service-users/${SU}/visit-plans/rota-reset`).send({ reason: REASON, dryRun: true }).expect(400);
    await http().post('/service-users/not-a-uuid/visit-plans/rota-reset').send({ reason: REASON }).expect(400);
    expect(rotaReset.reset).not.toHaveBeenCalled();
  });

  it('declares scheduling.rota.reset and the service user record scope on both routes', () => {
    const proto = ServiceUserVisitPlansController.prototype as unknown as Record<string, object>;
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.resetRota)).toEqual(['scheduling.rota.reset']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.previewRotaReset)).toEqual(['scheduling.rota.reset']);
    expect(Reflect.getMetadata(GUARDS_METADATA, ServiceUserVisitPlansController)).toEqual(
      expect.arrayContaining([JwtAuthGuard, PermissionsGuard, RecordScopeGuard]),
    );
    for (const handler of [proto.resetRota, proto.previewRotaReset]) {
      expect(recordScopeRulesFor(new Reflector(), handler, ServiceUserVisitPlansController)).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'serviceUser', key: 'id' })]),
      );
    }
  });
});
