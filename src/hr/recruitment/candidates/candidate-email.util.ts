/**
 * Offer and rejection emails to the candidate. Pure functions: no database or mail here, so they are easy to test.
 * Staff-only notes and the internal rejection reason are never put in these emails.
 */

export type CandidateEmailBase = {
  candidateFirstName: string;
  jobTitle: string;
  organisation: string;
  organisationEmail: string | null;
  organisationPhone: string | null;
};

export type OfferEmailInput = CandidateEmailBase & {
  /** OFFER: first time; UPDATE: the terms changed after it was sent. */
  kind: 'OFFER' | 'UPDATE';
  startDate: Date | null;
  hoursPerWeek: string | null;
  payRate: string | null;
};

/** How far the candidate got decides the wording. */
export type RejectionPoint = 'APPLICATION' | 'INTERVIEW' | 'OFFER';

export type RejectionEmailInput = CandidateEmailBase & { point: RejectionPoint };

type Email = { subject: string; text: string; html: string };

/** Offer start dates are stored as dates (midnight UTC), so they are shown in UTC. */
export function formatOfferDate(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatToParts(d);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')} ${part('year')}`;
}

function contactWays(i: CandidateEmailBase): string {
  return [i.organisationPhone ? `call ${i.organisationPhone}` : null, i.organisationEmail ? `email ${i.organisationEmail}` : null]
    .filter(Boolean)
    .join(' or ');
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function render(
  i: CandidateEmailBase,
  subject: string,
  intro: string[],
  details: [string, string][],
  outro: string[],
): Email {
  const text = [
    `Hello ${i.candidateFirstName},`,
    '',
    ...intro,
    '',
    ...(details.length ? [...details.map(([k, v]) => `${k}: ${v}`), ''] : []),
    ...outro,
    '',
    'Kind regards,',
    i.organisation,
  ].join('\n');

  const p = (t: string) => `<p style="margin:0 0 12px">${escapeHtml(t)}</p>`;
  const table = details.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;border-collapse:collapse;font-size:15px">${details
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 16px 6px 0;color:#6b7280;vertical-align:top;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:6px 0;font-weight:600;color:#111827">${escapeHtml(v)}</td></tr>`,
        )
        .join('')}</table>`
    : '';
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111827;max-width:560px">
${p(`Hello ${i.candidateFirstName},`)}
${intro.map(p).join('')}
${table}
${outro.map(p).join('')}
<p style="margin:16px 0 0">Kind regards,<br>${escapeHtml(i.organisation)}</p>
</div>`;
  return { subject, text, html };
}

/** The checks every care worker must pass before starting (CQC Schedule 3). */
const OFFER_CONDITIONS =
  'This offer is conditional on satisfactory pre-employment checks: proof of identity and your right to work in the UK, an enhanced DBS check, two satisfactory references (including your most recent employer) and a health declaration.';

export function buildOfferEmail(i: OfferEmailInput): Email {
  const details: [string, string][] = [
    ['Role', i.jobTitle],
    ...(i.startDate ? ([['Proposed start date', formatOfferDate(i.startDate)]] as [string, string][]) : []),
    ...(i.hoursPerWeek?.trim() ? ([['Hours per week', i.hoursPerWeek.trim()]] as [string, string][]) : []),
    ...(i.payRate?.trim() ? ([['Pay', i.payRate.trim()]] as [string, string][]) : []),
  ];
  const ways = contactWays(i);
  const update = i.kind === 'UPDATE';
  return render(
    i,
    update ? `Your job offer has been updated — ${i.jobTitle}` : `Conditional job offer — ${i.jobTitle}`,
    update
      ? [`The details of the job offer we made you for ${i.jobTitle} with ${i.organisation} have changed. Here are the new details:`]
      : [
          `Thank you for attending your interview. We are pleased to offer you the role of ${i.jobTitle} with ${i.organisation}.`,
          'Here are the details of the offer:',
        ],
    details,
    [
      OFFER_CONDITIONS,
      ways
        ? `Please let us know whether you accept the offer: ${ways}.`
        : 'Please let us know whether you accept the offer.',
      'Once you accept, we will tell you which documents to bring or send for the checks.',
    ],
  );
}

