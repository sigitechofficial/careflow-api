/**
 * QA-V4-001 over HTTP: the real RolesController / UsersController, RolesService / UsersService and
 * PermissionsGuard run against an in-memory identity store. Proves every escalation path the QA run
 * found (and the ones next to it) is refused and audited, and that a Super Admin can still manage roles.
 */
import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';
import { UsersController } from '../users/users.controller';
import { UsersService } from '../users/users.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { CarePolicyService } from '../care-policies/care-policy.service';

type Role = { id: string; name: string; systemKey: string | null; isActive: boolean; deletedAt: null; description: string | null; perms: string[] };
type User = { id: string; email: string; isActive: boolean; deletedAt: null; roleIds: string[]; locationIds: string[]; firstName: null; lastName: null };

const GREENWICH = '1df48044-2bf1-4dbc-855d-912c029a63da';
const MERTON = 'ca3bf765-ef20-48d6-b55d-1e4a64cc859f';
const ALL_PERMS = ['roles.manage', 'permissions.manage', 'users.create', 'users.read', 'audit_logs.delete', 'crm.manage', 'employees.update', 'service_users.read'];

function store() {
  const roles: Role[] = [
    { id: 'r-super', name: 'Super Admin', systemKey: 'SUPER_ADMIN', isActive: true, deletedAt: null, description: null, perms: [...ALL_PERMS] },
    { id: 'r-admin', name: 'Admin', systemKey: 'ADMIN', isActive: true, deletedAt: null, description: null, perms: ['roles.manage', 'users.create', 'users.read', 'audit_logs.delete', 'crm.manage', 'service_users.read'] },
    { id: 'r-branch', name: 'Branch Admin', systemKey: 'BRANCH_ADMIN', isActive: true, deletedAt: null, description: null, perms: ['roles.manage', 'users.create', 'users.read', 'service_users.read'] },
    { id: 'r-carer', name: 'Carer/Domestic', systemKey: 'CARER_DOMESTIC', isActive: true, deletedAt: null, description: null, perms: [] },
    { id: 'r-ops', name: 'Ops Lead', systemKey: null, isActive: true, deletedAt: null, description: null, perms: ['crm.manage', 'service_users.read'] },
    { id: 'r-viewer', name: 'Viewer', systemKey: null, isActive: true, deletedAt: null, description: null, perms: ['service_users.read'] },
  ];
  const users: User[] = [
    { id: 'u-sa', email: 'sa@x', isActive: true, deletedAt: null, roleIds: ['r-super'], locationIds: [], firstName: null, lastName: null },
    { id: 'u-sa2', email: 'sa2@x', isActive: true, deletedAt: null, roleIds: ['r-super'], locationIds: [], firstName: null, lastName: null },
    { id: 'u-ba', email: 'ba@x', isActive: true, deletedAt: null, roleIds: ['r-branch'], locationIds: [GREENWICH], firstName: null, lastName: null },
    { id: 'u-carer-g', email: 'cg@x', isActive: true, deletedAt: null, roleIds: ['r-carer'], locationIds: [GREENWICH], firstName: null, lastName: null },
    { id: 'u-carer-m', email: 'cm@x', isActive: true, deletedAt: null, roleIds: ['r-carer'], locationIds: [MERTON], firstName: null, lastName: null },
  ];
  const roleOut = (r: Role) => ({
    ...r,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    rolePermissions: r.perms.map((key) => ({ permission: { id: `p-${key}`, key, description: null } })),
    _count: { userRoles: users.filter((u) => u.roleIds.includes(r.id)).length },
  });
  const userOut = (u: User) => ({
    ...u,
    userRoles: u.roleIds.map((id) => ({ role: roleOut(roles.find((r) => r.id === id)!) })),
    userLocations: u.locationIds.map((locationId) => ({ locationId })),
  });
  const ci = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const prisma: Record<string, any> = {
    role: {
      findMany: jest.fn(async ({ where }: { where?: Record<string, any> } = {}) => {
        let rows = roles;
        if (where?.name?.in) rows = rows.filter((r) => where.name.in.includes(r.name));
        if (where?.name?.equals) rows = rows.filter((r) => ci(r.name, where.name.equals));
        if (where?.NOT?.id) rows = rows.filter((r) => r.id !== where.NOT.id);
        if (where?.isActive !== undefined) rows = rows.filter((r) => r.isActive === where.isActive);
        return rows.map(roleOut);
      }),
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => {
        const r = roles.find((x) => x.id === where.id);
        return r ? roleOut(r) : null;
      }),
      create: jest.fn(async ({ data }: { data: { name: string; description: string | null } }) => {
        const r: Role = { id: `r-new-${roles.length}`, name: data.name, description: data.description, systemKey: null, isActive: true, deletedAt: null, perms: [] };
        roles.push(r);
        return roleOut(r);
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<Role> }) => {
        const r = roles.find((x) => x.id === where.id)!;
        // the database trigger: built-in roles keep their name and stay on
        if (r.systemKey && ((data.name && data.name !== r.name) || data.isActive === false)) throw new Error('CF_ROLE_SYSTEM_LOCKED');
        Object.assign(r, { ...('name' in data ? { name: data.name } : {}), ...('isActive' in data ? { isActive: data.isActive } : {}), ...('description' in data ? { description: data.description } : {}) });
        return roleOut(r);
      }),
    },
    permission: {
      findMany: jest.fn(async ({ where }: { where: { key: { in: string[] } } }) =>
        where.key.in.filter((k) => ALL_PERMS.includes(k)).map((key) => ({ id: `p-${key}`, key })),
      ),
    },
    rolePermission: {
      deleteMany: jest.fn(async ({ where }: { where: { roleId: string } }) => {
        roles.find((r) => r.id === where.roleId)!.perms = [];
      }),
      createMany: jest.fn(async ({ data }: { data: Array<{ roleId: string; permissionId: string }> }) => {
        for (const d of data) roles.find((r) => r.id === d.roleId)!.perms.push(d.permissionId.replace(/^p-/, ''));
      }),
    },
    user: {
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => {
        const u = users.find((x) => x.id === where.id);
        return u ? userOut(u) : null;
      }),
    },
    userRole: {
      count: jest.fn(async ({ where }: { where: { userId: { not: string } } }) =>
        users.filter((u) => u.id !== where.userId.not && u.isActive && u.roleIds.includes('r-super')).length,
      ),
      deleteMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
        users.find((u) => u.id === where.userId)!.roleIds = [];
      }),
      createMany: jest.fn(async ({ data }: { data: Array<{ userId: string; roleId: string }> }) => {
        for (const d of data) users.find((u) => u.id === d.userId)!.roleIds.push(d.roleId);
      }),
    },
    location: { findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id }))) },
    userLocation: {
      deleteMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
        users.find((u) => u.id === where.userId)!.locationIds = [];
      }),
      createMany: jest.fn(async ({ data }: { data: Array<{ userId: string; locationId: string }> }) => {
        for (const d of data) users.find((u) => u.id === d.userId)!.locationIds.push(d.locationId);
      }),
    },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };
  return { roles, users, prisma };
}

