import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { PermissionsGuard } from '../guards/permissions.guard';
import { RecordScopeGuard } from '../scope/record-scope.guard';
import { HttpExceptionFilter } from '../filters/http-exception.filter';
import { withoutQuery } from '../utils/url-without-query.util';
import { EmployeesController } from '../../employees/employees.controller';
import { EmployeesService } from '../../employees/employees.service';
import { EmployeeReviewsController } from '../../employee-reviews/employee-reviews.controller';
import { EmployeeReviewsService } from '../../employee-reviews/employee-reviews.service';
import { ServiceUsersController } from '../../service-users/service-users.controller';
import { ServiceUsersService } from '../../service-users/service-users.service';
import { CrmController } from '../../crm/crm.controller';
import { CrmService } from '../../crm/crm.service';

/**
 * SET-1: delete reasons and the duplicates check use the request body. For one release the old
 * addresses also work, because the API is deployed before the admin and people keep tabs open.
 * The "older admin tab" tests go when the fallbacks do.
 */
const ID = '3f0c8b1e-7d0a-4c55-9a3e-2a9a2f0c1b11';
const REVIEW = '5b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';
const allow: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    ctx.switchToHttp().getRequest().user = { id: 'u1', roles: [], permissions: [] };
    return true;
  },
};

describe('SET-1 over HTTP', () => {
  let app: INestApplication;
  const employees = { softDelete: jest.fn(async () => ({})) };
  const serviceUsers = { softDelete: jest.fn(async () => ({})) };
  const reviews = { remove: jest.fn(async () => ({})) };
  const crm = { duplicates: jest.fn(async () => ({ data: {} })) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EmployeesController, EmployeeReviewsController, ServiceUsersController, CrmController],
      providers: [
        { provide: EmployeesService, useValue: employees },
        { provide: ServiceUsersService, useValue: serviceUsers },
        { provide: EmployeeReviewsService, useValue: reviews },
        { provide: CrmService, useValue: crm },
      ],
    })
      .useMocker(() => ({}))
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
  const last = (fn: jest.Mock) => fn.mock.calls[0] as unknown[];

  describe.each([
    ['employee', `/employees/${ID}`, () => last(employees.softDelete)[3]],
    ['service user', `/service-users/${ID}`, () => last(serviceUsers.softDelete)[3]],
    ['employee review', `/employees/${ID}/reviews/${REVIEW}`, () => last(reviews.remove)[3]],
  ])('deleting an %s', (_name, path, recorded) => {
    it('records the reason from the body, which wins over the address', async () => {
      await http().delete(path).query({ reason: 'old' }).send({ reason: ' Added by mistake ' }).expect(200);
      expect(recorded()).toBe('Added by mistake');
    });

    it('older admin tab: records the reason from the address, cut to 500 characters', async () => {
      await http().delete(path).query({ reason: 'Added twice' }).expect(200);
      expect(recorded()).toBe('Added twice');
      jest.clearAllMocks();
      await http().delete(path).query({ reason: 'x'.repeat(600) }).expect(200);
      expect(recorded()).toBe('x'.repeat(500));
    });

    it('passes no reason on when none was given', async () => {
      await http().delete(path).expect(200);
      expect(recorded()).toBeUndefined();
    });
  });

  it('checks for duplicates from the body; an older admin tab can still use the address', async () => {
    const person = { firstName: 'Abeeha', lastName: 'Journey', dateOfBirth: '1941-03-04', nhsNumber: '9434765919' };
    await http().post('/crm/enquiries/duplicates').send(person).expect(200);
    await http().get('/crm/enquiries/duplicates').query(person).expect(200);
    expect(crm.duplicates).toHaveBeenCalledTimes(2);
    for (const [, sent] of crm.duplicates.mock.calls as unknown[][]) expect(sent).toMatchObject(person);
  });

  it('log and audit entries leave the query out', () => {
    expect(withoutQuery('/crm/enquiries/duplicates?nhsNumber=9434765919')).toBe('/crm/enquiries/duplicates');
    expect(withoutQuery(undefined)).toBeUndefined();
  });
});