/** Check types (CandidateCheckType) the checks email can list, in the order they are shown. */
export type ChecksEmailItem =
  | 'PROOF_OF_ID'
  | 'RIGHT_TO_WORK'
  | 'DBS'
  | 'REFERENCES'
  | 'HEALTH_DECLARATION'
  | 'OVERSEAS_POLICE_CHECK'
  | 'DRIVING'
  | 'QUALIFICATIONS';

export type ChecksEmailInput = CandidateEmailBase & {
  startDate: Date | null;
  /** The checks this candidate needs (QUALIFICATIONS is asked for "if you have any"). */
  items: ChecksEmailItem[];
  /** Names of the referees given when applying (empty: ask for two). */
  refereeNames: string[];
};

function checksLine(item: ChecksEmailItem, refereeNames: string[]): string {
  switch (item) {
    case 'PROOF_OF_ID':
      return 'Proof of identity: your passport or photo driving licence.';
    case 'RIGHT_TO_WORK':
      return 'Right to work in the UK: your passport, or a share code from GOV.UK if you have a digital immigration status.';
    case 'DBS':
      return 'Enhanced DBS check: we will help you apply. If you are on the DBS Update Service, send us your certificate number.';
    case 'REFERENCES':
      return refereeNames.length >= 2
        ? `References: we will now contact the referees you gave us (${refereeNames.join(' and ')}). Please let them know to expect our request.`
        : 'References: the names, email addresses and phone numbers of two referees, including your most recent employer.';
    case 'HEALTH_DECLARATION':
      return 'Health declaration: we will send you a short form to complete.';
    case 'OVERSEAS_POLICE_CHECK':
      return 'Overseas police check: a police certificate from each country you lived in for 6 months or more in the last 5 years.';
    case 'DRIVING':
      return 'Driving: your full driving licence and proof of business use car insurance.';
    case 'QUALIFICATIONS':
      return 'Qualifications: copies of any care qualifications or training certificates you have.';
  }
}

/** Sent when the candidate accepts the conditional offer: what we need for the pre-employment checks. */
export function buildChecksEmail(i: ChecksEmailInput): Email {
  const ways = contactWays(i);
  return render(
    i,
    `Next steps: your pre-employment checks — ${i.jobTitle}`,
    [
      `Thank you for accepting our offer for the role of ${i.jobTitle} with ${i.organisation}. We are delighted you are joining us.`,
      'Before you can start, we need to complete your pre-employment checks. This is what we need from you:',
    ],
    [],
    [
      ...i.items.map((item, n) => `${n + 1}. ${checksLine(item, i.refereeNames)}`),
      ...(i.startDate
        ? [`Your proposed start date is ${formatOfferDate(i.startDate)}. You can start once all the checks are complete.`]
        : ['We will confirm your start date once all the checks are complete.']),
      ways
        ? `Please send your documents or bring them in as soon as you can. If you have any questions, please ${ways}.`
        : 'Please send your documents or bring them in as soon as you can.',
    ],
  );
}

export type WelcomeEmailInput = CandidateEmailBase & {
  startDate: Date | null;
  hoursPerWeek: string | null;
  /** Optional message from staff, e.g. where to go on the first day. */
  message: string | null;
};

