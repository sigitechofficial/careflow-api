/**
 * RP-38: initial assessments are branch-scoped in the services too (defence in depth behind the
 * route's RecordScopeGuard). A branch-limited user gets 404 for a person outside their branches on
 * every path: reads, writes, exports, attachments, reveal-secure, AI fill, review queue and the
 * legacy service-user IA record. Company-wide users are unaffected.
 */
import { NotFoundException } from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { InitialAssessmentsService } from './initial-assessments.service';
import { InitialAssessmentConversationFilesService } from './initial-assessment-conversation-files.service';
import { InitialAssessmentAiFillService } from './initial-assessment-ai-fill.service';
import { ServiceUserInitialAssessmentService } from '../service-user-initial-assessment/service-user-initial-assessment.service';

const branchA: any = { id: 'u-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };
const noBranches: any = { id: 'u-0', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: [] };
const admin: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };

/** su-a lives in branch A, su-b in branch B. */
function prismaMock() {
  return {
    serviceUser: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(
          where.id === 'su-a'
            ? { id: 'su-a', locationId: 'loc-a', assignments: [] }
            : where.id === 'su-b'
              ? { id: 'su-b', locationId: 'loc-b', assignments: [] }
              : null,
        ),
      ),
    },
    initialAssessmentSubmission: {
      findFirst: jest.fn(() => Promise.resolve(null)),
      findMany: jest.fn(() => Promise.resolve([])),
      count: jest.fn(() => Promise.resolve(0)),
    },
    initialAssessmentAttachment: { findFirst: jest.fn(() => Promise.resolve(null)) },
  } as any;
}

function iaService(prisma: any) {
  const audit = { logAudit: jest.fn(), logDataAccess: jest.fn() };
  return new InitialAssessmentsService(
    prisma,
    audit as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    new OrgScopeService(prisma),
  );
}

describe('Initial assessments branch scope (RP-38)', () => {
  let prisma: ReturnType<typeof prismaMock>;
  let service: InitialAssessmentsService;

  beforeEach(() => {
    prisma = prismaMock();
    service = iaService(prisma);
  });

  const outOfScopeCalls: Array<[string, (s: InitialAssessmentsService) => Promise<unknown>]> = [
    ['list', (s) => s.getSubmissions(branchA, 'su-b', {} as never)],
    ['latest', (s) => s.getLatestSubmission(branchA, 'su-b')],
    ['detail', (s) => s.getSubmissionById(branchA, 'su-b', 'sub-1')],
    ['answers', (s) => s.getAnswers(branchA, 'su-b', 'sub-1')],
    ['reveal-secure', (s) => s.revealSecureFieldAnswer(branchA, 'su-b', 'sub-1', 'q-1')],
    ['save answers', (s) => s.saveAnswers(branchA, 'su-b', 'sub-1', { answers: [] } as never)],
    ['create', (s) => s.createSubmission(branchA, 'su-b', {} as never)],
    ['delete', (s) => s.softDeleteSubmission(branchA, 'su-b', 'sub-1')],
    ['pdf export', (s) => s.exportSubmissionPdf(branchA, 'su-b', 'sub-1', true)],
    ['html export', (s) => s.exportSubmissionHtml(branchA, 'su-b', 'sub-1', true)],
    ['cqc evidence', (s) => s.exportCqcEvidence(branchA, 'su-b', 'sub-1')],
    ['clinical', (s) => s.getClinicalSnapshot(branchA, 'su-b', 'sub-1')],
    ['attachments', (s) => s.listAttachments(branchA, 'su-b', 'sub-1')],
    ['delete attachment', (s) => s.deleteAttachment(branchA, 'su-b', 'sub-1', 'att-1')],
    ['lone worker facts', (s) => s.getLoneWorkerSystemFacts(branchA, 'su-b')],
    ['transcription check', (s) => s.assertSubmissionExists(branchA, 'su-b', 'sub-1')],
  ];

  it.each(outOfScopeCalls)('%s: 404 for another branch’s person, before the assessment is read', async (_n, call) => {
    await expect(call(service)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.initialAssessmentSubmission.findFirst).not.toHaveBeenCalled();
    expect(prisma.initialAssessmentSubmission.findMany).not.toHaveBeenCalled();
  });

  it('a branch role with no branches is refused even its "own" branch person', async () => {
    await expect(service.getLatestSubmission(noBranches, 'su-a')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('allows a branch user for their own branch’s person', async () => {
    // Passes scope and reaches the assessment lookup (none exists in this fixture).
    await expect(service.getLatestSubmission(branchA, 'su-a')).rejects.toThrow('No initial assessment submission found');
    expect(prisma.initialAssessmentSubmission.findFirst).toHaveBeenCalled();
  });

  it('company-wide users are unaffected (no scope lookup)', async () => {
    await expect(service.getLatestSubmission(admin, 'su-b')).rejects.toThrow('No initial assessment submission found');
    // Only the existence check reads the service user; the scope check does not run for them.
    expect(prisma.serviceUser.findFirst).toHaveBeenCalledTimes(1);
  });

  describe('review queue', () => {
    const queueWhere = () => prisma.initialAssessmentSubmission.findMany.mock.calls[0][0].where.serviceUser;

    it('holds only people in the branch user’s branches (home or assignment)', async () => {
      await service.reviewQueue(branchA, {} as never);
      expect(queueWhere()).toEqual({
        deletedAt: null,
        OR: [
          { locationId: { in: ['loc-a'] } },
          { assignments: { some: { deletedAt: null, locationId: { in: ['loc-a'] } } } },
        ],
      });
    });

    it('ignores a requested branch the user does not hold', async () => {
      await service.reviewQueue(branchA, { locationId: 'loc-b' } as never);
      expect(queueWhere().OR).toEqual([{ id: { in: [] } }]);
    });

    it('is empty for a branch role with no branches', async () => {
      await service.reviewQueue(noBranches, {} as never);
      expect(queueWhere().OR).toEqual([{ id: { in: [] } }]);
    });

    it('is unfiltered for company-wide users', async () => {
      await service.reviewQueue(admin, {} as never);
      expect(queueWhere()).toEqual({ deletedAt: null });
    });
  });

  it('attachment download (recordings, transcripts): 404 for another branch’s person', async () => {
    const files = new InitialAssessmentConversationFilesService(prisma, {} as never, new OrgScopeService(prisma));
    await expect(files.fileFor(branchA, 'su-b', 'sub-1', 'att-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.initialAssessmentAttachment.findFirst).not.toHaveBeenCalled();
  });

  it('AI fill: 404 for another branch’s person, before anything is sent to the AI', async () => {
    const ai = new InitialAssessmentAiFillService(prisma, new OrgScopeService(prisma));
    await expect(ai.suggest(branchA, 'su-b', 'sub-1', { transcript: 'x', questionIds: ['q'] } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.initialAssessmentSubmission.findFirst).not.toHaveBeenCalled();
  });

  it('legacy service-user IA record (door code, picture): 404 for another branch’s person', async () => {
    const legacy = new ServiceUserInitialAssessmentService(prisma, {} as never, new OrgScopeService(prisma));
    await expect(legacy.get(branchA, 'su-b')).rejects.toBeInstanceOf(NotFoundException);
    await expect(legacy.patch(branchA, 'su-b', {} as never)).rejects.toBeInstanceOf(NotFoundException);
  });
});
