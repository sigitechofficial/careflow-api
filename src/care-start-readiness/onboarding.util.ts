import type { CareStartGateCode } from './care-start-readiness.policy';
import type { CareStartReadinessResult } from './care-start-readiness.util';

/**
 * RP-16: a person's onboarding stage, derived from real records (never typed in): the enquiry, the
 * conversion, then the care-start readiness gates (RP-12) and their status. Steps in order:
 * enquiry → converted → assessment → funding → charge card → care plan → active. The stage is the
 * first step not done; the blocker is that step's own detail and fix link.
 */
export const ONBOARDING_STEPS = ['ENQUIRY', 'CONVERTED', 'ASSESSMENT', 'FUNDING', 'CHARGE_CARD', 'CARE_PLAN', 'ACTIVE'] as const;
export type OnboardingStepCode = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_STEP_LABEL: Record<OnboardingStepCode, string> = {
  ENQUIRY: 'Enquiry',
  CONVERTED: 'Converted',
  ASSESSMENT: 'Assessment',
  FUNDING: 'Funding',
  CHARGE_CARD: 'Charge card',
  CARE_PLAN: 'Care plan',
  ACTIVE: 'Active',
};

const GATE_OF: Partial<Record<OnboardingStepCode, CareStartGateCode>> = {
  ASSESSMENT: 'ASSESSMENT',
  FUNDING: 'FUNDING',
  CHARGE_CARD: 'CHARGE_CARD',
  CARE_PLAN: 'CARE_PLAN',
};

export type OnboardingStep = {
  code: OnboardingStepCode;
  label: string;
  /** WARNING: a recommended (not required) check not met — it does not hold the person. */
  state: 'DONE' | 'CURRENT' | 'TODO' | 'OVERRIDDEN' | 'NOT_CHECKED' | 'WARNING';
  detail: string;
  fix: { tab: string; label: string } | null;
};

export type OnboardingSideEffect = { id: string; label: string; status: 'PENDING' | 'DONE' | 'FAILED'; lastError: string | null };

export type OnboardingInput = {
  serviceUserId: string;
  name: string;
  statusCode: string | null;
  statusName: string | null;
  createdAt: Date;
  enquiry: { id: string; referenceNumber: string; stage: string; convertedAt: Date | null; ownerId: string | null; ownerName: string | null } | null;
  readiness: CareStartReadinessResult;
  /** When the initial assessment was reviewed (or submitted), for "days in step". */
  assessmentDoneAt: Date | null;
  sideEffects: OnboardingSideEffect[];
  now?: Date;
};

export type OnboardingState = {
  serviceUserId: string;
  name: string;
  status: { code: string | null; name: string | null };
  stage: OnboardingStepCode;
  stageLabel: string;
  /** Onboarding is over: Active and every required check met (or care started before the policy). */
  complete: boolean;
  steps: OnboardingStep[];
  /** What holds the person at their stage (the current step's detail, conversion steps not made). */
  blockers: string[];
  since: string;
  daysInStage: number;
  owner: { id: string | null; name: string | null };
  enquiry: { id: string; referenceNumber: string } | null;
  sideEffects: OnboardingSideEffect[];
};

const DAY = 86_400_000;

export function deriveOnboarding(input: OnboardingInput): OnboardingState {
  const now = input.now ?? new Date();
  const r = input.readiness;
  const gate = (code: CareStartGateCode) => r.gates.find((g) => g.code === code);
  const active = input.statusCode === 'ACTIVE';

  const raw: Array<Omit<OnboardingStep, 'state'> & { done: boolean; overridden?: boolean; notChecked?: boolean; warning?: boolean }> = ONBOARDING_STEPS.map((code) => {
    if (code === 'ENQUIRY') {
      return input.enquiry
        ? { code, label: ONBOARDING_STEP_LABEL[code], done: true, detail: `From ${input.enquiry.referenceNumber}`, fix: null }
        : { code, label: ONBOARDING_STEP_LABEL[code], done: true, detail: 'Added directly (no enquiry)', fix: null };
    }
    if (code === 'CONVERTED') {
      return { code, label: ONBOARDING_STEP_LABEL[code], done: true, detail: input.enquiry ? `Enquiry ${input.enquiry.stage === 'WON' ? 'won' : 'linked'}` : 'Service user record created', fix: null };
    }
    if (code === 'ACTIVE') {
      return {
        code,
        label: ONBOARDING_STEP_LABEL[code],
        done: active,
        detail: active ? 'Active' : `${input.statusName ?? 'No status'}: make them active once the checks are met`,
        fix: active ? null : { tab: 'dashboard', label: 'Make active' },
      };
    }
    const g = gate(GATE_OF[code]!)!;
    const notChecked = g.mode === 'OFF';
    return {
      code,
      label: ONBOARDING_STEP_LABEL[code],
      // Only a required (BLOCK) check holds the person; a recommended one shows as a warning.
      done: g.met || Boolean(g.override) || g.mode !== 'BLOCK',
      overridden: !g.met && Boolean(g.override),
      warning: !g.met && !g.override && g.mode === 'WARN',
      notChecked,
      detail: g.override && !g.met ? `Overridden: ${g.override.reason}` : g.detail,
      fix: g.met ? null : g.fix,
    };
  });

  const currentIndex = raw.findIndex((s) => !s.done);
  // Active people whose care started before the readiness policy are running care, not onboarding:
  // their gaps show on their record (and as rota warnings), not in the Onboarding queue.
  const complete = currentIndex === -1 || (active && r.establishedBeforePolicy);
  const steps: OnboardingStep[] = raw.map((s, i) => ({
    code: s.code,
    label: s.label,
    detail: s.detail,
    fix: s.fix,
    state: s.notChecked ? 'NOT_CHECKED' : s.overridden ? 'OVERRIDDEN' : s.warning ? 'WARNING' : s.done ? 'DONE' : i === currentIndex ? 'CURRENT' : 'TODO',
  }));
  const stage = currentIndex === -1 ? 'ACTIVE' : raw[currentIndex].code;
  const failed = input.sideEffects.filter((e) => e.status !== 'DONE');
  const blockers = [
    ...(currentIndex === -1 ? [] : [`${raw[currentIndex].label}: ${raw[currentIndex].detail}`]),
    ...failed.map((e) => `${e.label}: ${e.status === 'FAILED' ? `not made (${e.lastError ?? 'error'})` : 'waiting to be made'}`),
  ];
  // Days in step: since the last step known to be done (assessment done, else converted / created).
  const converted = input.enquiry?.convertedAt ?? input.createdAt;
  const since = stage !== 'ASSESSMENT' && input.assessmentDoneAt && input.assessmentDoneAt > converted ? input.assessmentDoneAt : converted;
  return {
    serviceUserId: input.serviceUserId,
    name: input.name,
    status: { code: input.statusCode, name: input.statusName },
    stage,
    stageLabel: ONBOARDING_STEP_LABEL[stage],
    complete,
    steps,
    blockers,
    since: since.toISOString(),
    daysInStage: Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY)),
    owner: { id: input.enquiry?.ownerId ?? null, name: input.enquiry?.ownerName ?? null },
    enquiry: input.enquiry ? { id: input.enquiry.id, referenceNumber: input.enquiry.referenceNumber } : null,
    sideEffects: input.sideEffects,
  };
}
