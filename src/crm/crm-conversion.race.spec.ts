/**
 * RP-11 race: N concurrent conversions of one enquiry make exactly one service user, and every call
 * returns its id. Runs against a real Postgres (row locks and unique indexes cannot be faked), so it
 * is skipped unless CAREFLOW_DB_RACE=1 and DATABASE_URL point at a migrated database. It creates its
 * own enquiry and removes everything it made.
 *
 *   CAREFLOW_DB_RACE=1 npx jest src/crm/crm-conversion.race.spec.ts
 */
import { PrismaClient } from '@prisma/client';
import { CrmService } from './crm.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { CareStartReadinessService } from '../care-start-readiness/care-start-readiness.service';

const RUN = process.env.CAREFLOW_DB_RACE === '1' && !!process.env.DATABASE_URL;
const d = RUN ? describe : describe.skip;
const N = 8;

d('RP-11 conversion under concurrency (real database)', () => {
  jest.setTimeout(60_000);
  const url = process.env.DATABASE_URL ?? '';
  const prisma = new PrismaClient({
    datasources: { db: { url: `${url}${url.includes('?') ? '&' : '?'}connection_limit=${N + 4}&pool_timeout=30` } },
  });
  const audit = { logAudit: jest.fn(async () => undefined) };
  const orgScope = new OrgScopeService(prisma as never);
  const careStart = new CareStartReadinessService(prisma as never, audit as never, orgScope);
  // The race is about the person, not readiness (which has its own specs): let activation through.
  jest.spyOn(careStart, 'assertCanStartCare').mockResolvedValue({ ready: true } as never);
  const crm = new CrmService(
    prisma as never,
    audit as never,
    orgScope,
    { createSubmission: jest.fn(async () => undefined) } as never,
    { applyInTx: jest.fn(async () => ({ status: 'NO_ACCEPTED_QUOTE' })) } as never,
    careStart,
  );
  let actor: any;
  let locationId: string;
  const enquiryIds: string[] = [];

  beforeAll(async () => {
    const user = await prisma.user.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } });
    actor = { id: user.id, roles: ['Super Admin'], roleKeys: ['SUPER_ADMIN'], permissions: [], assignedLocationIds: null };
    locationId = (await prisma.location.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } })).id;
  });

  async function newEnquiry(tag: string) {
    const e = await prisma.enquiry.create({
      data: {
        referenceNumber: `ENQ-RACE-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
        firstName: 'Race',
        lastName: `Test ${tag}`,
        locationId,
        recordedById: actor.id,
      },
    });
    enquiryIds.push(e.id);
    return e;
  }

  afterAll(async () => {
    const people = await prisma.serviceUser.findMany({ where: { sourceEnquiryId: { in: enquiryIds } }, select: { id: true } });
    const linked = await prisma.enquiry.findMany({ where: { id: { in: enquiryIds } }, select: { convertedServiceUserId: true } });
    const ids = [...new Set([...people.map((p) => p.id), ...linked.map((l) => l.convertedServiceUserId).filter((x): x is string => !!x)])];
    await prisma.enquiry.updateMany({ where: { id: { in: enquiryIds } }, data: { convertedServiceUserId: null } });
    await prisma.serviceUserAssignment.deleteMany({ where: { serviceUserId: { in: ids } } });
    await prisma.serviceUserAddress.deleteMany({ where: { serviceUserId: { in: ids } } });
    await prisma.serviceUserContact.deleteMany({ where: { serviceUserId: { in: ids } } });
    await prisma.careStartReadinessOverride.deleteMany({ where: { serviceUserId: { in: ids } } });
    await prisma.serviceUser.deleteMany({ where: { id: { in: ids } } });
    await prisma.enquiryEvent.deleteMany({ where: { enquiryId: { in: enquiryIds } } });
    await prisma.enquiry.deleteMany({ where: { id: { in: enquiryIds } } });
    await prisma.$disconnect();
  });

  it(`${N} concurrent "Start initial assessment" calls make one Pre-admission person`, async () => {
    const e = await newEnquiry('ia');
    const results = await Promise.allSettled(Array.from({ length: N }, () => crm.startInitialAssessment(actor, e.id)));
    const ok = results.filter((r): r is PromiseFulfilledResult<{ data: { serviceUserId: string } }> => r.status === 'fulfilled');
    expect(ok).toHaveLength(N);
    const ids = new Set(ok.map((r) => r.value.data.serviceUserId));
    expect(ids.size).toBe(1);
    expect(await prisma.serviceUser.count({ where: { sourceEnquiryId: e.id } })).toBe(1);
  });

  it(`${N} concurrent "Mark as won" activations make one Active person and all return its id`, async () => {
    const e = await newEnquiry('won');
    const results = await Promise.allSettled(
      Array.from({ length: N }, () => crm.activateServiceUser(actor, e.id, { serviceStartDate: null, commissioning: { reference: 'RACE-CP' } })),
    );
    const ok = results.filter((r): r is PromiseFulfilledResult<{ serviceUserId: string; created: boolean }> => r.status === 'fulfilled');
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(new Set(ok.map((r) => r.value.serviceUserId)).size).toBe(1);
    expect(ok.filter((r) => r.value.created)).toHaveLength(1);
    const people = await prisma.serviceUser.findMany({ where: { sourceEnquiryId: e.id }, include: { status: true } });
    expect(people).toHaveLength(1);
    expect(people[0].status?.code).toBe('ACTIVE');
  });

  it('mixed concurrent conversions (pre-admission, assessment, activation) of one enquiry still make one person', async () => {
    const e = await newEnquiry('mixed');
    const calls = Array.from({ length: N }, (_, i) =>
      i % 3 === 0
        ? crm.createPreAdmissionServiceUser(actor, e.id).then((r) => r.data.serviceUserId)
        : i % 3 === 1
          ? crm.startInitialAssessment(actor, e.id).then((r) => r.data.serviceUserId)
          : crm.activateServiceUser(actor, e.id, { serviceStartDate: null, commissioning: { reference: 'RACE-CP' } }).then((r) => r.serviceUserId),
    );
    const ids = await Promise.all(calls);
    expect(new Set(ids).size).toBe(1);
    expect(await prisma.serviceUser.count({ where: { sourceEnquiryId: e.id } })).toBe(1);
  });

  it('the same Idempotency-Key sent concurrently runs once and every caller gets the same response', async () => {
    const e = await newEnquiry('key');
    const key = `race-${e.id}`;
    const res = await Promise.all(
      Array.from({ length: N }, () => crm.activateServiceUser(actor, e.id, { serviceStartDate: null, idempotencyKey: key, commissioning: { reference: 'RACE-CP' } })),
    );
    expect(new Set(res.map((r) => r.serviceUserId)).size).toBe(1);
    expect(await prisma.enquiryConversionRequest.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it('the database itself refuses a second person for an enquiry and a second OPEN enquiry for a person', async () => {
    const e = await newEnquiry('db');
    const r = await crm.startInitialAssessment(actor, e.id);
    const personId = r.data.serviceUserId;
    await expect(
      prisma.serviceUser.create({ data: { firstName: 'Dup', lastName: 'Person', sourceEnquiryId: e.id } }),
    ).rejects.toMatchObject({ code: 'P2002' });
    const e2 = await newEnquiry('db2');
    await expect(prisma.enquiry.update({ where: { id: e2.id }, data: { convertedServiceUserId: personId } })).rejects.toMatchObject({
      code: 'P2002',
    });
    // A4 (option a): once the first enquiry is won, a new referral can be linked to the same person.
    await prisma.enquiry.update({ where: { id: e.id }, data: { stage: 'WON' } });
    await expect(prisma.enquiry.update({ where: { id: e2.id }, data: { convertedServiceUserId: personId } })).resolves.toMatchObject({
      convertedServiceUserId: personId,
    });
  });
});
