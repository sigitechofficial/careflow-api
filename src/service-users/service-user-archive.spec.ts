import { ServiceUserArchiveService } from './service-user-archive.service';
import { countLeftCareFrom, dueForArchive, dueForReview, monthsBefore, namesInShort } from './service-user-archive.util';

const NOW = new Date('2026-12-16T01:15:00Z');
const d = (s: string) => new Date(`${s}T09:00:00Z`);
const person = (id: string, p: Record<string, unknown> = {}) => ({
  id,
  firstName: 'Abeeha',
  lastName: id,
  preferredName: null,
  locationId: 'loc1',
  serviceEndDate: null,
  dateOfDeath: null,
  leftCareAt: d('2026-08-01'),
  recordKeptAt: null,
  recordReviewDueAt: null,
  ...p,
});
const record = (p: Record<string, unknown>) => person('x', { leftCareAt: null, ...p });

describe('when a record of someone who left care is due', () => {
  it('counts from the later of the end of care and the day it was recorded', () => {
    expect(countLeftCareFrom(record({ serviceEndDate: d('2025-01-01'), leftCareAt: d('2026-12-01') }))).toEqual(d('2026-12-01'));
    expect(countLeftCareFrom(record({ serviceEndDate: d('2026-12-20'), leftCareAt: d('2026-12-01') }))).toEqual(d('2026-12-20'));
  });

  it('counts again from the day someone kept the record', () => {
    const kept = record({ serviceEndDate: d('2025-01-01'), recordKeptAt: d('2026-11-01') });
    expect(dueForArchive(kept, 3, NOW)).toBe(false);
    expect(dueForReview(kept, 60, NOW)).toBe(false);
    expect(dueForReview(kept, 30, NOW)).toBe(true);
  });

  it('never archives without a date, but asks for a review', () => {
    expect(dueForArchive(record({}), 1, NOW)).toBe(false);
    expect(dueForReview(record({}), 60, NOW)).toBe(true);
    expect(dueForReview(record({ recordKeptAt: d('2026-12-10') }), 60, NOW)).toBe(false);
  });

  it('uses calendar months, also at the end of a month', () => {
    expect(monthsBefore(new Date('2026-05-31T00:00:00Z'), 3).toISOString().slice(0, 10)).toBe('2026-02-28');
    expect(monthsBefore(new Date('2026-01-15T00:00:00Z'), 3).toISOString().slice(0, 10)).toBe('2025-10-15');
  });

  it('shortens a long list of names', () => {
    expect(namesInShort(['A', 'B'])).toBe('A and B');
    expect(namesInShort(['A', 'B', 'C', 'D', 'E', 'F', 'G'])).toBe('A, B, C, D, E and 2 more');
  });
});

