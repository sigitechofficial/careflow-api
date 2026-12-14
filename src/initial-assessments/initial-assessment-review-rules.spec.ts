import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { InitialAssessmentStatus } from '@prisma/client';
import {
  partitionSubmitValidationBlocks,
  type ValidationIssue,
} from './initial-assessment-validation.util';
import { evaluateCareActivation } from './initial-assessment-care-activation.util';
import { InitialAssessmentsService } from './initial-assessments.service';

const block = (
  message: string,
  kind?: ValidationIssue['kind'],
): ValidationIssue => ({
  message,
  sectionNumber: 2,
  blocking: true,
  ...(kind ? { kind } : {}),
});

describe('A3 consent and sign-off on an incomplete submit', () => {
  const blocks = [
    block(
      'Required: Does the service user consent to this Initial Assessment being carried out?',
      'consent',
    ),
    block('Assessor sign-off required: Assessor name', 'sign_off'),
    block('Required: Preferred name'),
  ];

  it('are hard blocks by default (setting off)', () => {
    const { hardBlocks, skippableBlocks } =
      partitionSubmitValidationBlocks(blocks);
    expect(hardBlocks.map((b) => b.kind)).toEqual(['consent', 'sign_off']);
    expect(skippableBlocks.map((b) => b.message)).toEqual([
      'Required: Preferred name',
    ]);
  });

  it('may be skipped when "Allow submitting an assessment without consent and assessor sign-off" is on', () => {
    const { hardBlocks } = partitionSubmitValidationBlocks(blocks, {
      allowWithoutConsentAndSignOff: true,
    });
    expect(hardBlocks).toEqual([]);
  });
});

describe('A3 care activation names the rule that failed', () => {
  it('lists the stored rule', () => {
    const ev = evaluateCareActivation({
      status: InitialAssessmentStatus.REVIEWED,
      metadata: {
        approvedForCareStart: true,
        careActivationBlocked: true,
        careActivationBlockedReasons: [
          'No response procedure not agreed — cannot activate care (section 13.5)',
        ],
      },
    });
    expect(ev.blockers).toEqual([
      'Care activation blocked: No response procedure not agreed — cannot activate care (section 13.5)',
    ]);
  });

  it('older assessments without the stored rule still say which rule it is', () => {
    const ev = evaluateCareActivation({
      status: InitialAssessmentStatus.REVIEWED,
      metadata: { approvedForCareStart: true, careActivationBlocked: true },
    });
    expect(ev.blockers[0]).toMatch(
      /no response procedure is not agreed \(section 13\.5\)/,
    );
    expect(ev.blockers[0]).not.toMatch(/other blocking rule/);
  });
});

describe('A3 review rules', () => {
  function setup(opts: {
    reviewerMustDiffer: boolean;
    submittedById: string;
    blocked?: boolean;
  }) {
    const service = Object.create(
      InitialAssessmentsService.prototype,
    ) as InitialAssessmentsService;
    const submission = {
      id: 's1',
      templateId: 't1',
      status: InitialAssessmentStatus.SUBMITTED,
      submittedById: opts.submittedById,
      metadata: opts.blocked
        ? {
            careActivationBlocked: true,
            careActivationBlockedReasons: [
              'No response procedure not agreed — cannot activate care (section 13.5)',
            ],
          }
        : {},
    };
    const prisma = {
      organisationGeneralSettings: {
        findFirst: jest.fn().mockResolvedValue({
          preAssessmentReviewerMustDiffer: opts.reviewerMustDiffer,
          preAssessmentAllowNoConsentSignOff: false,
        }),
      },
      initialAssessmentQuestion: { findMany: jest.fn().mockResolvedValue([]) },
      initialAssessmentAnswer: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          firstName: 'Abeeha',
          lastName: 'Assessor',
          email: 'a@x',
        }),
      },
      $transaction: jest.fn().mockRejectedValue(new Error('should not write')),
    };
    Object.assign(service, { prisma });
    jest
      .spyOn(service as any, 'assertActorInScope')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'getSubmissionOrThrow')
      .mockResolvedValue(submission);
    return service;
  }

  it('the person who submitted it cannot mark it reviewed when the setting is on', async () => {
    const service = setup({ reviewerMustDiffer: true, submittedById: 'u1' });
    await expect(
      service.reviewAssessment({ id: 'u1' } as any, 'su1', 's1', {
        status: InitialAssessmentStatus.REVIEWED,
      } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const check = (await service.reviewCheck({ id: 'u1' } as any, 'su1', 's1'))
      .data;
    expect(check.youSubmittedIt).toBe(true);
    expect(check.canMarkReviewed).toBe(false);
    expect(check.markReviewedRefusal).toMatch(
      /Assessment reviewer must be a different person from the assessor/,
    );
  });

  it('another person can; the submitter can too when the setting is off', async () => {
    expect(
      (
        await setup({
          reviewerMustDiffer: true,
          submittedById: 'u1',
        }).reviewCheck({ id: 'u2' } as any, 'su1', 's1')
      ).data.canMarkReviewed,
    ).toBe(true);
    expect(
      (
        await setup({
          reviewerMustDiffer: false,
          submittedById: 'u1',
        }).reviewCheck({ id: 'u1' } as any, 'su1', 's1')
      ).data.canMarkReviewed,
    ).toBe(true);
  });

  it('care start cannot be approved while a rule blocks care', async () => {
    const service = setup({
      reviewerMustDiffer: true,
      submittedById: 'u1',
      blocked: true,
    });
    const check = (await service.reviewCheck({ id: 'u2' } as any, 'su1', 's1'))
      .data;
    expect(check.canApproveCareStart).toBe(false);
    expect(check.careActivationBlockers[0]).toMatch(
      /No response procedure not agreed/,
    );
    await expect(
      service.reviewAssessment({ id: 'u2' } as any, 'su1', 's1', {
        status: InitialAssessmentStatus.REVIEWED,
        approvedForCareStart: true,
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
