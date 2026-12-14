import { PrismaClient } from '@prisma/client';
import {
  correctedInstant,
  describeBstFixItem,
  planBstFormTimeFix,
} from './a5-bst-form-times';

const LONDON = 'Europe/London';
const iso = (d: Date) => d.toISOString();

describe('A5 summer-time correction: correctedInstant', () => {
  it('moves a summer time typed in the old form back by the BST hour', () => {
    // "09:00" typed in July was stored as 09:00Z (10:00 in London).
    expect(
      iso(correctedInstant(new Date('2027-07-15T09:00:00.000Z'), LONDON)),
    ).toBe('2027-07-15T08:00:00.000Z');
  });

  it('leaves a winter time alone (London is UTC+0)', () => {
    expect(
      iso(correctedInstant(new Date('2027-01-20T09:00:00.000Z'), LONDON)),
    ).toBe('2027-01-20T09:00:00.000Z');
  });

  it('uses the offset at each end of a span across the clock change', () => {
    // BST starts 28 Mar 2027 01:00Z: Saturday evening is winter, Monday morning is summer.
    expect(
      iso(correctedInstant(new Date('2027-03-27T20:00:00.000Z'), LONDON)),
    ).toBe('2027-03-27T20:00:00.000Z');
    expect(
      iso(correctedInstant(new Date('2027-03-29T08:00:00.000Z'), LONDON)),
    ).toBe('2027-03-29T07:00:00.000Z');
    // BST ends 31 Oct 2027 01:00Z.
    expect(
      iso(correctedInstant(new Date('2027-10-30T18:00:00.000Z'), LONDON)),
    ).toBe('2027-10-30T17:00:00.000Z');
    expect(
      iso(correctedInstant(new Date('2027-11-01T08:00:00.000Z'), LONDON)),
    ).toBe('2027-11-01T08:00:00.000Z');
  });

  it('keeps the typed day for a late-evening time (stored on the next London day)', () => {
    // "23:30" typed on 15 Jul was stored as 23:30Z = 00:30 on 16 Jul in London.
    expect(
      iso(correctedInstant(new Date('2027-07-15T23:30:00.000Z'), LONDON)),
    ).toBe('2027-07-15T22:30:00.000Z');
  });

  it('keeps seconds', () => {
    expect(
      iso(correctedInstant(new Date('2027-07-15T09:00:30.000Z'), LONDON)),
    ).toBe('2027-07-15T08:00:30.000Z');
  });

  it('is a no-op again once corrected only through the audit marker (the conversion itself is not idempotent)', () => {
    const once = correctedInstant(new Date('2027-07-15T09:00:00.000Z'), LONDON);
    expect(iso(correctedInstant(once, LONDON))).toBe(
      '2027-07-15T07:00:00.000Z',
    );
  });
});

describe('A5 summer-time correction: plan', () => {
  it('refuses a cut-off in the future (run it after the fixed admin is live)', async () => {
    await expect(
      planBstFormTimeFix({} as PrismaClient, {
        writtenBefore: new Date('2026-12-20T00:00:00Z'),
        now: new Date('2026-12-14T00:00:00Z'),
      }),
    ).rejects.toThrow(/future/);
  });

  it('lists future summer records from before the cut-off, already-corrected ones as left', async () => {
    const now = new Date('2026-12-14T12:00:00Z');
    const writtenBefore = new Date('2026-12-14T11:00:00Z');
    const absences = [
      {
        id: 'a-july',
        recordNo: 1,
        absenceType: 'Other',
        fromDateTime: new Date('2027-07-15T09:00:00Z'),
        toDateTime: new Date('2027-07-15T17:00:00Z'),
        employee: {
          id: 'e1',
          employment: { locationId: null },
          personalDetail: { firstName: 'Abeeha', lastName: 'Test' },
        },
      },
      {
        id: 'a-jan',
        recordNo: 2,
        absenceType: 'Other',
        fromDateTime: new Date('2027-01-20T09:00:00Z'),
        toDateTime: new Date('2027-01-20T17:00:00Z'),
        employee: {
          id: 'e1',
          employment: { locationId: null },
          personalDetail: { firstName: 'Abeeha', lastName: 'Test' },
        },
      },
      {
        id: 'a-done',
        recordNo: 3,
        absenceType: 'Other',
        fromDateTime: new Date('2027-07-20T08:00:00Z'),
        toDateTime: new Date('2027-07-20T16:00:00Z'),
        employee: {
          id: 'e1',
          employment: { locationId: null },
          personalDetail: { firstName: 'Abeeha', lastName: 'Test' },
        },
      },
    ];
    const findAbsences = jest.fn().mockResolvedValue(absences);
    const db = {
      organisationGeneralSettings: {
        findFirst: jest.fn().mockResolvedValue({ timezone: LONDON }),
      },
      employeeAbsenceRecord: { findMany: findAbsences },
      auditLog: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: { where: { recordType: string } }) =>
            Promise.resolve(
              where.recordType === 'EmployeeAbsenceRecord'
                ? [{ recordId: 'a-done' }]
                : [],
            ),
          ),
      },
      scheduleArea: { findMany: jest.fn().mockResolvedValue([]) },
      jobAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      scheduledJob: { findMany: jest.fn().mockResolvedValue([]) },
      employeeHoursApproval: { findMany: jest.fn().mockResolvedValue([]) },
      serviceUser: { findMany: jest.fn().mockResolvedValue([]) },
    } as unknown as PrismaClient;

    const items = await planBstFormTimeFix(db, { writtenBefore, now });

    const where = (
      findAbsences.mock.calls[0] as [{ where: Record<string, unknown> }]
    )[0].where;
    expect(where).toMatchObject({
      holidayId: null,
      deletedAt: null,
      updatedAt: { lt: writtenBefore },
    });
    expect(items.map((i) => [i.id, i.skip ?? 'change'])).toEqual([
      ['a-july', 'change'],
      ['a-done', 'Already corrected.'],
    ]);
    expect(iso(items[0].newStart)).toBe('2027-07-15T08:00:00.000Z');
    expect(describeBstFixItem(items[0])).toContain(
      'CHANGE employee_absence a-july',
    );
    expect(describeBstFixItem(items[1])).toContain(
      'already corrected by an earlier run',
    );
  });
});