function setup(opts: {
  settings?: Record<string, unknown>;
  people?: ReturnType<typeof person>[];
  booked?: string[];
  planRunning?: string[];
  statusChanges?: Array<{ recordId: string; at: Date }>;
  officers?: string[];
}) {
  const people = opts.people ?? [];
  const tx = {
    serviceUser: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const role = (key: string) => ({ id: key, systemKey: key });
  const officers = opts.officers ?? ['officer'];
  const prisma = {
    organisationGeneralSettings: {
      findFirst: jest.fn().mockResolvedValue({
        archiveServiceUsersEnabled: false,
        archiveServiceUserAfterMonths: 3,
        privacyNonActiveReviewEnabled: false,
        privacyNonActiveServiceUserDays: 60,
        privacyNotifyInternalMessage: true,
        privacyNotifyEmail: false,
        ...opts.settings,
      }),
    },
    serviceUser: { findMany: jest.fn().mockResolvedValue(people), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    auditLog: {
      groupBy: jest.fn().mockResolvedValue((opts.statusChanges ?? []).map((c) => ({ recordId: c.recordId, _max: { createdAt: c.at } }))),
    },
    scheduledJob: { findMany: jest.fn().mockResolvedValue((opts.booked ?? []).map((serviceUserId) => ({ serviceUserId }))) },
    serviceUserVisitPlan: { findMany: jest.fn().mockResolvedValue((opts.planRunning ?? []).map((serviceUserId) => ({ serviceUserId }))) },
    role: { findMany: jest.fn(async ({ where }: any) => where.systemKey.in.map(role)) },
    userRole: {
      findMany: jest.fn(async ({ where }: any) =>
        where.roleId.in.includes('PRIVACY_OFFICER')
          ? officers.map((userId) => ({ userId, roleId: 'PRIVACY_OFFICER' }))
          : [{ userId: 'manager', roleId: where.roleId.in[0] }],
      ),
    },
    userLocation: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn(async ({ where }: any) => where.id.in.map((id: string) => ({ id, email: `${id}@example.test` }))) },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const audit = { logAudit: jest.fn().mockResolvedValue(null) };
  const notifications = { isKindEnabled: jest.fn().mockResolvedValue(true), notifyUsers: jest.fn().mockResolvedValue({ id: 'n1' }) };
  const mail = { send: jest.fn().mockResolvedValue(undefined) };
  const service = new ServiceUserArchiveService(prisma as any, audit as any, notifications as any, mail as any);
  return { service, prisma, tx, audit, notifications, mail };
}

describe('ServiceUserArchiveService', () => {
  it('does nothing until it is switched on', async () => {
    const t = setup({ people: [person('a')] });
    await expect(t.service.run(NOW)).resolves.toEqual({ archived: 0, heldBack: 0, reviewDue: 0 });
    expect(t.prisma.serviceUser.findMany).not.toHaveBeenCalled();
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
    expect(t.mail.send).not.toHaveBeenCalled();
  });

  it('archives those past the months, only marking the record, and says so in the audit trail', async () => {
    const t = setup({ settings: { archiveServiceUsersEnabled: true }, people: [person('old'), person('recent', { leftCareAt: d('2026-11-01') })] });
    await expect(t.service.run(NOW)).resolves.toMatchObject({ archived: 1, heldBack: 0 });
    expect(t.tx.serviceUser.updateMany).toHaveBeenCalledTimes(1);
    expect(t.tx.serviceUser.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'old', archivedAt: null, deletedAt: null },
      data: { archivedAt: NOW, recordReviewDueAt: null },
    });
    expect(t.audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'service_user_archived', recordId: 'old', userId: null }));
    expect(t.notifications.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserIds: ['officer'], title: '1 service user record archived', kind: 'service_user.archived' }),
    );
  });

  it('leaves someone with visits to come or a running visit plan', async () => {
    const t = setup({ settings: { archiveServiceUsersEnabled: true }, people: [person('a'), person('b')], booked: ['a'], planRunning: ['b'] });
    await expect(t.service.run(NOW)).resolves.toMatchObject({ archived: 0, heldBack: 2 });
    expect(t.tx.serviceUser.updateMany).not.toHaveBeenCalled();
  });

  it('does not archive or report someone who came back into care meanwhile', async () => {
    const t = setup({ settings: { archiveServiceUsersEnabled: true }, people: [person('a')] });
    t.tx.serviceUser.updateMany.mockResolvedValue({ count: 0 });
    await expect(t.service.run(NOW)).resolves.toMatchObject({ archived: 0 });
    expect(t.audit.logAudit).not.toHaveBeenCalled();
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('takes the date from the audit trail for people who left before it was kept', async () => {
    const t = setup({
      settings: { archiveServiceUsersEnabled: true },
      people: [person('a', { leftCareAt: null }), person('b', { leftCareAt: null })],
      statusChanges: [{ recordId: 'a', at: d('2026-07-01') }],
    });
    await expect(t.service.run(NOW)).resolves.toMatchObject({ archived: 1 });
  });

  it('reminds once about each record, not again the next night', async () => {
    const t = setup({
      settings: { privacyNonActiveReviewEnabled: true },
      people: [person('a'), person('told', { recordReviewDueAt: d('2026-12-01') }), person('recent', { leftCareAt: d('2026-12-01') })],
    });
    await expect(t.service.run(NOW)).resolves.toEqual({ archived: 0, heldBack: 0, reviewDue: 1 });
    expect(t.prisma.serviceUser.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ['a'] } }), data: { recordReviewDueAt: NOW } }),
    );
    expect(t.notifications.notifyUsers).toHaveBeenCalledTimes(1);
  });

  it('emails without names, and tells managers when there is no Privacy Officer', async () => {
    const t = setup({
      settings: { archiveServiceUsersEnabled: true, privacyNotifyInternalMessage: false, privacyNotifyEmail: true },
      people: [person('Surname')],
      officers: [],
    });
    await t.service.run(NOW);
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
    const sent = t.mail.send.mock.calls[0][0];
    expect(sent).toMatchObject({ kind: 'privacy-records', to: 'manager@example.test' });
    expect(`${sent.subject} ${sent.text}`).not.toMatch(/Surname|Abeeha/);
  });

  it('a message that fails does not undo the archiving', async () => {
    const t = setup({ settings: { archiveServiceUsersEnabled: true }, people: [person('a')] });
    t.notifications.notifyUsers.mockRejectedValue(new Error('down'));
    await expect(t.service.run(NOW)).resolves.toMatchObject({ archived: 1 });
  });

  it('restores an archived record and counts again from today', async () => {
    const t = setup({});
    t.tx.serviceUser.findFirst.mockResolvedValue({ archivedAt: NOW, recordReviewDueAt: null, recordKeptAt: null });
    await expect(t.service.keepRecord({ id: 'u1' } as any, 'a')).resolves.toMatchObject({ message: 'Record restored' });
    expect(t.tx.serviceUser.update).toHaveBeenCalledWith({
      where: { id: 'a' },
      data: { archivedAt: null, recordReviewDueAt: null, recordKeptAt: expect.any(Date), updatedById: 'u1' },
    });
    expect(t.audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'service_user_archive_restored' }));
  });

  it('refuses to keep a record that is neither archived nor due a review', async () => {
    const t = setup({});
    t.tx.serviceUser.findFirst.mockResolvedValue({ archivedAt: null, recordReviewDueAt: null, recordKeptAt: null });
    await expect(t.service.keepRecord({ id: 'u1' } as any, 'a')).rejects.toThrow('not archived or waiting');
  });
});
