/**
 * Plain-language jobs ("Create payroll", "Manage visits & rota") mapped to permission keys.
 *
 * - `view`: needed to open the pages. Given to the chosen roles; never removed from others
 *   (read access is shared across modules).
 * - `act`: needed to do the job. Given to the chosen roles and removed from every other role
 *   except Super Admin / Admin, who always keep everything.
 */
export type RoleResponsibility = {
  key: string;
  label: string;
  description: string;
  view: string[];
  act: string[];
  /**
   * Access the job needs beyond its own permissions (pay records cover every branch). Given to
   * the chosen roles; taken from a role that loses the job only when no other job it still does
   * needs it.
   */
  scope?: string[];
  /**
   * Financial authorisation: not held by Super Admin / Admin automatically. Only the roles chosen
   * here get it, and an admin role can be chosen like any other.
   */
  explicitOnly?: boolean;
};

/** Organisation-wide pay access (see PayrollScopeGuard). */
const PAYROLL_ORGANISATION_SCOPE = 'payroll.scope.organisation';

/** Organisation-wide billing access (RP-40: invoice runs, payments, organisation billing configuration). */
const BILLING_ORGANISATION_SCOPE = 'billing.scope.organisation';

export const ROLE_RESPONSIBILITIES: RoleResponsibility[] = [
  {
    key: 'approve-pay',
    label: 'Approve pay and record payments',
    description:
      'Approve and lock carer pay runs, close or reopen UK payroll runs, approve payout batches and record the payment. Must be a different person from the one who prepared them. Pay runs cover every branch, so the role sees pay across the organisation.',
    view: [
      'billing.payroll_runs.read',
      'billing.employee_payouts.read',
      'billing.visit_reconciliations.read',
      'payroll.runs.read',
    ],
    act: [
      'billing.payroll_runs.approve',
      'billing.employee_payouts.approve',
      'billing.employee_payouts.settle',
      'payroll.runs.close',
      'payroll.runs.reopen',
    ],
    scope: [PAYROLL_ORGANISATION_SCOPE],
    explicitOnly: true,
  },
  {
    // A job of its own, so the roles that already approve pay keep that job as it is.
    key: 'approve-pay-agreements',
    label: 'Approve salary agreements',
    description:
      'Put a pay agreement into effect when it carries a salary or replaces one. Must be a different person from the one who entered it.',
    view: ['payroll.employees.read'],
    act: ['payroll.pay_agreements.approve'],
    explicitOnly: true,
  },
  {
    key: 'payroll',
    label: 'Create payroll (UK payroll)',
    description:
      'Run payroll, manage pay periods and employee payroll setup. A payroll run covers every branch, so the role sees pay across the organisation.',
    view: [
      'payroll.runs.read',
      'payroll.periods.read',
      'payroll.employees.read',
      'payroll.settings.read',
    ],
    act: [
      'payroll.runs.manage',
      'payroll.periods.manage',
      'payroll.employees.manage',
    ],
    scope: [PAYROLL_ORGANISATION_SCOPE],
  },
  {
    key: 'carer-pay',
    label: 'Carer pay & payouts',
    description:
      'Carer pay runs, pay corrections, employee payouts and pay cards. A pay run covers every branch, so the role sees pay across the organisation.',
    view: [
      'billing.payroll_runs.read',
      'billing.employee_payouts.read',
      'billing.pay_cards.read',
    ],
    act: [
      'billing.payroll_runs.manage',
      'billing.employee_payouts.manage',
      'billing.pay_cards.manage',
    ],
    scope: [PAYROLL_ORGANISATION_SCOPE],
  },
  {
    key: 'office-salaries',
    label: 'Office salaries',
    description: 'Set office user salaries and record monthly payments.',
    view: [],
    act: ['office_salaries.manage'],
  },
  {
    key: 'invoices',
    label: 'Invoices & funder billing',
    description:
      'Invoice runs, invoice templates, charge cards and payments. An invoice run and a payment cover every branch, so the role sees billing across the organisation.',
    view: [
      'billing.invoice_runs.read',
      'billing.invoice_templates.read',
      'billing.charge_cards.read',
      'billing.payments.read',
      'billing.funding_contracts.read',
    ],
    act: [
      'billing.invoice_runs.manage',
      'billing.invoices.correct',
      'billing.invoice_templates.manage',
      'billing.charge_cards.manage',
      'billing.payments.manage',
    ],
    scope: [BILLING_ORGANISATION_SCOPE],
  },
  {
    key: 'visit-reconciliation',
    label: 'Visit reconciliation',
    description: 'Review completed visits before pay and invoicing.',
    view: ['billing.visit_reconciliations.read'],
    act: ['billing.visit_reconciliations.manage'],
  },
  {
    key: 'financial-approvals',
    label: 'Approve money (second person)',
    description:
      'Approve invoice runs, changes to visit charges, quotes and rate changes that someone else prepared (maker / checker). Nobody approves their own work: the request waits in Approvals for another approver.',
    view: [],
    act: ['billing.invoice_runs.approve', 'billing.visit_reconciliations.override_approve', 'crm.quotes.approve', 'billing.rates.approve', 'billing.invoices.credit_approve'],
  },
  {
    key: 'visits-rota',
    label: 'Manage visits & rota',
    description:
      'Create and change visits, allocate carers, rota runs and call-offs.',
    view: [
      'schedules.read',
      'schedules.status.read',
      'scheduled_jobs.read',
      'scheduled_visits.read',
      'schedule_timelines.read',
      'schedule_areas.read',
      'schedule_runs.read',
      'job_allocations.read',
      'call_off_visits.read',
      'schedule_filters.carers',
      'schedule_filters.customers',
      'schedule_filters.jobs',
      'schedule_reports.read',
    ],
    act: [
      'scheduled_jobs.create',
      'scheduled_jobs.update',
      'scheduled_jobs.status.update',
      'scheduled_visits.create',
      'scheduled_visits.update',
      'scheduled_visits.status.update',
      'schedule_runs.create',
      'schedule_runs.update',
      'job_allocations.create',
      'job_allocations.confirm',
      'job_allocations.delete',
      'call_off_visits.create',
      'call_off_visits.update',
      'call_off_visits.approve',
      'call_off_visits.reject',
    ],
  },
  {
    key: 'service-users',
    label: 'Add & update service users',
    description: 'Add new service users and edit their details.',
    view: ['service_users.read'],
    act: ['service_users.create', 'service_users.update'],
  },
  {
    key: 'care-plans',
    label: 'Care plans & visit plans',
    description: 'Assessments, care plan text, visit plans and visit tasks.',
    view: [
      'service_users.read',
      'service_users.assessments.read',
      'care_plan_text.read',
      'service_users.visit_plan.read',
      'service_users.visit_tasks.read',
    ],
    act: [
      'service_users.assessments.create',
      'service_users.assessments.link',
      'care_plan_text.create',
      'care_plan_text.update',
      'service_users.visit_plan.write',
      'service_users.visit_plan.activate',
      'service_users.visit_tasks.write',
    ],
  },
  {
    key: 'employees',
    label: 'Add & update employees',
    description: 'Add new employees and edit their details and status.',
    view: ['employees.read'],
    act: ['employees.create', 'employees.update', 'employees.status.update'],
  },
  {
    key: 'staff-compliance',
    label: 'Staff compliance documents',
    description:
      'Upload, verify and reject DBS, right to work and other staff documents.',
    view: [
      'employees.read',
      'employees.compliance.read',
      'employees.compliance.reports.read',
    ],
    act: [
      'employees.compliance.create',
      'employees.compliance.update',
      'employees.compliance.verify',
      'employees.compliance.reject',
      'employees.compliance.delete',
      'employees.compliance.documents.upload',
      'employees.compliance.documents.download',
      'employees.compliance.documents.delete',
      'employees.compliance.reports.export',
    ],
  },
  {
    key: 'recruitment',
    label: 'Recruitment',
    description:
      'Vacancies, candidates and converting candidates to employees.',
    view: ['hr.read', 'hr.vacancies.read', 'hr.candidates.read'],
    act: [
      'hr.vacancies.create',
      'hr.vacancies.update',
      'hr.candidates.create',
      'hr.candidates.update',
      'hr.candidates.convert',
      'hr.profile.create',
      'hr.profile.update',
      'hr.documents.upload',
      'hr.documents.delete',
    ],
  },
  {
    key: 'hours-approvals',
    label: 'Approve extra hours',
    description: 'Approve or reject over-contracted-hours requests.',
    view: ['hours_approvals.read'],
    act: ['hours_approvals.manage'],
  },
  {
    key: 'extra-weekly-hours',
    label: 'Give extra weekly hours',
    description: 'Give or cancel extra weekly hours for a carer (a day, a week or a date range).',
    view: ['employees.read'],
    act: ['employees.extra_hours.manage'],
  },
  {
    key: 'training',
    label: 'Training (Learning)',
    description: 'Courses, assignments, training events and certificates.',
    view: [
      'learning.dashboard.read',
      'learning.courses.read',
      'learning.assignments.read',
    ],
    act: [
      'learning.courses.manage',
      'learning.assignments.manage',
      'learning.training_events.manage',
      'learning.certificates.manage',
    ],
  },
  {
    key: 'incidents',
    label: 'Manage incidents',
    description:
      'Assign, investigate, review and close incidents (anyone can still raise one).',
    view: ['incidents.read'],
    act: [
      'incidents.update',
      'incidents.assign',
      'incidents.investigate',
      'incidents.review',
      'incidents.close',
      'incidents.reopen',
    ],
  },
  {
    key: 'complaints',
    label: 'Complaints & compliments',
    description:
      'Record complaints and compliments, acknowledge, investigate, respond and close complaints.',
    view: ['complaints.read'],
    act: ['complaints.manage'],
  },
  {
    key: 'surveys',
    label: 'Surveys',
    description: 'Build, send and review staff and service user surveys.',
    view: ['surveys.read'],
    act: ['surveys.manage'],
  },
  {
    key: 'survey_responses',
    label: 'Record survey responses',
    description:
      'Record survey answers by telephone, from paper or in person, on someone\'s behalf or anonymously.',
    view: ['surveys.read'],
    act: ['surveys.responses.record'],
  },
  {
    key: 'cqc_evidence',
    label: 'CQC evidence',
    description:
      'Keep evidence for CQC by quality statement: add evidence and files, record "You said, we did", add survey results and export evidence packs for inspection.',
    // Export stays with view so a CQC Inspector role keeps it when this job is given to others.
    view: ['cqc_evidence.read', 'cqc_evidence.export'],
    act: ['cqc_evidence.manage'],
  },
  {
    key: 'cqc_mock_inspection',
    label: 'Mock CQC inspection',
    description:
      'Run mock CQC inspections: score each quality statement against the evidence, see the key question and overall ratings, and track improvement actions.',
    view: ['cqc_mock_inspection.read'],
    act: ['cqc_mock_inspection.manage'],
  },
  {
    key: 'quality_audits',
    label: 'Audits',
    description:
      'Carry out audits from the audit library (infection control, medication, care records and more): mark each standard met or not met, and track the actions.',
    view: ['quality_audits.read'],
    act: ['quality_audits.manage'],
  },
  {
    key: 'specialist_pathways',
    label: 'Specialist care pathways',
    description:
      'Record specialist pathway assessments (e.g. Learning Disability) and build, submit and approve pathway care plans.',
    view: ['specialist_pathways.read'],
    act: ['specialist_pathways.manage', 'specialist_pathways.approve'],
  },
  {
    key: 'safeguarding',
    label: 'Safeguarding',
    description:
      'Raise, triage, refer, investigate and close safeguarding concerns with a case timeline.',
    view: ['safeguarding.read'],
    act: ['safeguarding.manage'],
  },
  {
    key: 'crm',
    label: 'Enquiries (CRM)',
    description:
      'Capture care enquiries, move them through the pipeline and convert them into service users.',
    view: ['crm.read'],
    act: ['crm.manage'],
  },
  {
    key: 'key-safe-codes',
    label: 'See key-safe codes',
    description:
      'See a service user’s key-safe (door) code in plain text in the office app. Every reveal is logged; carers get the code at the visit in the Care app.',
    view: ['service_users.address.read'],
    act: ['service_users.key_safe.reveal'],
  },
  {
    key: 'referral-mailboxes',
    label: 'Manage referral mailboxes',
    description:
      'Connect, change and remove the referral and recruitment mailboxes, and change the referral automation settings that apply to every branch. Branch managers can still edit the rates and coverage of their own branches.',
    view: ['crm.read'],
    act: ['crm.mailboxes.manage'],
  },
  {
    key: 'supervision',
    label: 'Supervision & appraisals',
    description:
      'Schedule and run carer supervisions, spot checks and appraisals, agree actions and sign records (CQC Reg 18).',
    view: ['supervision.read'],
    act: ['supervision.manage'],
  },
];

