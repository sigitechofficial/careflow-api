/**
 * RP-10 over HTTP: every conversion entry point the admin uses (Convert on the enquiry and the board,
 * Mark as won, the quote page's Create service user, Start initial assessment) goes through the one
 * conversion flow (EnquiryConversionService) with the right agreement, activation, care-package and
 * idempotency inputs, and returns the same response shape (person, readiness, side effects). The flow
 * itself (same field set on every route) is covered by crm.service.spec.ts; this proves the routes,
 * the request validation and the guards' declarations reach it.
 */
import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { CrmController } from './crm.controller';
import { QuotationsController } from './quotations/quotations.controller';
import { CrmService } from './crm.service';
import { QuotationsService } from './quotations/quotations.service';
import { EnquiryConversionService } from './enquiry-conversion.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import { EnquiryMergeService } from './enquiry-merge.service';
import { EnquiryAssessmentBookingService } from './enquiry-assessment-booking.service';

const ENQ = '3f0c8b1e-7d0a-4c55-9a3e-2a9a2f0c1b11';
const QUO = '5b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';
const VER = '7a8b9c0d-1e2f-4a3b-9c5d-6e7f8a9b0c1d';
const user = { id: 'u1', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: ['crm.manage', 'service_users.create'], assignedLocationIds: null };

const allow: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    ctx.switchToHttp().getRequest().user = user;
    return true;
  },
};

const RESULT = (extra: Record<string, unknown> = {}) => ({
  message: 'ok',
  data: { serviceUserId: 'su1', created: true, readiness: { ready: false }, sideEffects: [{ kind: 'CARE_PACKAGE_DRAFT', status: 'DONE' }], ...extra },
});

describe('RP-10 conversion entry points over HTTP', () => {
  let app: INestApplication;
  const conversion = {
    convert: jest.fn(async () => RESULT()),
    activateFromEnquiry: jest.fn(async () => RESULT()),
    fromQuote: jest.fn(async () => RESULT({ carePackage: { created: true, error: null } })),
    startInitialAssessment: jest.fn(async () => RESULT({ created: true })),
    retrySideEffect: jest.fn(async () => ({ message: 'done', data: { status: 'DONE' } })),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [CrmController, QuotationsController],
      providers: [
        { provide: CrmService, useValue: {} },
        { provide: QuotationsService, useValue: {} },
        { provide: EnquiryConversionService, useValue: conversion },
        { provide: EnquiryMergeService, useValue: {} },
        { provide: EnquiryAssessmentBookingService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(allow)
      .overrideGuard(PermissionsGuard)
      .useValue(allow)
      .overrideGuard(RecordScopeGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const http = () => request(app.getHttpServer() as App);

  it('Convert (enquiry, board drop): agreement, activation, care package and the idempotency key reach the one flow', async () => {
    const res = await http()
      .post(`/crm/enquiries/${ENQ}/convert`)
      .set('Idempotency-Key', 'k-1')
      .send({ quotationVersionId: VER, activate: true, overrideReason: 'Council confirmed funding by phone', createCarePackage: true })
      .expect(201);
    expect(conversion.convert).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'u1' }),
      ENQ,
      expect.objectContaining({ quotationVersionId: VER, activate: true, overrideReason: 'Council confirmed funding by phone', createCarePackage: true }),
      expect.anything(),
      'k-1',
    );
    expect(res.body.data).toEqual(expect.objectContaining({ serviceUserId: 'su1', sideEffects: expect.any(Array) }));
  });

  it('Convert with a commissioning confirmation (no quote) is accepted; an unknown field is refused before the flow', async () => {
    await http()
      .post(`/crm/enquiries/${ENQ}/convert`)
      .send({ commissioning: { reference: 'CP-001', commissionedBy: 'RBG' } })
      .expect(201);
    expect(conversion.convert.mock.calls[0][2]).toEqual(expect.objectContaining({ commissioning: expect.objectContaining({ reference: 'CP-001' }) }));
    await http().post(`/crm/enquiries/${ENQ}/convert`).send({ stage: 'WON' }).expect(400);
    expect(conversion.convert).toHaveBeenCalledTimes(1);
  });

  it('Mark as won (activate-service-user): the same flow with activation and the override', async () => {
    await http().post(`/crm/enquiries/${ENQ}/activate-service-user`).set('Idempotency-Key', 'k-2').send({ overrideReason: 'Hospital discharge today' }).expect(201);
    expect(conversion.activateFromEnquiry).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1' }), ENQ, expect.anything(), { reason: 'Hospital discharge today' }, 'k-2', { confirmDuplicate: false });
  });

  it('Quote page Create service user: the same flow from that accepted version, with its draft care package', async () => {
    const res = await http()
      .post(`/crm/enquiries/${ENQ}/quotations/${QUO}/versions/${VER}/service-user`)
      .send({ createCarePackage: true })
      .expect(201);
    expect(conversion.fromQuote).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1' }), ENQ, VER, { createCarePackage: true, override: { reason: undefined }, confirmDuplicate: false }, expect.anything());
    expect(res.body.data.carePackage).toEqual({ created: true, error: null });
  });

  it('Start initial assessment: the Pre-admission person and their draft assessment as a side effect', async () => {
    const res = await http().post(`/crm/enquiries/${ENQ}/initial-assessment`).set('Idempotency-Key', 'k-3').expect(201);
    expect(conversion.startInitialAssessment).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1' }), ENQ, expect.anything(), 'k-3', { confirmDuplicate: false });
    expect(res.body.data.sideEffects).toBeDefined();
  });

  it('A4: "create a new person anyway" (confirmDuplicate) reaches every person-making route', async () => {
    await http().post(`/crm/enquiries/${ENQ}/initial-assessment`).send({ confirmDuplicate: true }).expect(201);
    expect(conversion.startInitialAssessment.mock.calls[0][4]).toEqual({ confirmDuplicate: true });
    await http().post(`/crm/enquiries/${ENQ}/activate-service-user`).send({ confirmDuplicate: true }).expect(201);
    expect(conversion.activateFromEnquiry.mock.calls[0][5]).toEqual({ confirmDuplicate: true });
    await http().post(`/crm/enquiries/${ENQ}/convert`).send({ confirmDuplicate: true, commissioning: { reference: 'CP-001' } }).expect(201);
    expect(conversion.convert.mock.calls[0][2]).toEqual(expect.objectContaining({ confirmDuplicate: true }));
    await http().post(`/crm/enquiries/${ENQ}/quotations/${QUO}/versions/${VER}/service-user`).send({ confirmDuplicate: true }).expect(201);
    expect(conversion.fromQuote.mock.calls[0][3]).toEqual(expect.objectContaining({ confirmDuplicate: true }));
  });

  it('every entry point that makes a person needs crm.manage and service_users.create', () => {
    const perms = (cls: object, method: string) => Reflect.getMetadata(PERMISSIONS_KEY, (cls as { prototype: Record<string, unknown> }).prototype[method]);
    expect(perms(CrmController, 'convert')).toEqual(['crm.manage', 'service_users.create']);
    expect(perms(CrmController, 'startInitialAssessment')).toEqual(['crm.manage', 'service_users.create']);
    expect(perms(CrmController, 'linkServiceUser')).toEqual(['crm.manage', 'service_users.create']);
    expect(perms(QuotationsController, 'createServiceUser')).toEqual(['crm.manage', 'service_users.create']);
  });
});
