import { IncidentPersonKind } from '@prisma/client';
import { EmployeeAppVisitsService } from './employee-app-visits.service';
import { carerAppInvolvedServiceUserIds } from '../incidents/incidents.service';

/** IN5 (run 25): an incident reported on a visit belongs to that visit's client. */
describe('incident on a visit: the client (IN5)', () => {
  const svc = Object.create(
    EmployeeAppVisitsService.prototype,
  ) as EmployeeAppVisitsService;
  const base = {
    employeeId: 'e1',
    userId: 'u1',
    timeZone: 'Europe/London',
    visitCarerIds: ['e1'],
    now: '2026-12-10T13:00:00.000Z',
  };
  const dto = { body: 'Abeeha slipped in the bathroom', incidentType: 'Fall' };

  it('no person chosen on a visit: the visit’s client is the person affected', () => {
    const p = svc.buildCarerAppIncidentParams(dto as never, {
      ...base,
      scheduledJobId: 'job-1',
      serviceUserId: 'su1',
    });
    expect(p.primaryServiceUserId).toBe('su1');
    expect(p.affectedPersonKinds).toEqual([IncidentPersonKind.SERVICE_USER]);
  });

  it('a person chosen by the carer is kept (staff injury on a visit)', () => {
    const p = svc.buildCarerAppIncidentParams(
      { ...dto, affectedPersonKinds: ['EMPLOYEE'] } as never,
      {
        ...base,
        scheduledJobId: 'job-1',
        serviceUserId: 'su1',
      },
    );
    expect(p.primaryServiceUserId).toBeNull();
    expect(p.affectedPersonKinds).toEqual([IncidentPersonKind.EMPLOYEE]);
  });

  it('outside a visit nothing is assumed', () => {
    const p = svc.buildCarerAppIncidentParams(dto as never, {
      ...base,
      scheduledJobId: null,
      serviceUserId: 'su1',
    });
    expect(p.affectedPersonKinds).toEqual([]);
  });

  it('the visit’s client is always among the people involved, even when staff were affected', () => {
    expect(
      carerAppInvolvedServiceUserIds({
        primaryServiceUserId: null,
        scheduledJobId: 'job-1',
        visitServiceUserId: 'su1',
      }),
    ).toEqual(['su1']);
    expect(
      carerAppInvolvedServiceUserIds({
        primaryServiceUserId: 'su1',
        scheduledJobId: 'job-1',
        visitServiceUserId: 'su1',
      }),
    ).toEqual(['su1']);
  });
});