/**
 * Which permission rows to add and remove when a responsibility is given to `selectedRoleIds`.
 * Admin roles always get everything and never lose anything.
 */
export function planResponsibilityChange(
  responsibility: Pick<RoleResponsibility, 'view' | 'act' | 'scope'>,
  allRoleIds: string[],
  selectedRoleIds: string[],
  adminRoleIds: string[],
): {
  grant: Array<{ roleId: string; keys: string[] }>;
  revoke: Array<{ roleId: string; keys: string[] }>;
} {
  const owners = new Set([...selectedRoleIds, ...adminRoleIds]);
  const allKeys = [
    ...new Set([...responsibility.view, ...responsibility.act, ...(responsibility.scope ?? [])]),
  ];
  return {
    grant: [...owners].map((roleId) => ({ roleId, keys: allKeys })),
    revoke: allRoleIds
      .filter((roleId) => !owners.has(roleId))
      .map((roleId) => ({ roleId, keys: responsibility.act })),
  };
}

/**
 * Scope keys a role loses together with a job: those no other job it still does, in whole or in
 * part, needs. `roleKeys` are the permissions the role holds once the job's own `act` keys are gone.
 */
export function scopeKeysToRevoke(
  responsibility: Pick<RoleResponsibility, 'key' | 'scope'>,
  roleKeys: ReadonlySet<string>,
  all: ReadonlyArray<Pick<RoleResponsibility, 'key' | 'act' | 'scope'>> = ROLE_RESPONSIBILITIES,
): string[] {
  return (responsibility.scope ?? []).filter(
    (key) =>
      !all.some(
        (other) =>
          other.key !== responsibility.key &&
          other.scope?.includes(key) &&
          other.act.some((a) => roleKeys.has(a)),
      ),
  );
}
