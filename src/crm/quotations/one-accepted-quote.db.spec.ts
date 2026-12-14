/**
 * RP-06 against a real Postgres (the partial unique index and the enquiry row lock cannot be faked):
 * one accepted quote per enquiry. Skipped unless CAREFLOW_DB_RACE=1 and DATABASE_URL point at a
 * migrated database. Creates its own enquiry and removes everything it made.
 *
 *   CAREFLOW_DB_RACE=1 npx jest src/crm/quotations/one-accepted-quote.db.spec.ts
 */
import { PrismaClient } from '@prisma/client';
import { CrmService } from '../crm.service';
import { OrgScopeService } from '../../common/org-scope/org-scope.service';
import { QuotationsService } from './quotations.service';

const RUN = process.env.CAREFLOW_DB_RACE === '1' && !!process.env.DATABASE_URL;
const d = RUN ? describe : describe.skip;

d('RP-06 one accepted quote per enquiry (real database)', () => {
  jest.setTimeout(60_000);
  const url = process.env.DATABASE_URL ?? '';
  const prisma = new PrismaClient({ datasources: { db: { url: `${url}${url.includes('?') ? '&' : '?'}connection_limit=8` } } });
  const audit = { logAudit: jest.fn(async () => undefined) };
  const orgScope = new OrgScopeService(prisma as never);
  const crm = new CrmService(prisma as never, audit as never, orgScope, {} as never, {} as never, {} as never);
  const config = { get: () => undefined };
  const quotations = new QuotationsService(prisma as never, audit as never, orgScope, crm, { isConfigured: () => false } as never, config as never, {} as never, {} as never, {} as never);
  let actor: any;
  let locationId: string;
  const enquiryIds: string[] = [];

  beforeAll(async () => {
    const user = await prisma.user.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } });
    actor = { id: user.id, roles: ['Super Admin'], roleKeys: ['SUPER_ADMIN'], permissions: [], assignedLocationIds: null };
    locationId = (await prisma.location.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } })).id;
  });

  afterAll(async () => {
    await prisma.enquiry.updateMany({ where: { id: { in: enquiryIds } }, data: { acceptedQuotationVersionId: null } });
    await prisma.enquiryEvent.deleteMany({ where: { enquiryId: { in: enquiryIds } } });
    await prisma.enquiryQuotationVersion.deleteMany({ where: { quotation: { enquiryId: { in: enquiryIds } } } });
    await prisma.enquiryQuotation.deleteMany({ where: { enquiryId: { in: enquiryIds } } });
    await prisma.enquiry.deleteMany({ where: { id: { in: enquiryIds } } });
    await prisma.$disconnect();
  });

  const tag = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  async function enquiryWithTwoSentQuotes(stage: 'OFFER' | 'LOST' = 'OFFER') {
    const e = await prisma.enquiry.create({
      data: { referenceNumber: `ENQ-RP06-${tag()}`, firstName: 'One', lastName: 'Accepted', locationId, recordedById: actor.id, stage },
    });
    enquiryIds.push(e.id);
    const q1 = await prisma.enquiryQuotation.create({ data: { enquiryId: e.id, quotationNumber: `EQ-RP06-${tag()}`, isCurrent: false } });
    const q2 = await prisma.enquiryQuotation.create({ data: { enquiryId: e.id, quotationNumber: `EQ-RP06-${tag()}`, isCurrent: true } });
    const v1 = await prisma.enquiryQuotationVersion.create({ data: { quotationId: q1.id, versionNumber: 1, status: 'SENT' } });
    const v2 = await prisma.enquiryQuotationVersion.create({ data: { quotationId: q2.id, versionNumber: 1, status: 'SENT' } });
    return { e, q1, q2, v1, v2 };
  }

  const accept = (enquiryId: string, quotationId: string, versionId: string) =>
    quotations.recordResponse(actor, enquiryId, quotationId, versionId, { responseType: 'ACCEPTED' } as never);

  it('the trigger fills each version\'s enquiry, and the database refuses a second ACCEPTED version', async () => {
    const { e, v1, v2 } = await enquiryWithTwoSentQuotes();
    const rows = await prisma.enquiryQuotationVersion.findMany({ where: { id: { in: [v1.id, v2.id] } }, select: { enquiryId: true } });
    expect(rows.every((r) => r.enquiryId === e.id)).toBe(true);
    await prisma.enquiryQuotationVersion.update({ where: { id: v1.id }, data: { status: 'ACCEPTED' } });
    await expect(prisma.enquiryQuotationVersion.update({ where: { id: v2.id }, data: { status: 'ACCEPTED' } })).rejects.toThrow();
  });

  it('accepting a later quote (an amendment) supersedes the agreement in force and moves the enquiry pointer', async () => {
    const { e, q1, q2, v1, v2: open } = await enquiryWithTwoSentQuotes();
    await accept(e.id, q1.id, v1.id);
    expect((await prisma.enquiry.findUniqueOrThrow({ where: { id: e.id } })).acceptedQuotationVersionId).toBe(v1.id);
    // Accepting replaced the other open quote too.
    expect((await prisma.enquiryQuotationVersion.findUniqueOrThrow({ where: { id: open.id } })).status).toBe('SUPERSEDED');
    // Later the client accepts an amended quote (a new version, sent after the first acceptance).
    const v2 = await prisma.enquiryQuotationVersion.create({ data: { quotationId: q2.id, versionNumber: 2, status: 'SENT' } });
    await accept(e.id, q2.id, v2.id);
    const [a, b] = await Promise.all([
      prisma.enquiryQuotationVersion.findUniqueOrThrow({ where: { id: v1.id } }),
      prisma.enquiryQuotationVersion.findUniqueOrThrow({ where: { id: v2.id } }),
    ]);
    expect([a.status, b.status]).toEqual(['SUPERSEDED', 'ACCEPTED']);
    expect((await prisma.enquiry.findUniqueOrThrow({ where: { id: e.id } })).acceptedQuotationVersionId).toBe(v2.id);
    const events = await prisma.enquiryEvent.findMany({ where: { enquiryId: e.id, action: 'Accepted quote superseded' } });
    expect(events).toHaveLength(1);
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ recordId: v1.id, newValues: expect.objectContaining({ status: 'SUPERSEDED', supersededBy: v2.id }) }));
  });

  it('two acceptances at the same time queue on the enquiry lock and leave exactly one accepted quote', async () => {
    const { e, q1, q2, v1, v2 } = await enquiryWithTwoSentQuotes();
    await Promise.allSettled([accept(e.id, q1.id, v1.id), accept(e.id, q2.id, v2.id)]);
    const accepted = await prisma.enquiryQuotationVersion.findMany({ where: { enquiryId: e.id, status: 'ACCEPTED' }, select: { id: true } });
    expect(accepted).toHaveLength(1);
    expect((await prisma.enquiry.findUniqueOrThrow({ where: { id: e.id } })).acceptedQuotationVersionId).toBe(accepted[0].id);
  });

  it('a lost enquiry cannot have a quote accepted', async () => {
    const { e, q1, v1 } = await enquiryWithTwoSentQuotes('LOST');
    await expect(accept(e.id, q1.id, v1.id)).rejects.toThrow(/lost/);
    expect((await prisma.enquiryQuotationVersion.findUniqueOrThrow({ where: { id: v1.id } })).status).toBe('SENT');
  });
});
