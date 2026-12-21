import { SYSTEM_ROLE } from '../common/auth/system-roles';
import {
  CALENDAR_MANAGER_ROLES,
  ServiceUserCalendarNotificationHook,
} from './service-user-calendar-notification.hook';

/** EV-1: "Managers" ticked on a service user event also tells Super Admins. */
const ROLES = [
  { id: 'r-super', systemKey: SYSTEM_ROLE.SUPER_ADMIN },
  { id: 'r-manager', systemKey: SYSTEM_ROLE.MANAGER },
  { id: 'r-carer', systemKey: SYSTEM_ROLE.CARER_DOMESTIC },
];
const USER_ROLES = [
  { userId: 'super-1', roleId: 'r-super' },
  { userId: 'manager-north', roleId: 'r-manager' },
  { userId: 'manager-south', roleId: 'r-manager' },
  { userId: 'carer-1', roleId: 'r-carer' },
];
const USER_LOCATIONS = [
  // A Super Admin linked to one branch still hears about every branch.
  { userId: 'super-1', locationId: 'south' },
  { userId: 'manager-north', locationId: 'north' },
  { userId: 'manager-south', locationId: 'south' },
];

const prisma = {
  role: {
    findMany: jest.fn(async ({ where }: { where: { systemKey: { in: string[] } } }) =>
      ROLES.filter((r) => where.systemKey.in.includes(r.systemKey)),
    ),
  },
  userRole: {
    findMany: jest.fn(async ({ where }: { where: { roleId: { in: string[] } } }) =>
      USER_ROLES.filter((l) => where.roleId.in.includes(l.roleId)),
    ),
  },
  userLocation: {
    findMany: jest.fn(async ({ where }: { where: { userId: { in: string[] } } }) =>
      USER_LOCATIONS.filter((l) => where.userId.in.includes(l.userId)),
    ),
  },
};

const hook = new ServiceUserCalendarNotificationHook(prisma as never);
const su = { firstName: 'Enid', lastName: 'Morrison', preferredName: null, keyWorkerId: null, namedNurseId: null, locationId: 'north' };
const event = (notifyManager: boolean) => ({ notifyKeyWorker: false, notifyNamedNurse: false, notifyManager }) as never;

describe('service user event: Managers', () => {
  it('includes Super Admin in the Manager roles', () => {
    expect(CALENDAR_MANAGER_ROLES).toEqual(
      expect.arrayContaining([SYSTEM_ROLE.SUPER_ADMIN, SYSTEM_ROLE.MANAGER, SYSTEM_ROLE.REGISTERED_MANAGER]),
    );
  });

  it('tells Super Admins and the branch managers when Managers is ticked', async () => {
    const ids = await hook.recipientsFor(event(true), su as never);
    expect(ids.sort()).toEqual(['manager-north', 'super-1']);
  });

  it('does not tell the Super Admin about their own event', async () => {
    const ids = await hook.recipientsFor(event(true), su as never, 'super-1');
    expect(ids).toEqual(['manager-north']);
  });

  it('tells nobody in the office when Managers is not ticked', async () => {
    expect(await hook.recipientsFor(event(false), su as never)).toEqual([]);
  });
});
