import PDFDocument from 'pdfkit';
import { pdfText } from '../cqc-evidence/cqc-evidence-export.util';
import type {
  CqcRating,
  InspectionResult,
} from './cqc-mock-inspection-scoring.util';

/** What the report needs: the inspection as the viewer sees it (detail()), plus who made the report. */
export type MockInspectionReport = {
  organisationName: string;
  generatedAt: Date;
  generatedBy: string;
  title: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  serviceName: string;
  /** The ready-made inspection it was started from; null = every quality statement. */
  templateTitle: string | null;
  frameworkTitle: string;
  frameworkVersion: number;
  leadReviewer: string | null;
  startedAt: Date;
  /** The period it looks at (YYYY-MM-DD); null = all current evidence. */
  period?: { from: string; to: string } | null;
  completedAt: Date | null;
  scale: { score: number; label: string }[];
  result: InspectionResult | null;
  keyQuestions: {
    code: string;
    title: string;
    statements: {
      id: string;
      title: string;
      score: number | null;
      strengths: string | null;
      concerns: string | null;
      notes: string | null;
      gap: boolean;
      evidence: { title: string; sourceType: string }[];
      hiddenEvidenceCount: number;
      /** What the ready-made inspection asks to focus on. */
      focus?: string | null;
      /** The questions to check, by part (Look at, Ask people we support, Ask staff). */
      guidance?: {
        questions?: string[];
        lookAt?: string[];
        askPeople?: string[];
        askStaff?: string[];
      } | null;
      /** The answers given (matched to the questions by part and text). */
      checks?: {
        part: string;
        text: string;
        answer: 'MET' | 'PARTIALLY_MET' | 'NOT_MET';
        note: string | null;
      }[];
      /** The organisation's adopted policies behind the statement (ready-made ones not adopted are left out). */
      policies?: ReportPolicy[];
      /** The adopted surveys that gather evidence for the statement, with the times each was sent. */
      surveys?: ReportSurvey[];
      /** How many other ready-made surveys fit the statement but are not adopted. */
      otherSurveys?: number;
    }[];
  }[];
  actions: {
    statementId: string | null;
    title: string;
    detail: string | null;
    owner: string | null;
    /** Names of the staff members the action is assigned to ("Assign to"). */
    /** The staff it is assigned to, and whether each has marked it done on My CQC actions. */
    assignedTo?: { name: string; done: boolean }[];
    /**
     * What each staff member wrote when they marked it done, in the order they did. recordedBy is the
     * office user who marked it done for them (null when they did it themselves).
     */
    completions?: {
      name: string;
      note: string;
      date?: Date | null;
      recordedBy?: string | null;
    }[];
    /** Why the office marked done an action with no staff assigned, and who did. */
    doneNote?: string | null;
    doneBy?: string | null;
    dueAt: Date | null;
    status: 'OPEN' | 'DONE';
    completedAt: Date | null;
  }[];
};

export const RATING_LABELS: Record<CqcRating, string> = {
  OUTSTANDING: 'Outstanding',
  GOOD: 'Good',
  REQUIRES_IMPROVEMENT: 'Requires improvement',
  INADEQUATE: 'Inadequate',
};

const STATUS_LABELS = {
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
} as const;

// Palette: one brand colour, slate greys, and the rating colours.
const C = {
  brand: '#0b5d3b',
  brandSoft: '#e9f4ee',
  brandText: '#cfe6da',
  ink: '#0f172a',
  body: '#334155',
  muted: '#64748b',
  line: '#e2e8f0',
  soft: '#f8fafc',
  track: '#e2e8f0',
  amber: '#b45309',
  amberSoft: '#fff7ed',
  amberLine: '#f59e0b',
  white: '#ffffff',
};

const RATING_COLOURS: Record<CqcRating, string> = {
  OUTSTANDING: '#047857',
  GOOD: '#16a34a',
  REQUIRES_IMPROVEMENT: '#d97706',
  INADEQUATE: '#dc2626',
};

/** Score chips: 1 red, 2 amber, 3 green, 4 deep green. */
const SCORE_COLOURS: Record<number, string> = {
  1: '#dc2626',
  2: '#d97706',
  3: '#16a34a',
  4: '#047857',
};

/** The parts of a statement's questions, in screen order. */
export const QUESTION_PARTS = [
  { key: 'questions', label: 'Assessment questions' },
  { key: 'lookAt', label: 'Look at' },
  { key: 'askPeople', label: 'Ask people we support' },
  { key: 'askStaff', label: 'Ask staff' },
] as const;

export const ANSWER_LABELS = {
  MET: 'Met',
  PARTIALLY_MET: 'Partially met',
  NOT_MET: 'Not met',
} as const;

const ANSWER_COLOURS = {
  MET: '#15803d',
  PARTIALLY_MET: '#b45309',
  NOT_MET: '#b91c1c',
} as const;

/** Light fills for the answer cell, so the answers stand out down the table. */
const ANSWER_FILLS = {
  MET: '#ecfdf3',
  PARTIALLY_MET: '#fff7ed',
  NOT_MET: '#fef2f2',
} as const;

type ReportStatement =
  MockInspectionReport['keyQuestions'][number]['statements'][number];

/** Each part's questions with the answer given (null = not answered), leaving out empty parts. */
export function questionsWithAnswers(s: ReportStatement) {
  const answers = new Map(
    (s.checks ?? []).map((c) => [`${c.part}\u0000${c.text}`, c] as const),
  );
  return QUESTION_PARTS.flatMap((p) => {
    const questions = s.guidance?.[p.key] ?? [];
    if (!questions.length) return [];
    return [
      {
        label: p.label,
        questions: questions.map((text) => {
          const a = answers.get(`${p.key}\u0000${text}`);
          return {
            text,
            answer: a?.answer ?? null,
            note: a?.note?.trim() || null,
          };
        }),
      },
    ];
  });
}

