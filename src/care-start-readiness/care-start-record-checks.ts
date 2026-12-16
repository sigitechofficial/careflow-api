import type { Prisma } from '@prisma/client';
import {
  parseOrganisationPreAssessmentSettings,
  type PreAssessmentChecklistItem,
} from '../organisation-general-settings/pre-assessment-settings.util';
import { normalizeCarePathwayFormName } from '../service-user-assessments/care-pathway-assessment-registry';
import { ABOUT_ME_REF_TYPE } from '../initial-assessments/initial-assessment-about-me-sync.util';
import type { CareStartRecordGateCode } from './care-start-readiness.policy';

type Db = Pick<
  Prisma.TransactionClient,
  | 'organisationGeneralSettings'
  | 'serviceUser'
  | 'serviceUserMedication'
  | 'serviceUserCareStartAnswer'
  | 'initialAssessmentSubmission'
  | 'initialAssessmentRiskRecord'
  | 'serviceUserContact'
  | 'serviceUserReference'
  | 'serviceUserAssessmentCompletion'
  | 'serviceUserLegalDocument'
  | 'serviceUserLegalAuthority'
  | 'serviceUserLiveInProfile'
  | 'carePathwayForm'
>;

/** SET-2: what a person's record must hold before care starts, each switched on in General settings. */
export type RecordGateState = {
  code: CareStartRecordGateCode;
  met: boolean;
  detail: string;
  fix: { tab: string; label: string } | null;
};

/** A yes / no answer recorded for the person (`ServiceUserCareStartAnswer`); the newest one counts. */
export const CARE_START_ANSWER_TOPICS = ['MEDICINES', 'MHA', 'RESTRAINT'] as const;
export type CareStartAnswerTopic = (typeof CARE_START_ANSWER_TOPICS)[number];

/** Assessment forms done as a tool in the initial assessment; every other form is matched by its name. */
const TOOL_FOR_FORM: Record<string, string> = {
  abbey_pain_scale: 'pain-tool',
  pain_assessment: 'pain-tool',
  end_of_life_assessment: 'end-of-life-assessment',
  falls_tool: 'falls-screening',
  moving_and_handling: 'moving-handling',
  must_tool: 'must',
  my_home_environment: 'environment-assessment',
  personal_emergency_evacuation: 'peep',
  waterlow_pressure_tool: 'waterlow',
};

/** Whether the system has this form at all: one that nobody can complete must never hold up care. */
export function assessmentFormAvailable(item: { key: string; label: string }, formNames: ReadonlySet<string>): boolean {
  return Boolean(TOOL_FOR_FORM[item.key]) || formNames.has(normalizeCarePathwayFormName(item.label));
}

/** The names of the assessment forms set up in Care pathways. */
export async function assessmentFormNames(db: Pick<Db, 'carePathwayForm'>): Promise<Set<string>> {
  const forms = await db.carePathwayForm.findMany({
    where: { formType: 'ASSESSMENT', isActive: true, deletedAt: null },
    select: { name: true },
  });
  return new Set(forms.map((f) => normalizeCarePathwayFormName(f.name)));
}

/** True when the About Me profile holds any text. */
export function aboutMeHasText(json: string | null | undefined): boolean {
  if (!json) return false;
  try {
    const hasText = (v: unknown): boolean =>
      typeof v === 'string' ? v.trim() !== '' : Boolean(v && typeof v === 'object') && Object.values(v as object).some(hasText);
    return hasText(JSON.parse(json));
  } catch {
    return false;
  }
}

const day = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });

/** The checks switched on in General settings, for each person. Nothing is read when none is on. */
export async function loadRecordGates(db: Db, ids: string[]): Promise<Map<string, RecordGateState[]>> {
  const out = new Map<string, RecordGateState[]>();
  const s = await db.organisationGeneralSettings.findFirst({
    select: {
      optionalMedicationListRequired: true,
      optionalMhaDetentionRequired: true,
      optionalRestraintRecordingRequired: true,
      preAssessmentCareRequired: true,
      preAssessmentComponents: true,
      preAssessmentForms: true,
    },
  });
  const medicines = s?.optionalMedicationListRequired === true;
  const mha = s?.optionalMhaDetentionRequired === true;
  const restraint = s?.optionalRestraintRecordingRequired === true;
  const pre = s?.preAssessmentCareRequired === true;
  if (!ids.length || !(medicines || mha || restraint || pre)) return out;

  const [answers, meds, preGaps] = await Promise.all([
    db.serviceUserCareStartAnswer.findMany({ where: { serviceUserId: { in: ids } }, orderBy: { recordedAt: 'desc' } }),
    medicines
      ? db.serviceUserMedication.findMany({
          where: { serviceUserId: { in: ids }, deletedAt: null, status: { in: ['ACTIVE', 'PAUSED'] } },
          select: { serviceUserId: true },
        })
      : Promise.resolve([] as Array<{ serviceUserId: string }>),
    pre && s ? loadPreAssessmentGaps(db, ids, s) : null,
  ]);

  for (const id of ids) {
    const latest = (topic: CareStartAnswerTopic) => answers.find((a) => a.serviceUserId === id && a.topic === topic) ?? null;
    const gates: RecordGateState[] = [];
    if (preGaps) {
      const gaps = preGaps.get(id) ?? [];
      gates.push({
        code: 'PRE_ASSESSMENT',
        met: !gaps.length,
        detail: gaps.length ? `Still to do: ${gaps.join(', ')}` : 'Everything chosen for the pre-assessment is recorded',
        fix: gaps.length ? { tab: 'initial-assessment', label: 'Open the initial assessment' } : null,
      });
    }
    if (medicines) {
      const count = meds.filter((m) => m.serviceUserId === id).length;
      const none = latest('MEDICINES');
      const noneRecorded = none != null && !none.answer;
      gates.push({
        code: 'MEDICINE_LIST',
        met: count > 0 || noneRecorded,
        detail: count
          ? `${count} medicine${count === 1 ? '' : 's'} recorded`
          : noneRecorded
            ? `Takes no medicines (recorded ${day(none.recordedAt)})`
            : 'No medicines recorded, and nobody has recorded that they take none',
        fix: count || noneRecorded ? null : { tab: 'medication', label: 'Add their medicines' },
      });
    }
    for (const [on, topic, code, no, yes] of [
      [mha, 'MHA', 'MHA_STATUS', 'Not subject to the Mental Health Act', 'Subject to the Mental Health Act'],
      [restraint, 'RESTRAINT', 'RESTRAINT', 'No restraint or restrictive practice', 'Restraint or restrictive practice agreed'],
    ] as const) {
      if (!on) continue;
      const a = latest(topic);
      gates.push({
        code,
        met: a != null,
        detail: a ? `${a.answer ? `${yes}: ${a.details}` : no} (recorded ${day(a.recordedAt)})` : 'Not recorded',
        fix: null,
      });
    }
    out.set(id, gates);
  }
  return out;
}

async function loadPreAssessmentGaps(
  db: Db,
  ids: string[],
  settings: { preAssessmentComponents: unknown; preAssessmentForms: unknown },
): Promise<Map<string, string[]>> {
  const { assessmentComponents, assessmentForms } = parseOrganisationPreAssessmentSettings(settings);
  const formNames = await assessmentFormNames(db);
  const components = assessmentComponents.filter((c) => c.selected);
  const forms = assessmentForms.filter((f) => f.selected && assessmentFormAvailable(f, formNames));
  const where = { serviceUserId: { in: ids } };
  const [people, submissions, risks, contacts, aboutMe, completions, legal, authorities, liveIn] = await Promise.all([
    db.serviceUser.findMany({ where: { id: { in: ids } }, select: { id: true, riskLevelId: true } }),
    db.initialAssessmentSubmission.findMany({
      where: { ...where, deletedAt: null, status: { in: ['SUBMITTED', 'REVIEWED'] } },
      select: { serviceUserId: true },
    }),
    db.initialAssessmentRiskRecord.findMany({ where, select: { serviceUserId: true } }),
    db.serviceUserContact.findMany({ where: { ...where, deletedAt: null }, select: { serviceUserId: true } }),
    db.serviceUserReference.findMany({
      where: { ...where, referenceType: ABOUT_ME_REF_TYPE, deletedAt: null },
      select: { serviceUserId: true, referenceValue: true },
    }),
    db.serviceUserAssessmentCompletion.findMany({
      where: { assessment: { serviceUserId: { in: ids } } },
      select: { assessment: { select: { serviceUserId: true, assessmentKey: true, title: true } } },
    }),
    db.serviceUserLegalDocument.findMany({
      where: { ...where, lpaStatusConfirmation: { not: 'UNKNOWN' } },
      select: { serviceUserId: true },
    }),
    db.serviceUserLegalAuthority.findMany({ where: { ...where, deletedAt: null }, select: { serviceUserId: true } }),
    db.serviceUserLiveInProfile.findMany({ where, select: { serviceUserId: true } }),
  ]);
  const has = (rows: Array<{ serviceUserId: string | null }>, id: string) => rows.some((r) => r.serviceUserId === id);

  return new Map(
    ids.map((id) => {
      const done = completions.map((c) => c.assessment).filter((a) => a.serviceUserId === id);
      const componentDone: Record<string, boolean> = {
        live_in_service_profile: has(liveIn, id),
        pre_admission_assessment: has(submissions, id),
        about_me_profile: aboutMe.some((r) => r.serviceUserId === id && aboutMeHasText(r.referenceValue)),
        contacts: has(contacts, id),
        risk: has(risks, id) || people.some((p) => p.id === id && p.riskLevelId != null),
        assessments: done.length > 0,
        lasting_power_attorney_lpa: has(legal, id) || has(authorities, id),
      };
      const formDone = (f: PreAssessmentChecklistItem) =>
        done.some(
          (a) =>
            a.assessmentKey === TOOL_FOR_FORM[f.key] ||
            normalizeCarePathwayFormName(a.title) === normalizeCarePathwayFormName(f.label),
        );
      return [
        id,
        [...components.filter((c) => componentDone[c.key] === false), ...forms.filter((f) => !formDone(f))].map((x) => x.label),
      ];
    }),
  );
}