/** Sent when the candidate is cleared to start: every pre-employment check is satisfactory. */
export function buildWelcomeEmail(i: WelcomeEmailInput): Email {
  const details: [string, string][] = [
    ['Role', i.jobTitle],
    ...(i.startDate ? ([['Start date', formatOfferDate(i.startDate)]] as [string, string][]) : []),
    ...(i.hoursPerWeek?.trim() ? ([['Hours per week', i.hoursPerWeek.trim()]] as [string, string][]) : []),
  ];
  const message = (i.message ?? '')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const ways = contactWays(i);
  return render(
    i,
    `Welcome to ${i.organisation} — you are cleared to start`,
    [
      `Good news: your pre-employment checks are complete and you are cleared to start as ${i.jobTitle} with ${i.organisation}.`,
      'Welcome to the team!',
    ],
    details,
    [
      ...(message.length ? message : ['We will be in touch before your first day about where to go, your induction and your training.']),
      ...(i.startDate ? [] : ['We will be in touch to confirm your start date.']),
      ...(ways ? [`If you have any questions before you start, please ${ways}.`] : []),
      'We look forward to working with you.',
    ],
  );
}

export type RefereeRequestEmailInput =CandidateEmailBase & {
  refereeName: string;
  candidateFullName: string;
  /** How the candidate said the referee knows them, e.g. "Line manager". */
  relationship: string | null;
};

/** Asks a referee for a reference (sent by staff from the Reference 1 / 2 check). */
export function buildRefereeRequestEmail(i: RefereeRequestEmailInput): Email {
  const questions = [
    'How do you know the candidate, and for how long?',
    'If you employed them: their job title, start and end dates, and why they left.',
    'How would you describe their reliability, attendance and timekeeping?',
    'How would you describe their honesty, character and the way they treat other people?',
    'Do you know of any reason, including disciplinary action, safeguarding concerns or conduct issues, why they should not work with vulnerable adults or children?',
    'If you employed them: would you employ them again?',
    'Is there anything else you would like to tell us?',
  ];
  const sendTo = i.organisationEmail ? `reply to this email or send it to ${i.organisationEmail}` : 'reply to this email';
  return render(
    { ...i, candidateFirstName: i.refereeName },
    `Reference request for ${i.candidateFullName} — ${i.organisation}`,
    [
      `${i.candidateFullName} has been offered the role of ${i.jobTitle} with ${i.organisation}, subject to pre-employment checks, and has given your name as a referee. They have agreed to us contacting you.`,
      'As a care provider, we must have satisfactory references before anyone starts working with the people we support. We would be grateful if you could answer the questions below.',
    ],
    [
      ['Candidate', i.candidateFullName],
      ['Role', i.jobTitle],
      ...(i.relationship ? ([['They told us you are their', i.relationship]] as [string, string][]) : []),
    ],
    [
      ...questions.map((q, n) => `${n + 1}. ${q}`),
      `Please ${sendTo} with your answers, your name, job title and organisation. Your reference is kept confidential and used only for this recruitment.`,
      ...(i.organisationPhone ? [`If you would rather talk to us, please call ${i.organisationPhone}.`] : []),
      'Thank you for your help.',
    ],
  );
}

export function buildRejectionEmail(i: RejectionEmailInput): Email {
  const intro =
    i.point === 'OFFER'
      ? [
          `We are writing about the conditional offer we made you for ${i.jobTitle} with ${i.organisation}.`,
          'We are sorry to tell you that we are unable to continue with the offer, and we have closed your application.',
        ]
      : i.point === 'INTERVIEW'
        ? [
            `Thank you for taking the time to attend an interview for ${i.jobTitle} with ${i.organisation}.`,
            'After careful thought, we are sorry to tell you that we will not be offering you the role on this occasion.',
          ]
        : [
            `Thank you for applying for ${i.jobTitle} with ${i.organisation}.`,
            'After careful thought, we are sorry to tell you that we will not be taking your application further on this occasion.',
          ];
  const ways = contactWays(i);
  return render(i, `Your application for ${i.jobTitle}`, intro, [], [
    ...(i.point === 'OFFER' && ways ? [`If you have any questions, please ${ways}.`] : []),
    'We appreciate your interest in working with us and wish you every success. You are welcome to apply for our future vacancies.',
  ]);
}