/** "4 met, 1 partially met, 0 not met" (and how many are not answered yet). */
export function answerTally(
  parts: ReturnType<typeof questionsWithAnswers>,
): string {
  const all = parts.flatMap((p) => p.questions);
  const n = (a: string | null) => all.filter((q) => q.answer === a).length;
  const open = n(null);
  return `${n('MET')} met, ${n('PARTIALLY_MET')} partially met, ${n('NOT_MET')} not met${open ? `, ${open} not answered` : ''}`;
}

const ukDate = (d: Date | null | undefined) =>
  d
    ? new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'Europe/London',
      }).format(d)
    : '';

/** File name: mock-cqc-inspection-<title>-<yyyy-mm-dd>.pdf (letters, digits and dashes only). */
export function reportFileName(title: string, at: Date): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `mock-cqc-inspection-${slug || 'report'}-${at.toISOString().slice(0, 10)}.pdf`;
}

/** One line per key question: "Safe: Good (71.9%, 8/8 scored)". */
export function keyQuestionLine(
  title: string,
  k: InspectionResult['keyQuestions'][number] | undefined,
): string {
  if (!k || k.rating === null) return `${title}: not scored yet`;
  const parts = [
    `${k.percent}%`,
    `${k.scoredCount}/${k.statementCount} scored`,
  ];
  const limited = k.limitedFrom
    ? `; limited from ${RATING_LABELS[k.limitedFrom]} by a low score`
    : '';
  return `${title}: ${RATING_LABELS[k.rating]} (${parts.join(', ')}${limited})`;
}

/** An adopted policy behind a statement (the organisation's own copy). */
export type ReportPolicy = {
  reference: string;
  title: string;
  /** The copy's PolicyStatus. */
  status: string;
  /** "v1.2": the version in use (or the latest draft). */
  version: string | null;
  /** When the version in use is due for review. */
  reviewDate: Date | null;
};

/** One time an adopted survey was sent, and what came back (totals only). */
export type ReportSurveyRun = {
  start: Date | null;
  end: Date | null;
  /** Null when not known (e.g. not shown to this user). */
  responses: number | null;
  /** "83% positive", "Fewer than 5 responses, no result shown", "Still open"... */
  result: string;
};

/** An adopted survey behind a statement, with the times it was sent. */
export type ReportSurvey = {
  reference: string | null;
  title: string;
  /** Who answers it ("staff", "families"). */
  audience: string | null;
  runs: ReportSurveyRun[];
};

/** good = in place, partial = adopted but not in use yet, missing = needs attention, muted = archived. */
export type RelatedTone = 'good' | 'partial' | 'missing' | 'muted';

