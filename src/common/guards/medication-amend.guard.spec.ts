import { MedicationAmendGuard } from './medication-amend.guard';

const run = (opts: { method?: string; roles?: unknown; holds?: boolean; roleKeys?: string[] }) => {
  const prisma = {
    organisationGeneralSettings: { findFirst: async () => ({ optionalMedicationAmendRoles: opts.roles ?? [] }) },
    userRole: { findFirst: async () => (opts.holds ? { id: 'x' } : null) },
  };
  const ctx = {
    switchToHttp: () => ({
      getRequest: () => ({ method: opts.method ?? 'PATCH', user: { id: 'u', roles: [], roleKeys: opts.roleKeys ?? [], permissions: [] } }),
    }),
  };
  return new MedicationAmendGuard(prisma as never).canActivate(ctx as never);
};

describe('roles that can change medicines (SET-2)', () => {
  it('lets anyone with the permission through when no role is chosen', async () => {
    await expect(run({})).resolves.toBe(true);
  });
  it('refuses a change by someone outside the chosen roles, never a read', async () => {
    await expect(run({ roles: ['r1'] })).rejects.toThrow('Your role cannot change medicines');
    await expect(run({ roles: ['r1'], method: 'GET' })).resolves.toBe(true);
    await expect(run({ roles: ['r1'], holds: true })).resolves.toBe(true);
  });
  it('never locks out a Super Admin', async () => {
    await expect(run({ roles: ['r1'], roleKeys: ['SUPER_ADMIN'] })).resolves.toBe(true);
  });
});
