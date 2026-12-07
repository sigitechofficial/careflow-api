/**
 * JRY-183 over HTTP: "Reset to planned" needs scheduling.visit.reset (the real PermissionsGuard runs here),
 * no longer accepts scheduled_jobs_housekeeping.complete (Staff Allocation, coordinators), needs a reason
 * of 20 characters, and has a preview with the same permission.
 */
import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ScheduledJobsHousekeepingController } from './scheduled-jobs-housekeeping.controller';
import { ScheduledJobsHousekeepingService } from './scheduled-jobs-housekeeping.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';

const JOB = '3f0c8b1e-7d0a-4c55-9a3e-2a9a2f0c1b11';
const REASON = 'Carer clocked into the wrong visit by mistake';

const STAFF_ALLOCATION = {
  id: 'sa',
  roles: ['Staff Allocation'],
  roleKeys: ['STAFF_ALLOCATION'],
  permissions: ['scheduled_jobs_housekeeping.read', 'scheduled_jobs_housekeeping.complete'],
  accountKind: 'user',
  assignedLocationIds: ['b1'],
};
const MANAGER = { ...STAFF_ALLOCATION, id: 'mgr', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [...STAFF_ALLOCATION.permissions, 'scheduling.visit.reset', 'scheduling.visit.reset.override'] };

let current: Record<string, unknown> = MANAGER;
const authAs: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    ctx.switchToHttp().getRequest().user = current;
    return true;
  },
};

describe('JRY-183 visit reset routes over HTTP', () => {
  let app: INestApplication;
  const service = {
    resetJobDelivery: jest.fn(async () => ({ message: 'Visit reset to planned', data: { id: JOB } })),
    resetJobDeliveryPreview: jest.fn(async () => ({ data: { canReset: true } })),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ScheduledJobsHousekeepingController],
      providers: [
        { provide: ScheduledJobsHousekeepingService, useValue: service },
        { provide: PermissionsGuard, useFactory: (r: Reflector) => new PermissionsGuard(r), inject: [Reflector] },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(authAs)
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

  it('Staff Allocation (scheduled_jobs_housekeeping.complete only) is refused 403 and nothing runs', async () => {
    current = STAFF_ALLOCATION;
    await http().post(`/scheduled-jobs-housekeeping/jobs/${JOB}/reset-delivery`).send({ reason: REASON }).expect(403);
    await http().get(`/scheduled-jobs-housekeeping/jobs/${JOB}/reset-delivery/preview`).expect(403);
    expect(service.resetJobDelivery).not.toHaveBeenCalled();
    expect(service.resetJobDeliveryPreview).not.toHaveBeenCalled();
  });

  it('a manager reaches the reset with the reason and the override reason', async () => {
    await http()
      .post(`/scheduled-jobs-housekeeping/jobs/${JOB}/reset-delivery`)
      .send({ reason: REASON, overrideReason: 'Manager confirmed the SOS was a test press' })
      .expect(201);
    expect(service.resetJobDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mgr' }),
      JOB,
      expect.objectContaining({ reason: REASON, overrideReason: 'Manager confirmed the SOS was a test press' }),
      expect.anything(),
    );
    await http().get(`/scheduled-jobs-housekeeping/jobs/${JOB}/reset-delivery/preview`).expect(200);
  });

  it('a missing or short reason, an unknown field, or a bad id is refused before the service', async () => {
    await http().post(`/scheduled-jobs-housekeeping/jobs/${JOB}/reset-delivery`).send({}).expect(400);
    await http().post(`/scheduled-jobs-housekeeping/jobs/${JOB}/reset-delivery`).send({ reason: 'wrong visit' }).expect(400);
    await http().post(`/scheduled-jobs-housekeeping/jobs/${JOB}/reset-delivery`).send({ reason: REASON, wipe: true }).expect(400);
    await http().post('/scheduled-jobs-housekeeping/jobs/not-a-uuid/reset-delivery').send({ reason: REASON }).expect(400);
    expect(service.resetJobDelivery).not.toHaveBeenCalled();
  });

  it('declares scheduling.visit.reset on both routes (not scheduled_jobs_housekeeping.complete)', () => {
    const proto = ScheduledJobsHousekeepingController.prototype as unknown as Record<string, object>;
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.resetDelivery)).toEqual(['scheduling.visit.reset']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.resetDeliveryPreview)).toEqual(['scheduling.visit.reset']);
  });
});
