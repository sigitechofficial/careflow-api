/**
 * Scheduled jobs catalogue — the single list of the background jobs.
 * Names are the canonical IDs used everywhere (JobRun.jobName, POST /internal/jobs/:name,
 * the CLI, the Azure Functions and Container Apps Jobs, the admin System jobs screen).
 */
export const JOB_NAMES = [
  'survey-distribution',
  'visit-start-reminder',
  'late-visit-alert',
  'ecm-missed-visit',
  'ecm-missing-checkout',
  'platform-costs-sync',
  'employee-payout-auto',
  'rolling-rota',
  'visit-plan-scheduled-end',
  'learning-maintenance',
  'care-plan-review-reminders',
  'supervision-reminders',
  'compliance-expiry-reminders',
  'assessment-review-reminders',
  'medication-review-reminders',
  'policy-acknowledgement-reminders',
  'referral-mailbox-check',
  'over-care-review',
  'recruitment-application-summary',
  'invoice-run-calculation-recovery',
  'conversion-side-effects',
  'office-reminders',
  'sos-escalation',
  'office-alert-digest',
  'care-chart-checks',
  'tomorrow-schedule-email',
  'service-user-archive',
] as const;

export type JobName = (typeof JOB_NAMES)[number];

/** Where the job runs in Azure: a timer Function calling the API, or a Container Apps Job (CLI). */
export type JobTrigger = 'function' | 'container-job';

/**
 * How a scheduled run's period key is derived:
 * - `minutes`: UTC bucket of N minutes (`2026-10-02T10:05Z`); hourly jobs use 60.
 * - `utc-date`: UTC calendar date (`2026-10-02`).
 * - `org-date`: calendar date in the organisation's operational timezone.
 */
export type PeriodGranularity =
  | { kind: 'minutes'; minutes: number }
  | { kind: 'utc-date' }
  | { kind: 'org-date' };

export type JobDefinition = {
  name: JobName;
  label: string;
  description: string;
  trigger: JobTrigger;
  /** UTC schedule (5-field cron) the Azure trigger uses, plus admin-facing text. */
  schedule: { cron: string; human: string };
  expectedIntervalMinutes: number;
  period: PeriodGranularity;
  /** JobRun rows older than this are deleted by the retention pass. */
  retentionDays: number;
};

const MINUTE_JOB_RETENTION_DAYS = 7;
const DAILY_JOB_RETENTION_DAYS = 90;