/** The status shown for an adopted policy: review overdue once a published version is past its review date. */
export function policyStatus(
  p: Pick<ReportPolicy, 'status' | 'reviewDate'>,
  now: Date,
): { label: string; tone: RelatedTone; overdue: boolean } {
  if (p.status === 'SUPERSEDED' || p.status === 'ARCHIVED')
    return { label: 'Archived', tone: 'muted', overdue: false };
  if (p.status !== 'PUBLISHED')
    return { label: 'Adopted, not published', tone: 'partial', overdue: false };
  if (p.reviewDate && p.reviewDate.getTime() < now.getTime())
    return { label: 'Review overdue', tone: 'missing', overdue: true };
  return { label: 'Published', tone: 'good', overdue: false };
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** "Mar 2027". */
export function monthYear(d: Date): string {
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "1 – 30 Oct 2026", "11 Oct – 13 Nov 2026", "From 1 Oct 2026", or "-". */
export function surveyPeriod(start: Date | null, end: Date | null): string {
  const day = (d: Date) => d.getUTCDate();
  const full = (d: Date) => `${day(d)} ${monthYear(d)}`;
  if (!start && !end) return '-';
  if (!start) return `Until ${full(end!)}`;
  if (!end) return `From ${full(start)}`;
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  if (sameYear && start.getUTCMonth() === end.getUTCMonth())
    return `${day(start)} – ${full(end)}`;
  if (sameYear)
    return `${day(start)} ${MONTHS[start.getUTCMonth()]} – ${full(end)}`;
  return `${full(start)} – ${full(end)}`;
}

/** The note under the surveys table on the other ready-made surveys, or null when there are none. */
export function otherSurveysNote(
  others: number,
  adopted: number,
): string | null {
  if (!others) return null;
  const s = others === 1 ? 'survey fits' : 'surveys fit';
  return adopted
    ? `${others} more ready-made ${s} this statement but ${others === 1 ? 'is' : 'are'} not adopted.`
    : `No survey adopted yet: ${others} ready-made ${s} this statement.`;
}

/** Summary of statements with no evidence: named when some are missing, one line when all are. */
export function gapLine(gapTitles: string[], statementCount: number): string {
  if (gapTitles.length === statementCount) {
    return `None of the ${statementCount} statements has current evidence. Add CQC evidence and refresh the inspection.`;
  }
  return `No current evidence for ${gapTitles.length} statement(s): ${gapTitles.join('; ')}.`;
}

/** "3 items", "None", "1 item (1 hidden)". */
export function evidenceLabel(
  s: MockInspectionReport['keyQuestions'][number]['statements'][number],
): string {
  if (s.gap) return 'None';
  const n = s.evidence.length + s.hiddenEvidenceCount;
  return `${n} item${n === 1 ? '' : 's'}${s.hiddenEvidenceCount ? ` (${s.hiddenEvidenceCount} hidden)` : ''}`;
}

export function buildMockInspectionPdf(
  r: MockInspectionReport,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const M = 42;
    const FOOTER = 34;
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: M, bottom: M + FOOTER, left: M, right: M },
      bufferPages: true,
      info: {
        Title: pdfText(`Mock CQC inspection - ${r.title}`),
        Author: pdfText(r.organisationName),
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c as Buffer));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const L = M;
    const W = doc.page.width - 2 * M;
    const R = L + W;
    const bottom = () => doc.page.height - M - FOOTER;
    const scaleLabel = new Map(r.scale.map((s) => [s.score, s.label]));
    const allStatements = r.keyQuestions.flatMap((k) => k.statements);
    const scored = allStatements.filter((s) => s.score !== null).length;
    const kqResult = (code: string) =>
      r.result?.keyQuestions.find((k) => k.keyQuestionCode === code);
    const statementTitle = new Map(
      allStatements.map((s) => [s.id, s.title] as const),
    );

    // ─── Drawing helpers ──────────────────────────────────────────────────
    const font = (bold: boolean, size: number, colour: string) =>
      doc
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(size)
        .fillColor(colour);

    /** Text at a fixed place that never moves the cursor to a new page. */
    const put = (
      s: string,
      x: number,
      y: number,
      opts: PDFKit.Mixins.TextOptions = {},
    ) =>
      doc.text(pdfText(s), x, y, {
        lineBreak: opts.width !== undefined,
        ...opts,
      });

    const pill = (
      label: string,
      x: number,
      y: number,
      fill: string,
      size = 7.5,
      colour = C.white,
    ) => {
      font(true, size, colour);
      const w = doc.widthOfString(pdfText(label)) + 12;
      const h = size + 7;
      doc.roundedRect(x, y, w, h, h / 2).fill(fill);
      font(true, size, colour);
      put(label, x + 6, y + 3.6);
      return w;
    };
    const pillWidth = (label: string, size = 7.5) => {
      font(true, size, C.white);
      return doc.widthOfString(pdfText(label)) + 12;
    };

    const ratingPill = (
      rating: CqcRating | null,
      x: number,
      y: number,
      size = 7.5,
    ) =>
      rating
        ? pill(RATING_LABELS[rating], x, y, RATING_COLOURS[rating], size)
        : pill('Not scored', x, y, C.line, size, C.muted);

    const scoreChip = (score: number | null, x: number, y: number) => {
      const d = 15;
      doc
        .roundedRect(x, y, d, d, 4)
        .fill(score === null ? C.line : (SCORE_COLOURS[score] ?? C.muted));
      font(true, 8, score === null ? C.muted : C.white);
      put(score === null ? '-' : String(score), x, y + 4, {
        width: d,
        align: 'center',
      });
    };

    const bar = (
      x: number,
      y: number,
      w: number,
      percent: number | null,
      colour: string,
    ) => {
      doc.roundedRect(x, y, w, 6, 3).fill(C.track);
      if (percent !== null && percent > 0)
        doc
          .roundedRect(
            x,
            y,
            Math.max(6, (w * Math.min(percent, 100)) / 100),
            6,
            3,
          )
          .fill(colour);
    };

    const rule = () =>
      doc
        .moveTo(L, doc.y)
        .lineTo(R, doc.y)
        .lineWidth(0.8)
        .strokeColor(C.line)
        .stroke();

    /** `need`: room for the title and what must follow it on the same page (e.g. a table header and first row). */
    const sectionTitle = (title: string, subtitle?: string, need = 60) => {
      if (doc.y + need > bottom()) doc.addPage();
      const y = doc.y;
      doc.rect(L, y, 3, subtitle ? 30 : 16).fill(C.brand);
      font(true, 13, C.ink);
      put(title, L + 10, y);
      if (subtitle) {
        font(false, 8.5, C.muted);
        put(subtitle, L + 10, y + 17, { width: W - 10 });
      }
      doc.y = y + (subtitle ? 40 : 26);
    };

    // ─── Cover band ───────────────────────────────────────────────────────
    const bandH = 112;
    doc.rect(0, 0, doc.page.width, bandH).fill(C.brand);
    font(true, 8, C.brandText);
    put(r.organisationName.toUpperCase(), L, 30, {
      characterSpacing: 1.2,
      width: W - 120,
    });
    font(true, 21, C.white);
    put('Mock CQC inspection report', L, 46, { width: W - 120 });
    font(false, 11, C.brandText);
    put(r.title, L, 74, { width: W - 120 });
    const statusLabel = STATUS_LABELS[r.status];
    pill(
      statusLabel,
      R - pillWidth(statusLabel, 8),
      30,
      r.status === 'COMPLETED'
        ? '#16a34a'
        : r.status === 'CANCELLED'
          ? C.muted
          : '#2563eb',
      8,
    );

    // ─── Details grid ─────────────────────────────────────────────────────
    let y = bandH + 22;
    const cells: [string, string][] = [
      ['Service', r.serviceName],
      [
        'Inspection',
        r.templateTitle
          ? `Ready-made: ${r.templateTitle}`
          : 'Full: every quality statement',
      ],
      ['Framework', `${r.frameworkTitle} v${r.frameworkVersion}`],
      ['Lead reviewer', r.leadReviewer ?? '-'],
      [
        'Review period',
        r.period
          ? `${ukDate(new Date(`${r.period.from}T12:00:00.000Z`))} to ${ukDate(new Date(`${r.period.to}T12:00:00.000Z`))}`
          : 'All current evidence',
      ],
      [
        'Dates',
        `Started ${ukDate(r.startedAt)}${r.completedAt ? `, completed ${ukDate(r.completedAt)}` : ''}`,
      ],
      ['Report generated', `${ukDate(r.generatedAt)} by ${r.generatedBy}`],
    ];
    const colW = W / 3;
    const cellH = 42;
    doc.roundedRect(L, y, W, cellH * 2 + 12, 6).fillAndStroke(C.soft, C.line);
    cells.forEach(([label, value], i) => {
      const cx = L + 12 + (i % 3) * colW;
      const cy = y + 10 + Math.floor(i / 3) * cellH;
      font(true, 6.5, C.muted);
      put(label.toUpperCase(), cx, cy, { characterSpacing: 0.6 });
      font(true, 9, C.ink);
      put(value, cx, cy + 10, { width: colW - 20, height: 24, ellipsis: true });
    });
    y += cellH * 2 + 12 + 16;

    // ─── Overall rating ───────────────────────────────────────────────────
    const overall = r.result?.overall ?? null;
    // A focused inspection leaves out a key question: like CQC, no overall rating.
    const focused = r.result?.overallApplies === false;
    const heroH = 70;
    doc
      .roundedRect(L, y, W, heroH, 6)
      .lineWidth(1)
      .strokeColor(C.line)
      .stroke();
    doc
      .roundedRect(L, y, 5, heroH, 2)
      .fill(overall ? RATING_COLOURS[overall] : C.line);
    font(true, 7, C.muted);
    put('OVERALL RATING', L + 18, y + 14, { characterSpacing: 0.8 });
    font(true, 20, overall ? RATING_COLOURS[overall] : C.muted);
    put(
      overall
        ? RATING_LABELS[overall]
        : focused
          ? 'No overall rating'
          : 'Not yet rated',
      L + 18,
      y + 27,
    );
    font(false, 8, C.muted);
    put(
      overall
        ? 'Worked out from the five key question ratings.'
        : focused
          ? 'A focused inspection rates only the key questions it covers.'
          : 'Given when every quality statement has a score.',
      L + 18,
      y + 51,
      { width: W * 0.55 },
    );
    const px = L + W * 0.58;
    const pw = W * 0.42 - 18;
    font(true, 7, C.muted);
    put('STATEMENTS SCORED', px, y + 14, { characterSpacing: 0.8 });
    font(true, 14, C.ink);
    put(`${scored} of ${allStatements.length}`, px, y + 27);
    bar(
      px,
      y + 50,
      pw,
      allStatements.length ? (scored / allStatements.length) * 100 : 0,
      C.brand,
    );
    y += heroH + 22;

    // ─── Key questions ────────────────────────────────────────────────────
    doc.y = y;
    sectionTitle('Key questions');
    y = doc.y;
    const kqCols = {
      title: L + 10,
      rating: L + 150,
      bar: L + 290,
      pct: L + 290 + 130 + 8,
      count: R - 60,
    };
    doc.rect(L, y, W, 20).fill(C.soft);
    font(true, 7, C.muted);
    put('KEY QUESTION', kqCols.title, y + 7, { characterSpacing: 0.6 });
    put('RATING', kqCols.rating, y + 7, { characterSpacing: 0.6 });
    put('SCORE', kqCols.bar, y + 7, { characterSpacing: 0.6 });
    put('SCORED', kqCols.count, y + 7, {
      characterSpacing: 0.6,
      width: 50,
      align: 'right',
    });
    y += 20;
    const limited: string[] = [];
    for (const k of r.keyQuestions) {
      const res = kqResult(k.code);
      const rowH = 28;
      font(true, 10, C.ink);
      put(k.title, kqCols.title, y + 9);
      const pw2 = ratingPill(res?.rating ?? null, kqCols.rating, y + 7);
      if (res?.limitedFrom) {
        limited.push(
          `${k.title} would be ${RATING_LABELS[res.limitedFrom]} on its percentage, but a low statement score limits it.`,
        );
        font(true, 9, C.amber);
        put('*', kqCols.rating + pw2 + 3, y + 7);
      }
      bar(
        kqCols.bar,
        y + 11,
        130,
        res?.percent ?? null,
        res?.rating ? RATING_COLOURS[res.rating] : C.track,
      );
      font(true, 9, res?.percent != null ? C.ink : C.muted);
      put(res?.percent != null ? `${res.percent}%` : '-', kqCols.pct, y + 9);
      font(false, 9, C.body);
      const total = k.statements.length;
      const done = k.statements.filter((s) => s.score !== null).length;
      put(`${done} / ${total}`, kqCols.count, y + 9, {
        width: 50,
        align: 'right',
      });
      doc
        .moveTo(L, y + rowH)
        .lineTo(R, y + rowH)
        .lineWidth(0.5)
        .strokeColor(C.line)
        .stroke();
      y += rowH;
    }
    if (limited.length) {
      y += 6;
      font(false, 7.5, C.amber);
      for (const note of limited) {
        put(`* ${note}`, L, y, { width: W });
        y += doc.heightOfString(pdfText(`* ${note}`), { width: W }) + 2;
      }
    }
    y += 16;

    // ─── Evidence gaps callout ────────────────────────────────────────────
    const gaps = allStatements.filter((s) => s.gap);
    if (gaps.length) {
      const msg = pdfText(
        gapLine(
          gaps.map((g) => g.title),
          allStatements.length,
        ),
      );
      font(false, 8.5, C.body);
      const h = doc.heightOfString(msg, { width: W - 30 }) + 30;
      if (y + h > bottom()) {
        doc.addPage();
        y = doc.y;
      }
      doc.roundedRect(L, y, W, h, 6).fill(C.amberSoft);
      doc.rect(L, y, 4, h).fill(C.amberLine);
      font(true, 9, C.amber);
      put('Evidence gaps', L + 16, y + 9);
      font(false, 8.5, C.body);
      put(msg, L + 16, y + 21, { width: W - 30 });
      y += h + 16;
    }

    // ─── Scale legend ─────────────────────────────────────────────────────
    if (y + 30 > bottom()) {
      doc.addPage();
      y = doc.y;
    }
    font(true, 7, C.muted);
    put('SCORING SCALE', L, y + 4, { characterSpacing: 0.6 });
    let lx = L + 80;
    for (const s of r.scale) {
      scoreChip(s.score, lx, y);
      font(false, 8, C.body);
      put(s.label, lx + 20, y + 4);
      lx += 20 + doc.widthOfString(pdfText(s.label)) + 16;
    }
    y += 26;
    font(false, 7.5, C.muted);
    put(
      "This is the service's own practice inspection, not a rating by the Care Quality Commission. Scoring follows CQC's published method as summarised by secondary sources and should be checked against the CQC website.",
      L,
      y,
      { width: W },
    );

    // ─── Questions and answers, by key question ──────────────────────────
    doc.addPage();
    sectionTitle(
      'Questions and answers',
      'Every quality statement with its score, each question that was checked and the answer given.',
    );

    /** Height of wrapped text. */
    const textH = (s: string, bold: boolean, size: number, width: number) => {
      font(bold, size, C.ink);
      return doc.heightOfString(pdfText(s), { width, lineGap: 1 });
    };
    const kqHeader = (
      k: MockInspectionReport['keyQuestions'][number],
      cont = false,
    ) => {
      const hy = doc.y;
      const res = kqResult(k.code);
      doc.roundedRect(L, hy, W, 26, 4).fill(C.brandSoft);
      doc.rect(L, hy, 3, 26).fill(C.brand);
      font(true, 11, C.ink);
      put(cont ? `${k.title} (continued)` : k.title, L + 12, hy + 8);
      let rx = R - 10;
      if (res?.percent != null) {
        font(true, 9, C.body);
        const t = `${res.percent}%`;
        rx -= doc.widthOfString(t);
        put(t, rx, hy + 9);
        rx -= 8;
      }
      const label = res?.rating ? RATING_LABELS[res.rating] : 'Not scored';
      rx -= pillWidth(label);
      ratingPill(res?.rating ?? null, rx, hy + 6);
      doc.y = hy + 34;
    };
    let currentKq: MockInspectionReport['keyQuestions'][number] | null = null;
    let currentStatement: string | null = null;
    let inTable = false;
    // Question table columns: No. | Question | Answer | Note.
    const tc = { no: L, q: L + 26, ans: L + 262, note: L + 340 };
    const cellPad = 5;
    const qW = tc.ans - tc.q - 2 * cellPad;
    const noteW = R - tc.note - 2 * cellPad;
    /** Column lines and the bottom line of one table row. */
    const rowLines = (y: number, h: number, full = true) => {
      doc.lineWidth(0.5).strokeColor(C.line);
      doc
        .moveTo(L, y)
        .lineTo(L, y + h)
        .stroke();
      doc
        .moveTo(R, y)
        .lineTo(R, y + h)
        .stroke();
      if (full)
        for (const x of [tc.q, tc.ans, tc.note])
          doc
            .moveTo(x, y)
            .lineTo(x, y + h)
            .stroke();
      doc
        .moveTo(L, y + h)
        .lineTo(R, y + h)
        .stroke();
    };
    const questionTableHead = () => {
      const y = doc.y;
      doc.rect(L, y, W, 18).fill(C.soft);
      doc.lineWidth(0.5).strokeColor(C.line).moveTo(L, y).lineTo(R, y).stroke();
      font(true, 7, C.muted);
      put('NO.', tc.no + cellPad, y + 6, { characterSpacing: 0.5 });
      put('QUESTION', tc.q + cellPad, y + 6, { characterSpacing: 0.5 });
      put('ANSWER', tc.ans + cellPad, y + 6, { characterSpacing: 0.5 });
      put('NOTE (WHAT WAS FOUND)', tc.note + cellPad, y + 6, {
        characterSpacing: 0.5,
      });
      rowLines(y, 18);
      doc.y = y + 18;
    };
    /** Room for `h` on this page, else a new page that starts with the key question (and statement, and table head) again. */
    const room = (h: number) => {
      if (doc.y + h <= bottom()) return;
      doc.addPage();
      if (currentKq) kqHeader(currentKq, true);
      if (currentStatement) {
        font(true, 10.5, C.ink);
        put(`${currentStatement} (continued)`, L, doc.y, { width: W });
        doc.y += 18;
      }
      if (inTable) questionTableHead();
    };
    const TONE_TEXT: Record<RelatedTone, string> = {
      good: '#15803d',
      partial: C.amber,
      missing: '#b91c1c',
      muted: C.muted,
    };
    const TONE_FILL: Record<RelatedTone, string> = {
      good: '#dcfce7',
      partial: '#ffedd5',
      missing: '#fee2e2',
      muted: '#f1f5f9',
    };
    type Cell = {
      text: string;
      colour?: string;
      bold?: boolean;
      /** A smaller grey second line (e.g. reference and audience). */
      sub?: string;
      /** Drawn as a coloured status pill. */
      tone?: RelatedTone;
    };
    /** A small table: a grey header row, then rows that grow to fit their text; the header repeats after a page break. */
    const smallTable = (
      cols: { label: string; w: number }[],
      rows: Cell[][],
    ) => {
      const pad = 5;
      const xs: number[] = [];
      let x = L;
      for (const c of cols) {
        xs.push(x);
        x += c.w * W;
      }
      const widths = cols.map((c) => c.w * W - 2 * pad);
      const lines = (y: number, h: number) => {
        doc.lineWidth(0.5).strokeColor(C.line);
        for (const lx of [...xs, R])
          doc
            .moveTo(lx, y)
            .lineTo(lx, y + h)
            .stroke();
        doc
          .moveTo(L, y + h)
          .lineTo(R, y + h)
          .stroke();
      };
      const head = () => {
        const y = doc.y;
        doc.rect(L, y, W, 18).fill(C.soft);
        doc
          .lineWidth(0.5)
          .strokeColor(C.line)
          .moveTo(L, y)
          .lineTo(R, y)
          .stroke();
        font(true, 7, C.muted);
        cols.forEach((c, i) =>
          put(c.label.toUpperCase(), xs[i] + pad, y + 6, {
            characterSpacing: 0.5,
          }),
        );
        lines(y, 18);
        doc.y = y + 18;
      };
      const cellH = (c: Cell, w: number) => {
        if (c.tone) {
          font(true, 7.5, C.white);
          return doc.widthOfString(pdfText(c.text)) + 12 > w
            ? textH(c.text, true, 7.5, w - 12) + 7
            : 14.5;
        }
        return (
          textH(c.text, !!c.bold, 8.5, w) +
          (c.sub ? textH(c.sub, false, 7.5, w) + 2 : 0)
        );
      };
      room(18 + 26);
      head();
      for (const row of rows) {
        const h =
          Math.max(...row.map((c, i) => cellH(c, widths[i])), 10) + 2 * pad;
        if (doc.y + h > bottom()) {
          room(h + 18);
          head();
        }
        const ry = doc.y;
        row.forEach((c, i) => {
          const cx = xs[i] + pad;
          if (c.tone) {
            font(true, 7.5, TONE_TEXT[c.tone]);
            const tw = doc.widthOfString(pdfText(c.text)) + 12;
            if (tw <= widths[i]) {
              doc
                .roundedRect(cx, ry + pad - 2, tw, 14.5, 7.25)
                .fill(TONE_FILL[c.tone]);
              font(true, 7.5, TONE_TEXT[c.tone]);
              put(c.text, cx + 6, ry + pad + 1.6);
            } else {
              const th = textH(c.text, true, 7.5, widths[i] - 12) + 7;
              doc
                .roundedRect(cx, ry + pad - 2, widths[i], th, 6)
                .fill(TONE_FILL[c.tone]);
              font(true, 7.5, TONE_TEXT[c.tone]);
              put(c.text, cx + 6, ry + pad + 1.6, { width: widths[i] - 12 });
            }
            return;
          }
          font(!!c.bold, 8.5, c.colour ?? C.ink);
          put(c.text, cx, ry + pad, { width: widths[i], lineGap: 1 });
          if (c.sub) {
            const th = textH(c.text, !!c.bold, 8.5, widths[i]);
            font(false, 7.5, C.muted);
            put(c.sub, cx, ry + pad + th + 2, { width: widths[i] });
          }
        });
        lines(ry, h);
        doc.y = ry + h;
      }
    };
    /** "POLICIES BEHIND THIS STATEMENT · as at 30 Nov 2026" */
    const relatedHeading = (title: string) => {
      room(20 + 18 + 26);
      doc.y += 10;
      font(true, 8, C.brand);
      doc.text(pdfText(title.toUpperCase()), L, doc.y, {
        continued: true,
        characterSpacing: 0.5,
      });
      font(false, 8, C.muted);
      doc.text(pdfText(`  ·  as at ${ukDay(r.generatedAt)}`), {
        characterSpacing: 0,
      });
      doc.y += 4;
    };
    const ukDay = (d: Date) => `${d.getUTCDate()} ${monthYear(d)}`;
    const relatedFor = (
      s: MockInspectionReport['keyQuestions'][number]['statements'][number],
    ) => {
      const policies = s.policies ?? [];
      if (policies.length) {
        relatedHeading('Policies behind this statement');
        smallTable(
          [
            { label: 'Reference', w: 0.15 },
            { label: 'Policy', w: 0.4 },
            { label: 'Version', w: 0.1 },
            { label: 'Review by', w: 0.14 },
            { label: 'Status', w: 0.21 },
          ],
          policies.map((p) => {
            const st = policyStatus(p, r.generatedAt);
            return [
              { text: p.reference },
              { text: p.title },
              { text: p.version ?? '-' },
              {
                text: p.reviewDate ? monthYear(p.reviewDate) : '-',
                colour: st.overdue ? TONE_TEXT.missing : undefined,
              },
              { text: st.label, tone: st.tone },
            ];
          }),
        );
      }
      const surveys = s.surveys ?? [];
      const note = otherSurveysNote(s.otherSurveys ?? 0, surveys.length);
      if (surveys.length) {
        relatedHeading('Surveys behind this statement');
        smallTable(
          [
            { label: 'Survey', w: 0.36 },
            { label: 'Period', w: 0.22 },
            { label: 'Responses', w: 0.13 },
            { label: 'Result', w: 0.29 },
          ],
          surveys.flatMap((v) => {
            const sub =
              [v.reference, v.audience].filter(Boolean).join(' · ') ||
              undefined;
            if (!v.runs.length)
              return [
                [
                  { text: v.title, sub },
                  { text: 'Not sent yet', colour: C.muted },
                  { text: '-' },
                  { text: 'Adopted, not sent yet', colour: C.muted },
                ],
              ];
            return v.runs.map((run, i) => [
              i === 0 ? { text: v.title, sub } : { text: '' },
              { text: surveyPeriod(run.start, run.end) },
              { text: run.responses === null ? '-' : String(run.responses) },
              {
                text: run.result,
                colour: /^\d+% /.test(run.result) ? C.ink : C.muted,
              },
            ]);
          }),
        );
      } else if (note) {
        relatedHeading('Surveys behind this statement');
      }
      if (note) {
        const h = textH(note, false, 8, W);
        room(h + 6);
        const ny = doc.y + 4;
        font(false, 8, C.muted);
        put(note, L, ny, { width: W });
        doc.y = ny + h + 2;
      }
    };
    const topScore = r.scale.length ? r.scale[r.scale.length - 1].score : 4;

    for (const k of r.keyQuestions) {
      currentKq = null;
      if (doc.y + 120 > bottom()) doc.addPage();
      else doc.y += 4;
      currentKq = k;
      kqHeader(k);
      for (const s of k.statements) {
        const parts = questionsWithAnswers(s);
        // Statement title with its score.
        const titleH = textH(s.title, true, 10.5, W - 150);
        currentStatement = null;
        // Keep the title with its focus line and the start of its table.
        room(titleH + 40 + (s.focus ? 24 : 0) + (parts.length ? 70 : 0));
        currentStatement = s.title;
        const sy = doc.y;
        font(true, 10.5, C.ink);
        put(s.title, L, sy, { width: W - 150, lineGap: 1 });
        scoreChip(s.score, R - 140, sy - 2);
        font(false, 8.5, s.score === null ? C.muted : C.body);
        put(
          s.score === null
            ? 'Not scored'
            : `${s.score} of ${topScore}: ${scaleLabel.get(s.score) ?? ''}`,
          R - 120,
          sy + 1.5,
          { width: 120, height: 11, ellipsis: true },
        );
        doc.y = sy + Math.max(titleH, 14) + 3;
        const meta = [
          parts.length ? answerTally(parts) : '',
          `Evidence: ${evidenceLabel(s).toLowerCase()}`,
        ]
          .filter(Boolean)
          .join('  ·  ');
        font(false, 8, s.gap ? C.amber : C.muted);
        put(meta, L, doc.y, { width: W });
        doc.y += 13;
        if (s.focus) {
          const t = `Focus: ${s.focus}`;
          const h = textH(t, false, 8.5, W);
          room(h + 4);
          font(false, 8.5, C.body);
          put(t, L, doc.y, { width: W, lineGap: 1 });
          doc.y += h + 4;
        }

        // The questions as a table: one row per question, a shaded row for each part.
        if (parts.length) {
          room(18 + 16 + 24);
          questionTableHead();
          inTable = true;
          let n = 0;
          for (const part of parts) {
            room(16 + 24);
            const py = doc.y;
            doc.rect(L, py, W, 16).fill(C.brandSoft);
            font(true, 7.5, C.brand);
            put(part.label.toUpperCase(), L + cellPad, py + 5, {
              characterSpacing: 0.6,
            });
            rowLines(py, 16, false);
            doc.y = py + 16;
            for (const q of part.questions) {
              n += 1;
              const qh = textH(q.text, false, 8.5, qW);
              const nh = q.note ? textH(q.note, false, 8, noteW) : 0;
              const rowH = Math.max(qh, nh, 10) + 2 * cellPad;
              room(rowH);
              const ry = doc.y;
              if (q.answer)
                doc
                  .rect(tc.ans, ry, tc.note - tc.ans, rowH)
                  .fill(ANSWER_FILLS[q.answer]);
              font(true, 8.5, C.muted);
              put(String(n), tc.no + cellPad, ry + cellPad, {
                width: tc.q - tc.no - 2 * cellPad,
                align: 'center',
              });
              font(false, 8.5, C.ink);
              put(q.text, tc.q + cellPad, ry + cellPad, {
                width: qW,
                lineGap: 1,
              });
              font(true, 8.5, q.answer ? ANSWER_COLOURS[q.answer] : C.muted);
              put(
                q.answer ? ANSWER_LABELS[q.answer] : 'Not answered',
                tc.ans + cellPad,
                ry + cellPad,
                { width: tc.note - tc.ans - 2 * cellPad },
              );
              font(false, 8, q.note ? C.body : C.muted);
              put(q.note ?? '-', tc.note + cellPad, ry + cellPad, {
                width: noteW,
                lineGap: 1,
              });
              rowLines(ry, rowH);
              doc.y = ry + rowH;
            }
          }
          inTable = false;
          doc.y += 8;
        }
        if (!parts.length) {
          room(14);
          font(false, 8.5, C.muted);
          put('No questions set for this statement.', L, doc.y, { width: W });
          doc.y += 13;
        }

        // The reviewer's own notes.
        for (const [label, text] of [
          ['Strengths', s.strengths],
          ['Concerns', s.concerns],
          ['Notes', s.notes],
        ] as const) {
          if (!text) continue;
          const h = textH(`${label}: ${text}`, false, 8.5, W);
          room(h + 3);
          font(true, 8.5, label === 'Concerns' ? C.amber : C.body);
          doc.text(pdfText(`${label}: `), L, doc.y, {
            continued: true,
            width: W,
          });
          font(false, 8.5, C.body);
          doc.text(pdfText(text), { width: W, lineGap: 1 });
          doc.y += 3;
        }

        // The policies and surveys behind the statement, and which have been adopted.
        relatedFor(s);
        doc.y += 6;
        rule();
        doc.y += 10;
        currentStatement = null;
      }
    }
    currentKq = null;

    // ─── Actions ──────────────────────────────────────────────────────────
    doc.y += 18;
    const open = r.actions.filter((a) => a.status === 'OPEN').length;
    sectionTitle(
      'Improvement actions',
      r.actions.length
        ? `${open} open, ${r.actions.length - open} done.`
        : undefined,
      // Title, table header and the first action row stay together.
      r.actions.length ? 120 : 80,
    );
    if (!r.actions.length) {
      const ay = doc.y;
      doc.roundedRect(L, ay, W, 34, 6).fill(C.soft);
      font(false, 9, C.muted);
      put(
        'No actions recorded. Add one for any statement scored 1 or 2.',
        L + 14,
        ay + 12,
      );
      doc.y = ay + 34;
    } else {
      const ac = {
        action: L + 10,
        statement: L + W * 0.48,
        due: L + W - 150,
        status: L + W - 70,
      };
      const actionHeader = () => {
        const hy = doc.y;
        doc.rect(L, hy, W, 18).fill(C.soft);
        font(true, 7, C.muted);
        put('ACTION', ac.action, hy + 6, { characterSpacing: 0.6 });
        put('STATEMENT', ac.statement, hy + 6, { characterSpacing: 0.6 });
        put('DUE', ac.due, hy + 6, { characterSpacing: 0.6 });
        put('STATUS', ac.status, hy + 6, { characterSpacing: 0.6 });
        doc.y = hy + 18;
      };
      actionHeader();
      const aw = ac.statement - ac.action - 12;
      const sw = ac.due - ac.statement - 12;
      for (const a of r.actions) {
        const owner = a.owner ? `Owner: ${a.owner}` : '';
        const team = a.assignedTo ?? [];
        const doneCount = team.filter((t) => t.done).length;
        const assigned = team.length
          ? `Assigned to: ${team.map((t) => (t.done ? `${t.name} (done)` : t.name)).join(', ')}` +
            (a.status === 'OPEN' && team.length > 1
              ? `  ·  ${doneCount} of ${team.length} done`
              : '')
          : '';
        const done = (a.completions ?? [])
          .filter((c) => c.note.trim())
          .map((c) => {
            const on = c.date ? ` on ${ukDate(c.date)}` : '';
            return c.recordedBy
              ? `Marked done by ${c.recordedBy} for ${c.name}${on}: ${c.note.trim()}`
              : `Done by ${c.name}${on}: ${c.note.trim()}`;
          });
        if (a.doneNote?.trim())
          done.push(
            `Marked done${a.doneBy ? ` by ${a.doneBy}` : ''}: ${a.doneNote.trim()}`,
          );
        // Assigned staff and what each did go on their own lines, so they are easy to find.
        const sub = [
          [a.detail, owner].filter(Boolean).join('  ·  '),
          assigned,
          ...done,
        ]
          .filter(Boolean)
          .join('\n');
        font(true, 9, C.ink);
        const th = doc.heightOfString(pdfText(a.title), { width: aw });
        font(false, 8, C.muted);
        const dh = sub
          ? doc.heightOfString(pdfText(sub), { width: aw }) + 2
          : 0;
        const stTitle = a.statementId
          ? (statementTitle.get(a.statementId) ?? 'Quality statement')
          : 'General';
        const sh = doc.heightOfString(pdfText(stTitle), { width: sw });
        const rowH = Math.max(26, th + dh + 14, sh + 14);
        if (doc.y + rowH > bottom()) {
          doc.addPage();
          actionHeader();
        }
        const ry = doc.y;
        font(true, 9, C.ink);
        put(a.title, ac.action, ry + 8, { width: aw });
        if (sub) {
          font(false, 8, C.muted);
          put(sub, ac.action, ry + 10 + th, { width: aw });
        }
        font(false, 8.5, C.body);
        put(stTitle, ac.statement, ry + 8, { width: sw });
        put(a.dueAt ? ukDate(a.dueAt) : '-', ac.due, ry + 8);
        if (a.status === 'DONE') pill('Done', ac.status, ry + 6, '#16a34a');
        else pill('Open', ac.status, ry + 6, '#2563eb');
        doc
          .moveTo(L, ry + rowH)
          .lineTo(R, ry + rowH)
          .lineWidth(0.5)
          .strokeColor(C.line)
          .stroke();
        doc.y = ry + rowH;
      }
    }

    // ─── Footer on every page ─────────────────────────────────────────────
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const keep = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      const fy = doc.page.height - M - 10;
      doc
        .moveTo(L, fy)
        .lineTo(R, fy)
        .lineWidth(0.5)
        .strokeColor(C.line)
        .stroke();
      font(false, 7, C.muted);
      put(
        `${r.organisationName}  ·  Mock CQC inspection: ${r.title}`,
        L,
        fy + 6,
        {
          width: W - 70,
          height: 10,
          ellipsis: true,
        },
      );
      // On its own line so it is never cut off by a long title.
      put(
        'This is an internal practice inspection, not a CQC rating.',
        L,
        fy + 15,
        { width: W - 70, height: 10 },
      );
      put(`Page ${i - range.start + 1} of ${range.count}`, R - 70, fy + 6, {
        width: 70,
        align: 'right',
      });
      doc.page.margins.bottom = keep;
    }
    doc.end();
  });
}
