/** RP-42: the HR "expiring documents" list (which carries staff file links) is limited to the user's branches. */
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { HrDocumentsService } from './hr-documents.service';

describe('HrDocumentsService.expiring branch scope', () => {
  function serviceWith() {
    const prisma: any = { employeeDocument: { findMany: jest.fn(() => Promise.resolve([])) } };
    return { prisma, service: new HrDocumentsService(prisma, {} as never, new OrgScopeService(prisma)) };
  }
  const employeeWhere = (prisma: any) => prisma.employeeDocument.findMany.mock.calls[0][0].where.employee;

  it('a branch user sees only staff employed in their branches', async () => {
    const { prisma, service } = serviceWith();
    await service.expiring(30, { id: 'u', roles: ['HR'], roleKeys: ['HR'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] } as never);
    expect(employeeWhere(prisma).AND).toEqual([
      {
        employment: {
          is: {
            accessAllZones: false,
            OR: [
              { locationId: { in: ['loc-a'] } },
              { baseLocationId: { in: ['loc-a'] } },
              { floorLocations: { some: { locationId: { in: ['loc-a'] } } } },
            ],
          },
        },
      },
    ]);
  });

  it('company-wide users are unfiltered', async () => {
    const { prisma, service } = serviceWith();
    await service.expiring(30, { id: 'a', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null } as never);
    expect(employeeWhere(prisma).AND).toBeUndefined();
  });
});
