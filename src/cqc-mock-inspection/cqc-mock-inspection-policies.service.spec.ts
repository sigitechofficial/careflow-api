import { CqcMockInspectionPoliciesService } from './cqc-mock-inspection-policies.service';

const guidance = (policies?: string[]) => ({
  lookAt: ['x'],
  askPeople: [],
  askStaff: [],
  inCareFlow: [],
  ...(policies ? { policies } : {}),
});

const libraryPolicy = (
  reference: string,
  title: string,
  adoptedPolicyId: string | null = null,
) => ({
  id: `lib-${reference}`,
  reference,
  title,
  documentType: 'POLICY',
  category: { id: 'c', name: 'Medicines', code: 'MED', displayOrder: 1 },
  adoptedPolicyId,
});

describe('CqcMockInspectionPoliciesService', () => {
  it('lists the ready-made policies behind each statement, with whether they are adopted', async () => {
    const prisma = {
      cqcMockInspectionTemplate: {
        findMany: jest.fn().mockResolvedValue([
          {
            statements: [
              {
                code: 'SAFE_MEDICINES',
                focus: null,
                guidance: guidance([
                  'POL-MED-001',
                  'POL-MED-014',
                  'POL-GONE-001',
                ]),
              },
              {
                code: 'WELL_LED_GOVERNANCE',
                focus: null,
                guidance: guidance(['POL-GOV-002']),
              },
            ],
          },
          // A second template repeats a statement: the first one's links are used.
          {
            statements: [
              {
                code: 'SAFE_MEDICINES',
                focus: 'x',
                guidance: guidance(['POL-GOV-002']),
              },
            ],
          },
          // A template seeded before policies were added gives nothing for its statements.
          {
            statements: [
              { code: 'SAFE_IPC', focus: null, guidance: guidance() },
            ],
          },
        ]),
      },
      policyDocument: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'org-pol-1', status: 'DRAFT', versions: [{ status: 'DRAFT' }] },
          {
            id: 'org-pol-2',
            status: 'ARCHIVED',
            versions: [{ status: 'PUBLISHED' }],
          },
        ]),
      },
    };
    const library = {
      list: jest.fn().mockResolvedValue({
        data: [
          libraryPolicy(
            'POL-MED-001',
            'Medicines Management Policy',
            'org-pol-1',
          ),
          libraryPolicy('POL-MED-014', 'Medication Errors Procedure'),
          libraryPolicy(
            'POL-GOV-002',
            'Governance and Quality Assurance Policy',
            'org-pol-2',
          ),
        ],
      }),
    };
    const service = new CqcMockInspectionPoliciesService(
      prisma as any,
      library as any,
    );

    const { data } = await service.byStatement();

    expect(prisma.cqcMockInspectionTemplate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { retiredAt: null } }),
    );
    expect(data.SAFE_MEDICINES).toEqual([
      {
        id: 'lib-POL-MED-001',
        reference: 'POL-MED-001',
        title: 'Medicines Management Policy',
        documentType: 'POLICY',
        categoryName: 'Medicines',
        adoptedPolicyId: 'org-pol-1',
        adoptedStatus: 'DRAFT',
        canUndoAdopt: true,
      },
      expect.objectContaining({
        reference: 'POL-MED-014',
        adoptedPolicyId: null,
        adoptedStatus: null,
        canUndoAdopt: false,
      }),
    ]);
    expect(prisma.policyDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['org-pol-1', 'org-pol-2'] } },
      }),
    );
    // An archived (once published) copy is shown as archived and cannot be undone.
    expect(data.WELL_LED_GOVERNANCE).toEqual([
      expect.objectContaining({
        reference: 'POL-GOV-002',
        adoptedStatus: 'ARCHIVED',
        canUndoAdopt: false,
      }),
    ]);
    expect(data.SAFE_IPC).toBeUndefined();
  });

  it("uses only a ready-made inspection's own policies when its code is given", async () => {
    const prisma = {
      cqcMockInspectionTemplate: {
        findMany: jest.fn().mockResolvedValue([
          {
            statements: [
              {
                code: 'SAFE_STAFFING',
                focus: null,
                guidance: guidance(['POL-MED-014']),
              },
            ],
          },
        ]),
      },
      policyDocument: { findMany: jest.fn() },
    };
    const library = {
      list: jest.fn().mockResolvedValue({
        data: [libraryPolicy('POL-MED-014', 'Medication Errors Procedure')],
      }),
    };
    const service = new CqcMockInspectionPoliciesService(
      prisma as any,
      library as any,
    );

    const { data } = await service.byStatement('MI-006');

    expect(prisma.cqcMockInspectionTemplate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { code: 'MI-006', retiredAt: null },
      }),
    );
    expect(data.SAFE_STAFFING.map((p) => p.reference)).toEqual(['POL-MED-014']);
  });

  describe('adoption for an inspection topic', () => {
    const setup = () => {
      const prisma = {
        cqcMockInspectionTemplate: {
          findMany: jest.fn().mockResolvedValue([
            {
              statements: [
                {
                  code: 'SAFE_MEDICINES',
                  focus: null,
                  guidance: guidance(['POL-MED-001', 'POL-MED-014']),
                },
              ],
            },
          ]),
        },
        policyDocument: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              {
                id: 'org-pol-1',
                status: 'DRAFT',
                versions: [{ status: 'DRAFT' }],
              },
            ]),
        },
        cqcMockTopicAdoption: {
          findMany: jest.fn().mockResolvedValue([]),
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
          deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
          count: jest.fn().mockResolvedValue(0),
        },
      };
      const library = {
        list: jest.fn().mockResolvedValue({
          data: [
            libraryPolicy(
              'POL-MED-001',
              'Medicines Management Policy',
              'org-pol-1',
            ),
            libraryPolicy('POL-MED-014', 'Medication Errors Procedure'),
          ],
        }),
        adopt: jest.fn(),
      };
      const service = new CqcMockInspectionPoliciesService(
        prisma as any,
        library as any,
      );
      return { prisma, library, service };
    };

    it('shows a policy as adopted only when it was adopted for this topic', async () => {
      const { prisma, service } = setup();

      const before = await service.forTopic('MI-006');
      expect(before.data.SAFE_MEDICINES[0]).toEqual(
        expect.objectContaining({
          reference: 'POL-MED-001',
          adoptedPolicyId: null,
          adoptedStatus: null,
          canUndoAdopt: false,
        }),
      );
      expect(prisma.cqcMockTopicAdoption.findMany).toHaveBeenCalledWith({
        where: { topicCode: 'MI-006', kind: 'POLICY' },
        select: { libraryId: true },
      });

      prisma.cqcMockTopicAdoption.findMany.mockResolvedValue([
        { libraryId: 'lib-POL-MED-001' },
      ]);
      const after = await service.forTopic('MI-006');
      expect(after.data.SAFE_MEDICINES[0]).toEqual(
        expect.objectContaining({
          adoptedPolicyId: 'org-pol-1',
          adoptedStatus: 'DRAFT',
          canUndoAdopt: true,
        }),
      );
    });

    it('adopts for a topic, reusing a copy the organisation already has', async () => {
      const { prisma, library, service } = setup();
      library.adopt.mockResolvedValue({
        message: '1 draft policy created',
        data: {
          created: [
            {
              libraryId: 'lib-POL-MED-014',
              policyId: 'org-pol-9',
              reference: 'POL-MED-014',
              title: 'Medication Errors Procedure',
            },
          ],
          skipped: [
            {
              libraryId: 'lib-POL-MED-001',
              reference: 'POL-MED-001',
              title: 'Medicines Management Policy',
              reason: 'Already adopted',
            },
          ],
        },
      });
      const user = { id: 'user-1' } as any;

      const result = await service.adoptForTopic(user, 'MI-006', [
        'lib-POL-MED-001',
        'lib-POL-MED-014',
      ]);

      expect(prisma.cqcMockTopicAdoption.createMany).toHaveBeenCalledWith({
        data: [
          {
            topicCode: 'MI-006',
            kind: 'POLICY',
            libraryId: 'lib-POL-MED-014',
            createdById: 'user-1',
          },
          {
            topicCode: 'MI-006',
            kind: 'POLICY',
            libraryId: 'lib-POL-MED-001',
            createdById: 'user-1',
          },
        ],
        skipDuplicates: true,
      });
      expect(result.data.linked).toEqual([
        {
          libraryId: 'lib-POL-MED-001',
          reference: 'POL-MED-001',
          title: 'Medicines Management Policy',
        },
      ]);
      expect(result.data.skipped).toEqual([]);
    });

    it('refuses a policy the topic does not suggest', async () => {
      const { library, service } = setup();
      await expect(
        service.adoptForTopic({ id: 'u' } as any, 'MI-006', ['lib-OTHER']),
      ).rejects.toThrow('not suggested');
      expect(library.adopt).not.toHaveBeenCalled();
    });

    it('undoing for a topic says whether another topic still has it', async () => {
      const { prisma, service } = setup();
      expect(await service.undoForTopic(undefined, 'lib-POL-MED-001')).toEqual({
        usedByOtherTopics: false,
      });
      expect(prisma.cqcMockTopicAdoption.deleteMany).toHaveBeenCalledWith({
        where: { topicCode: '', kind: 'POLICY', libraryId: 'lib-POL-MED-001' },
      });
      prisma.cqcMockTopicAdoption.count.mockResolvedValue(1);
      expect(await service.undoForTopic('MI-006', 'lib-POL-MED-001')).toEqual({
        usedByOtherTopics: true,
      });
    });
  });
});
