import { aboutMeHasText, assessmentFormAvailable, loadRecordGates } from './care-start-record-checks';

const ID = 'p1';
function db(settings: Record<string, unknown>, rows: Record<string, unknown[]> = {}) {
  const list = (name: string) => ({ findMany: jest.fn().mockResolvedValue(rows[name] ?? []) });
  return {
    organisationGeneralSettings: { findFirst: async () => settings },
    ...Object.fromEntries(
      [
        'serviceUser', 'serviceUserMedication', 'serviceUserCareStartAnswer', 'initialAssessmentSubmission',
        'initialAssessmentRiskRecord', 'serviceUserContact', 'serviceUserReference', 'serviceUserAssessmentCompletion',
        'serviceUserLegalDocument', 'serviceUserLegalAuthority', 'serviceUserLiveInProfile', 'carePathwayForm',
      ].map((n) => [n, list(n)]),
    ),
  };
}
const gate = async (d: ReturnType<typeof db>, code: string) =>
  (await loadRecordGates(d as never, [ID])).get(ID)?.find((g) => g.code === code);

describe('care-start record checks (SET-2)', () => {
  it('reads nothing and adds no check when every setting is off', async () => {
    const d = db({});
    expect((await loadRecordGates(d as never, [ID])).size).toBe(0);
    expect(d.serviceUserMedication.findMany).not.toHaveBeenCalled();
  });

  it('needs a medicine, or a record that they take none', async () => {
    const on = { optionalMedicationListRequired: true };
    expect((await gate(db(on), 'MEDICINE_LIST'))?.met).toBe(false);
    expect((await gate(db(on, { serviceUserMedication: [{ serviceUserId: ID }] }), 'MEDICINE_LIST'))?.met).toBe(true);
    const none = { serviceUserId: ID, topic: 'MEDICINES', answer: false, details: null, recordedAt: new Date('2026-12-16') };
    expect((await gate(db(on, { serviceUserCareStartAnswer: [none] }), 'MEDICINE_LIST'))?.detail).toContain('Takes no medicines');
  });

  it('is met by either answer about the Mental Health Act or restraint', async () => {
    const on = { optionalMhaDetentionRequired: true, optionalRestraintRecordingRequired: true };
    const answers = [
      { serviceUserId: ID, topic: 'MHA', answer: true, details: 'Section 17 leave', recordedAt: new Date('2026-12-16') },
    ];
    const d = db(on, { serviceUserCareStartAnswer: answers });
    expect(await gate(d, 'MHA_STATUS')).toMatchObject({ met: true, detail: expect.stringContaining('Section 17 leave') });
    expect(await gate(d, 'RESTRAINT')).toMatchObject({ met: false, detail: 'Not recorded' });
  });

  it('lists what is missing from the pre-assessment, and never asks for a form nobody can complete', async () => {
    const settings = {
      preAssessmentCareRequired: true,
      preAssessmentComponents: [
        { key: 'live_in_service_profile', selected: false },
        { key: 'pre_admission_assessment', selected: true },
        { key: 'about_me_profile', selected: false },
        { key: 'contacts', selected: true },
        { key: 'risk', selected: false },
        { key: 'assessments', selected: false },
        { key: 'lasting_power_attorney_lpa', selected: false },
      ],
      // Saved forms: the defaults also select Fire Risk, which no form exists for.
      preAssessmentForms: [],
    };
    const d = db(settings, {
      serviceUserContact: [{ serviceUserId: ID }],
      carePathwayForm: [{ name: 'Capability Assessment' }],
      serviceUserAssessmentCompletion: [{ assessment: { serviceUserId: ID, assessmentKey: 'must', title: 'MUST' } }],
    });
    const g = await gate(d, 'PRE_ASSESSMENT');
    expect(g?.met).toBe(false);
    expect(g?.detail).toContain('Pre-admission assessment');
    expect(g?.detail).toContain('Capability Assessment');
    expect(g?.detail).not.toContain('Contacts');
    expect(g?.detail).not.toContain('MUST');
    expect(g?.detail).not.toContain('Fire Risk');
  });

  it('knows which forms exist, and an empty About Me profile', () => {
    expect(assessmentFormAvailable({ key: 'must_tool', label: 'MUST tool' }, new Set())).toBe(true);
    expect(assessmentFormAvailable({ key: 'fire_risk_assessment', label: 'Fire Risk Assessment' }, new Set())).toBe(false);
    expect(aboutMeHasText('{"version":1,"myWellness":" ","routine":{"monday":{"lunch":""}}}')).toBe(false);
    expect(aboutMeHasText('{"version":1,"routine":{"monday":{"lunch":"Soup"}}}')).toBe(true);
  });
});