const actor = (id: string, roleKeys: string[], permissions: string[], assignedLocationIds: string[] | null) => ({
  id,
  email: `${id}@x`,
  roles: [],
  roleKeys,
  permissions,
  accountKind: 'user',
  assignedLocationIds,
});
const SUPER = actor('u-sa', ['SUPER_ADMIN'], [...ALL_PERMS], null);
const ADMIN = actor('u-admin', ['ADMIN'], ['roles.manage', 'permissions.manage', 'users.create', 'users.read', 'audit_logs.delete', 'crm.manage', 'service_users.read'], null);
// The QA-V4-001 attacker: Branch Admin, Greenwich only, with roles.manage (and, worst case, permissions.manage).
const BRANCH = actor('u-ba', ['BRANCH_ADMIN'], ['roles.manage', 'users.create', 'users.read', 'service_users.read'], [GREENWICH]);
const BRANCH_WITH_PERMS = { ...BRANCH, permissions: [...BRANCH.permissions, 'permissions.manage'] };
// Someone who renamed their custom role to look like Admin gets nothing from the name.
const FAKE_ADMIN = { ...BRANCH, roles: ['Admin'], roleKeys: [] as string[] };

let current: Record<string, unknown> = SUPER;
const authAs: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    ctx.switchToHttp().getRequest().user = current;
    return true;
  },
};

