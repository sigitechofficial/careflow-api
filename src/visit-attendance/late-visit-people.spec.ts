import { chosenLateVisitPeople } from './late-visit-people';

const area = '11111111-1111-4111-8111-111111111111';

describe('people chosen per branch for late visits (SET-2)', () => {
  it('gives their office logins, leaving out anyone without one', async () => {
    const prisma = {
      employeePortalAccount: { findMany: jest.fn().mockResolvedValue([{ employeeId: 'e1', userId: 'u1' }]) },
    };
    const people = await chosenLateVisitPeople(prisma as never, [
      { zoneKey: 'n', label: 'North', scheduleAreaId: area, emailEmployeeIds: ['e1', 'e2'], notificationEmployeeIds: ['e2'] },
    ]);
    expect(people.get(area)).toEqual({ notify: [], email: ['u1'] });
  });
  it('asks nothing when nobody was chosen', async () => {
    const findMany = jest.fn();
    expect((await chosenLateVisitPeople({ employeePortalAccount: { findMany } } as never, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});
