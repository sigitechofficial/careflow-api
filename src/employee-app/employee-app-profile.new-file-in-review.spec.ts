import { EmployeeAppProfileService } from './employee-app-profile.service';
import { newFileInReview } from '../employee-compliance/staff-document-review.util';

/** DU5: the carer sees that a file she sent is waiting, while the status stays as it is. */
const approved = new Date('2026-12-01T10:00:00Z');
const carerFile = (at: string) => ({
  uploadedById: null,
  uploadedAt: new Date(at),
});
const officeFile = (at: string) => ({
  uploadedById: 'office-user',
  uploadedAt: new Date(at),
});

function record(over: Record<string, unknown> = {}) {
  return {
    id: 'rtw',
    complianceTypeId: 'type-rtw',
    status: 'VALID',
    isNoLongerRequired: false,
    verifiedAt: approved,
    rejectedAt: null,
    issueDate: null,
    expiryDate: null,
    rejectionReason: null,
    complianceType: { name: 'Right to Work', requiresVerification: true },
    documents: [carerFile('2026-11-30T10:00:00Z')],
    ...over,
  };
}

describe('newFileInReview', () => {
  it('true while a file the carer sent after the decision waits', () => {
    expect(
      newFileInReview(
        record({ documents: [carerFile('2026-12-21T08:00:00Z')] }) as never,
      ),
    ).toBe(true);
    expect(
      newFileInReview(
        record({ verifiedAt: null, status: 'PENDING_REVIEW' }) as never,
      ),
    ).toBe(true);
  });

  it('false once decided, for office files, and when nothing needs deciding', () => {
    expect(newFileInReview(record() as never)).toBe(false);
    expect(
      newFileInReview(
        record({
          rejectedAt: new Date('2026-12-22T00:00:00Z'),
          documents: [carerFile('2026-12-21T08:00:00Z')],
        }) as never,
      ),
    ).toBe(false);
    expect(
      newFileInReview(
        record({ documents: [officeFile('2026-12-21T08:00:00Z')] }) as never,
      ),
    ).toBe(false);
    expect(
      newFileInReview(
        record({
          documents: [carerFile('2026-12-21T08:00:00Z')],
          complianceType: { requiresVerification: false },
        }) as never,
      ),
    ).toBe(false);
    expect(
      newFileInReview(
        record({
          documents: [carerFile('2026-12-21T08:00:00Z')],
          isNoLongerRequired: true,
        }) as never,
      ),
    ).toBe(false);
    expect(newFileInReview(record({ documents: [] }) as never)).toBe(false);
  });
});

describe('carer app compliance rows', () => {
  it('send newFileInReview and keep the status', async () => {
    const renewed = record({ documents: [carerFile('2026-12-21T08:00:00Z')] });
    const flu = record({
      id: 'flu',
      complianceTypeId: 'type-flu',
      status: 'REQUIRED',
      verifiedAt: null,
      documents: [],
      complianceType: { name: 'FLU JOB', requiresVerification: false },
    });
    const compliance = {
      getChecklist: jest.fn().mockResolvedValue({
        data: {
          items: [
            {
              complianceTypeId: 'type-rtw',
              name: 'Right to Work',
              isMandatory: true,
              record: renewed,
            },
            {
              complianceTypeId: 'type-dbs',
              name: 'DBS',
              isMandatory: true,
              record: null,
            },
          ],
        },
      }),
      list: jest.fn().mockResolvedValue({ data: [renewed, flu] }),
    };
    const svc = new EmployeeAppProfileService(
      {} as never,
      {} as never,
      compliance as never,
      {} as never,
    );
    const { items } = await (
      svc as unknown as {
        complianceSection(
          id: string,
        ): Promise<{ items: Array<Record<string, unknown>> }>;
      }
    ).complianceSection('sophie');
    expect(items.map((i) => [i.name, i.status, i.newFileInReview])).toEqual([
      ['Right to Work', 'VALID', true],
      ['DBS', 'MISSING', false],
      ['FLU JOB', 'REQUIRED', false],
    ]);
  });
});