describe('QA-V4-001 role escalation over HTTP', () => {
  let app: INestApplication;
  let s: ReturnType<typeof store>;
  const audit = { logAudit: jest.fn(async () => undefined) };

  beforeEach(async () => {
    s = store();
    audit.logAudit.mockClear();
    current = SUPER;
    const moduleRef = await Test.createTestingModule({
      controllers: [RolesController, UsersController],
      providers: [
        RolesService,
        UsersService,
        { provide: PrismaService, useValue: s.prisma },
        { provide: AuditLogsService, useValue: audit },
        { provide: CarePolicyService, useValue: { value: jest.fn(async () => 'WARN') } },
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
  afterEach(() => app.close());

  const http = () => request(app.getHttpServer() as App);
  const role = (id: string) => s.roles.find((r) => r.id === id)!;
  const refusalAudited = () =>
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: AuditAction.PRIVILEGE_ESCALATION_REFUSED, userId: current.id }));

  it('Branch Admin cannot rename its own role to "Admin" (403, unchanged, audited)', async () => {
    current = BRANCH;
    const res = await http().patch('/roles/r-branch').send({ name: 'Admin' }).expect(403);
    expect(JSON.stringify(res.body)).toMatch(/company-wide administrator/);
    expect(role('r-branch').name).toBe('Branch Admin');
    refusalAudited();
  });

  it('Branch Admin cannot rename or switch off Super Admin, nor any custom role', async () => {
    current = BRANCH;
    await http().patch('/roles/r-super').send({ name: 'Old super' }).expect(403);
    await http().patch('/roles/r-super').send({ isActive: false }).expect(403);
    await http().patch('/roles/r-viewer').send({ name: 'Renamed', isActive: false }).expect(403);
    expect(role('r-super')).toMatchObject({ name: 'Super Admin', isActive: true });
    expect(role('r-viewer')).toMatchObject({ name: 'Viewer', isActive: true });
  });

  it('Branch Admin cannot create a role (organisation-wide), let alone one called "Admin"', async () => {
    current = BRANCH;
    await http().post('/roles').send({ name: 'Admin' }).expect(403);
    await http().post('/roles').send({ name: 'Branch helpers' }).expect(403);
    expect(s.roles).toHaveLength(6);
  });

  it('PUT /roles/:id/permissions needs permissions.manage (403 from the guard) and, with it, company scope', async () => {
    current = BRANCH;
    await http().put('/roles/r-branch/permissions').send({ permissionKeys: ['permissions.manage', 'roles.manage'] }).expect(403);
    current = BRANCH_WITH_PERMS;
    await http().put('/roles/r-branch/permissions').send({ permissionKeys: ['roles.manage', 'permissions.manage', 'audit_logs.delete'] }).expect(403);
    expect(role('r-branch').perms).not.toContain('audit_logs.delete');
    refusalAudited();
  });

  it('Branch Admin cannot give Admin or Super Admin, nor a custom role above its permissions', async () => {
    current = BRANCH;
    const r1 = await http().put('/users/u-carer-g/roles').send({ roleNames: ['Admin'] }).expect(403);
    expect(JSON.stringify(r1.body)).toMatch(/Only a Super Admin can give the Admin role/);
    await http().put('/users/u-carer-g/roles').send({ roleNames: ['Super Admin'] }).expect(403);
    // "Ops Lead" ranks as a custom role but carries crm.manage, which the Branch Admin does not hold
    const r3 = await http().put('/users/u-carer-g/roles').send({ roleNames: ['Ops Lead'] }).expect(403);
    expect(JSON.stringify(r3.body)).toMatch(/crm\.manage/);
    expect(s.users.find((u) => u.id === 'u-carer-g')!.roleIds).toEqual(['r-carer']);
    refusalAudited();
  });

  it('Branch Admin manages only users inside its branches', async () => {
    current = BRANCH;
    await http().put('/users/u-carer-m/roles').send({ roleNames: ['Viewer'] }).expect(403);
    await http().put('/users/u-carer-g/locations').send({ locationIds: [MERTON] }).expect(403);
    // within scope and within its own permissions: allowed
    await http().put('/users/u-carer-g/roles').send({ roleNames: ['Viewer'] }).expect(200);
    expect(s.users.find((u) => u.id === 'u-carer-g')!.roleIds).toEqual(['r-viewer']);
  });

  it('a role merely NAMED "Admin" gives no Admin powers (privilege comes from the system key)', async () => {
    current = FAKE_ADMIN;
    await http().put('/users/u-carer-g/roles').send({ roleNames: ['Admin'] }).expect(403);
    await http().patch('/roles/r-viewer').send({ name: 'x' }).expect(403);
  });

  it('Admin (company-wide, not Super Admin) cannot change Admin/Super Admin roles, give what it lacks, or assign Admin', async () => {
    current = ADMIN;
    await http().put('/roles/r-admin/permissions').send({ permissionKeys: ['roles.manage'] }).expect(403);
    await http().put('/roles/r-super/permissions').send({ permissionKeys: [] }).expect(403);
    await http().put('/roles/r-viewer/permissions').send({ permissionKeys: ['service_users.read', 'employees.update'] }).expect(403);
    await http().put('/users/u-carer-g/roles').send({ roleNames: ['Admin'] }).expect(403);
    // a duplicate or built-in name is refused (409) even for an allowed actor
    await http().post('/roles').send({ name: ' admin ' }).expect(409);
    await http().post('/roles').send({ name: 'ops lead' }).expect(409);
    // within its own permissions it can still manage custom roles
    await http().put('/roles/r-viewer/permissions').send({ permissionKeys: ['service_users.read', 'crm.manage'] }).expect(200);
  });

  it('Super Admin can still manage roles, but built-in roles keep their name and stay on', async () => {
    current = SUPER;
    await http().post('/roles').send({ name: 'Quality Lead' }).expect(201);
    await http().patch('/roles/r-viewer').send({ name: 'Read-only office', isActive: false }).expect(200);
    expect(role('r-viewer')).toMatchObject({ name: 'Read-only office', isActive: false });
    await http().put('/roles/r-admin/permissions').send({ permissionKeys: ['roles.manage', 'users.read'] }).expect(200);
    expect(role('r-admin').perms).toEqual(['roles.manage', 'users.read']);
    await http().put('/users/u-carer-g/roles').send({ roleNames: ['Admin'] }).expect(200);
    await http().patch('/roles/r-super').send({ name: 'Owner' }).expect(403);
    await http().patch('/roles/r-admin').send({ isActive: false }).expect(403);
    await http().patch('/roles/r-admin').send({ description: 'Company administrators' }).expect(200);
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: AuditAction.ROLE_UPDATED, oldValues: expect.objectContaining({ name: 'Viewer' }) }));
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: AuditAction.PERMISSION_REMOVED, metadata: expect.objectContaining({ removed: expect.arrayContaining(['audit_logs.delete']) }) }));
  });

  it('the last active Super Admin cannot be taken away (lock-out)', async () => {
    current = SUPER;
    s.users.find((u) => u.id === 'u-sa2')!.isActive = false;
    await http().put('/users/u-sa/roles').send({ roleNames: ['Admin'] }).expect(400);
    expect(s.users.find((u) => u.id === 'u-sa')!.roleIds).toEqual(['r-super']);
  });

  it('GET /roles marks built-in roles as locked with a plain reason', async () => {
    current = SUPER;
    const res = await http().get('/roles').expect(200);
    const sa = res.body.data.find((r: { id: string }) => r.id === 'r-super');
    expect(sa).toMatchObject({ isSystem: true, systemKey: 'SUPER_ADMIN', lockedReason: expect.stringMatching(/cannot be renamed/) });
    expect(res.body.data.find((r: { id: string }) => r.id === 'r-viewer')).toMatchObject({ isSystem: false, lockedReason: null });
  });
});