export const JOB_CATALOGUE: readonly JobDefinition[] = [
  {
    name: 'survey-distribution',
    label: 'Survey distribution',
    description:
      'Sends scheduled surveys and due periods of repeating surveys, and closes periods past their open window.',
    trigger: 'function',
    schedule: { cron: '* * * * *', human: 'Every minute' },
    expectedIntervalMinutes: 1,
    period: { kind: 'minutes', minutes: 1 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'visit-start-reminder',
    label: 'Visit start reminders',
    description:
      'Pushes a reminder to allocated carers 15 minutes before a visit starts.',
    trigger: 'function',
    schedule: { cron: '*/2 * * * *', human: 'Every 2 minutes' },
    expectedIntervalMinutes: 2,
    period: { kind: 'minutes', minutes: 2 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'late-visit-alert',
    label: 'Late visit alerts',
    description:
      'Alerts the office (and pushes the carer) when a visit has not started past the late threshold.',
    trigger: 'function',
    schedule: { cron: '*/5 * * * *', human: 'Every 5 minutes' },
    expectedIntervalMinutes: 5,
    period: { kind: 'minutes', minutes: 5 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'ecm-missed-visit',
    label: 'ECM missed visits',
    description:
      'Re-evaluates visits with no check-in 30 minutes after the planned start (potential missed).',
    trigger: 'function',
    schedule: { cron: '*/5 * * * *', human: 'Every 5 minutes' },
    expectedIntervalMinutes: 5,
    period: { kind: 'minutes', minutes: 5 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'ecm-missing-checkout',
    label: 'ECM missing check-outs',
    description:
      'Flags visits that were checked in but never checked out after the planned end.',
    trigger: 'function',
    schedule: { cron: '*/15 * * * *', human: 'Every 15 minutes' },
    expectedIntervalMinutes: 15,
    period: { kind: 'minutes', minutes: 15 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'platform-costs-sync',
    label: 'Azure Pricing sync',
    description:
      'Syncs Azure costs, prices and Advisor data when due and sends the monthly cost report (only when AZURE_COST_ENABLED=true).',
    trigger: 'function',
    schedule: {
      cron: '5 * * * *',
      human: 'Hourly at :05 (syncs only what is due)',
    },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'employee-payout-auto',
    label: 'Carer monthly payout',
    description:
      'Hourly check; pays UK net for the previous month at 06:00 on the 4th (organisation timezone).',
    trigger: 'function',
    schedule: {
      cron: '0 * * * *',
      human: 'Hourly at :00 (pays at 06:00 on the 4th, organisation time)',
    },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'rolling-rota',
    label: 'Rolling rota',
    description:
      'Generates scheduled visits for active, ready visit plans across the rota horizon (catch-up; existing visits are skipped).',
    trigger: 'container-job',
    schedule: { cron: '0 2 * * *', human: 'Daily at 02:00 UTC' },
    expectedIntervalMinutes: 1440,
    period: { kind: 'org-date' },
    retentionDays: DAILY_JOB_RETENTION_DAYS,
  },
  {
    name: 'visit-plan-scheduled-end',
    label: 'Visit plan scheduled end',
    description: 'Ends visit plans whose scheduled closure date has passed.',
    trigger: 'container-job',
    schedule: { cron: '30 0 * * *', human: 'Daily at 00:30 UTC' },
    expectedIntervalMinutes: 1440,
    period: { kind: 'utc-date' },
    retentionDays: DAILY_JOB_RETENTION_DAYS,
  },
  {
    name: 'learning-maintenance',
    label: 'Learning maintenance',
    description:
      'Expires certificates, creates refresher assignments, marks overdue assignments and sends learning reminders.',
    trigger: 'container-job',
    schedule: { cron: '30 2 * * *', human: 'Daily at 02:30 UTC' },
    expectedIntervalMinutes: 1440,
    period: { kind: 'utc-date' },
    retentionDays: DAILY_JOB_RETENTION_DAYS,
  },
  {
    name: 'care-plan-review-reminders',
    label: 'Care plan review reminders',
    description: 'Sends reminders for care plans whose review date is due.',
    trigger: 'container-job',
    schedule: { cron: '0 6 * * *', human: 'Daily at 06:00 UTC' },
    expectedIntervalMinutes: 1440,
    period: { kind: 'utc-date' },
    retentionDays: DAILY_JOB_RETENTION_DAYS,
  },
  {
    name: 'supervision-reminders',
    label: 'Supervision reminders',
    description:
      'Hourly check; from the reminder time in Settings → Supervision (organisation time) tells supervisors, branch managers and carers about supervisions, spot checks and appraisals coming due or overdue. Each reminder is sent once.',
    trigger: 'function',
    schedule: {
      cron: '10 * * * *',
      human: 'Hourly at :10 (sends from the reminder time, organisation time)',
    },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'compliance-expiry-reminders',
    label: 'Compliance expiry reminders',
    description:
      'Hourly check; from the reminder time in Settings → Reviews & reminders (organisation time) tells supervisors and branch managers (and the employee) about DBS and other compliance documents expiring or expired. Each reminder stage is sent once per expiry date.',
    trigger: 'function',
    schedule: {
      cron: '20 * * * *',
      human: 'Hourly at :20 (sends from the reminder time, organisation time)',
    },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'assessment-review-reminders',
    label: 'Assessment review reminders',
    description:
      'Hourly check; from the reminder time in Settings → Reviews & reminders (organisation time) tells key workers, named nurses and branch managers about service user assessment reviews due soon or overdue. Each reminder is sent once.',
    trigger: 'function',
    schedule: {
      cron: '25 * * * *',
      human: 'Hourly at :25 (sends from the reminder time, organisation time)',
    },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'medication-review-reminders',
    label: 'Medication review reminders',
    description:
      'Hourly check; from the reminder time in Settings → Reviews & reminders (organisation time) tells key workers, named nurses and branch managers about medication reviews due soon or overdue (JRY-146). Each reminder is sent once.',
    trigger: 'function',
    schedule: {
      cron: '30 * * * *',
      human: 'Hourly at :30 (sends from the reminder time, organisation time)',
    },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'policy-acknowledgement-reminders',
    label: 'Policy acknowledgement reminders',
    description:
      'Hourly check; from the reminder time in Settings → Reviews & reminders (organisation time) reminds staff to read and acknowledge policies (3 days before the due date, on it, 1 day overdue, then every 7 days) and sends managers a weekly overdue summary. Each reminder is sent once.',
    trigger: 'function',
    schedule: {
      cron: '35 * * * *',
      human: 'Hourly at :35 (sends from the reminder time, organisation time)',
    },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'referral-mailbox-check',
    label: 'Referral mailbox check',
    description:
      'Checks each connected referrals mailbox for new emails (Claude then reads them) and tries again reads that failed. Skipped when no mailbox is connected.',
    trigger: 'function',
    schedule: { cron: '*/2 * * * *', human: 'Every 2 minutes' },
    expectedIntervalMinutes: 2,
    period: { kind: 'minutes', minutes: 2 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'over-care-review',
    label: 'Over care reviews',
    description:
      "Raises a review request for each service user who got more care than their weekly hours last week, and notifies managers. Runs whether or not auto-extend rota is on.",
    trigger: 'container-job',
    schedule: { cron: '45 2 * * *', human: 'Daily at 02:45 UTC (after rolling rota)' },
    expectedIntervalMinutes: 1440,
    period: { kind: 'org-date' },
    retentionDays: DAILY_JOB_RETENTION_DAYS,
  },
  {
    name: 'recruitment-application-summary',
    label: 'Recruitment application summary',
    description:
      'Hourly check; at 08:00 (organisation time) emails each hiring manager the new applications for vacancies set to "one summary a day". Each application is in one summary only.',
    trigger: 'function',
    schedule: { cron: '40 * * * *', human: 'Hourly at :40 (sends in the 08:00 hour, organisation time)' },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'invoice-run-calculation-recovery',
    label: 'Invoice run calculation recovery',
    description:
      'Puts back any invoice run left in Calculating after its calculation stopped without finishing (lease passed), to the status it had, with the reason recorded. Skipped when none is stuck.',
    trigger: 'function',
    schedule: { cron: '*/5 * * * *', human: 'Every 5 minutes' },
    expectedIntervalMinutes: 5,
    period: { kind: 'minutes', minutes: 5 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'conversion-side-effects',
    label: 'Conversion follow-up steps',
    description:
      'Retries what converting an enquiry sets off and did not finish (the draft initial assessment, the draft care package from the accepted quote), with back-off; after 5 attempts the step is shown as failed on the person’s onboarding for a retry.',
    trigger: 'function',
    schedule: { cron: '*/2 * * * *', human: 'Every 2 minutes' },
    expectedIntervalMinutes: 2,
    period: { kind: 'minutes', minutes: 2 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'office-reminders',
    label: 'Office reminders',
    description:
      'Client calendar reminders at their reminder time; "visit has no carer" before unallocated visits; CQC notifications coming due or overdue; overdue incident actions (when switched on); hourly, out-of-hours periods with nobody on call. Each once, and resolved when no longer true.',
    trigger: 'function',
    schedule: { cron: '*/5 * * * *', human: 'Every 5 minutes' },
    expectedIntervalMinutes: 5,
    period: { kind: 'minutes', minutes: 5 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'sos-escalation',
    label: 'SOS escalation',
    description:
      'Re-alerts the branch office team and texts on-call when nobody has acknowledged a carer SOS within SOS_ESCALATION_MINUTES (D6, A12). Later escalations are logged in the visit audit.',
    trigger: 'function',
    schedule: { cron: '* * * * *', human: 'Every minute' },
    expectedIntervalMinutes: 1,
    period: { kind: 'minutes', minutes: 1 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'office-alert-digest',
    label: 'Daily office alert digest',
    description:
      "Hourly check; in the ALERT_DIGEST_HOUR hour (organisation time) emails each branch office team yesterday's operational alerts and everything still open (D6, A6).",
    trigger: 'function',
    schedule: { cron: '50 * * * *', human: 'Hourly at :50 (sends in the digest hour, organisation time)' },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'care-chart-checks',
    label: 'Fluid and bowel chart checks',
    description:
      'Hourly: clients below their daily fluid target after the check hour (FLUID_DAILY_TARGET_ML, FLUID_BELOW_TARGET_CHECK_HOUR), and bowels not opened for BOWEL_NOT_OPENED_DAYS. Each alert once per day / per run of days (D41).',
    trigger: 'function',
    schedule: { cron: '10 * * * *', human: 'Hourly at :10' },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'tomorrow-schedule-email',
    label: 'Tomorrow’s visits by email',
    description:
      'Hourly check; at 18:00 (organisation time) emails each carer their visits for the next day, when “Email carers tomorrow’s visits” is on in General settings (SET-2).',
    trigger: 'function',
    schedule: { cron: '55 * * * *', human: 'Hourly at :55 (sends in the 18:00 hour, organisation time)' },
    expectedIntervalMinutes: 60,
    period: { kind: 'minutes', minutes: 60 },
    retentionDays: MINUTE_JOB_RETENTION_DAYS,
  },
  {
    name: 'service-user-archive',
    label: 'Archive people who have left care',
    description:
      'Archives people who left care the number of months ago set in General settings (never deletes), and reminds the Privacy Officer of records to review. Does nothing until switched on.',
    trigger: 'function',
    schedule: { cron: '15 1 * * *', human: 'Daily at 01:15 UTC' },
    expectedIntervalMinutes: 1440,
    period: { kind: 'utc-date' },
    retentionDays: DAILY_JOB_RETENTION_DAYS,
  },
];

const BY_NAME = new Map<string, JobDefinition>(
  JOB_CATALOGUE.map((j) => [j.name, j]),
);

export function isJobName(value: string): value is JobName {
  return BY_NAME.has(value);
}

export function getJobDefinition(name: string): JobDefinition | undefined {
  return BY_NAME.get(name);
}

export function isDailyJob(def: JobDefinition): boolean {
  return def.period.kind !== 'minutes';
}

/**
 * A trigger that arrives up to this much before a bucket boundary (clock skew between the
 * Function host and the API) still counts for the upcoming bucket.
 */
export const PERIOD_EARLY_TOLERANCE_MS = 5_000;

/** `2026-10-02T10:05Z` — ISO minute in UTC. */
export function isoMinuteUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16)}Z`;
}

/** Calendar date (YYYY-MM-DD) in an IANA timezone. */
export function isoDateInTimeZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Scheduled period key for a run at `now`.
 * `orgTimeZone` is only used by `org-date` jobs (rolling rota).
 */
export function periodKeyFor(
  def: JobDefinition,
  now: Date,
  orgTimeZone?: string,
): string {
  const t = now.getTime() + PERIOD_EARLY_TOLERANCE_MS;
  switch (def.period.kind) {
    case 'minutes': {
      const bucketMs = def.period.minutes * 60_000;
      return isoMinuteUtc(new Date(Math.floor(t / bucketMs) * bucketMs));
    }
    case 'utc-date':
      return new Date(t).toISOString().slice(0, 10);
    case 'org-date':
      return isoDateInTimeZone(new Date(t), orgTimeZone || 'UTC');
  }
}

/** Period key for an admin "Run now": `manual:<ISO minute>` (also the 1-per-minute guard). */
export function manualPeriodKey(now: Date): string {
  return `manual:${isoMinuteUtc(now)}`;
}

/** Accepted shape for an explicit period key (internal trigger body / CLI flag). */
export const PERIOD_KEY_PATTERN = /^[A-Za-z0-9:._+-]{1,64}$/;
