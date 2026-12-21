import { ConflictException } from '@nestjs/common';
import { IncidentsService } from './incidents.service';
import { EmployeeAppProfileService } from '../employee-app/employee-app-profile.service';

/** SET-2: the two carer incident limits (General settings › Incident Management). Both start off. */
describe('carer incident limits', () => {
  const settings = (over: object) => ({ organisationGeneralSettings: { findFirst: async () => over } });
  const editCheck = (over: object, reportedAt: Date) => {
    const svc = Object.assign(Object.create(IncidentsService.prototype), { prisma: settings(over) });
    return svc.assertInsideCarerEditTime(reportedAt) as Promise<void>;
  };
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

  it('off: a carer can change a report however old it is', async () => {
    await expect(editCheck({ incidentEditLimitEnabled: false, incidentDetailsEditableMinutes: 1 }, minutesAgo(9999))).resolves.toBeUndefined();
  });

  it('on: allowed inside the minutes, refused after them with who to call', async () => {
    const on = { incidentEditLimitEnabled: true, incidentDetailsEditableMinutes: 60 };
    await expect(editCheck(on, minutesAgo(59))).resolves.toBeUndefined();
    await expect(editCheck(on, minutesAgo(61))).rejects.toThrow(ConflictException);
    await expect(editCheck(on, minutesAgo(61))).rejects.toThrow('Call the office');
  });

  async function listWhere(over: object) {
    const findMany = jest.fn(async (_: { where: Record<string, unknown> }) => []);
    const svc = Object.assign(Object.create(EmployeeAppProfileService.prototype), {
      prisma: { ...settings(over), incident: { findMany } },
    }) as EmployeeAppProfileService;
    await svc.getMyIncidents('e1', new Date('2027-07-05T12:00:00Z'));
    return findMany.mock.calls[0][0].where;
  }

  it('list: everything when off; when on, closed incidents leave it after the hours and open ones stay', async () => {
    expect(await listWhere({ incidentDisplayLimitEnabled: false, incidentDisplayHours: 12 })).not.toHaveProperty('OR');
    expect((await listWhere({ incidentDisplayLimitEnabled: true, incidentDisplayHours: 12 })).OR).toEqual([
      { status: { not: 'CLOSED' } },
      { closedAt: null },
      { closedAt: { gte: new Date('2027-07-05T00:00:00Z') } },
    ]);
  });
});
