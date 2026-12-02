import { readFileSync } from 'fs';
import { join } from 'path';
import {
  loadCqcFrameworks,
  statementsOf,
} from '../../prisma/seed-lib/cqc-framework';
import {
  loadMockInspectionLibrary,
  validateMockInspectionLibrary,
  type MockInspectionTemplateFile,
} from '../../prisma/seed-lib/mock-inspection-library';

const v1 = loadCqcFrameworks()[0];
const codes = statementsOf(v1).map((s) => s.code);
const dir = join(
  __dirname,
  '..',
  '..',
  'prisma',
  'seed-data',
  'mock-inspection-library',
);
const read = (f: string): unknown =>
  JSON.parse(readFileSync(join(dir, f), 'utf8'));

describe('ready-made mock inspection library', () => {
  const { library, templates } = loadMockInspectionLibrary(codes);

  it('has the 24 researched templates in four groups', () => {
    expect(templates.map((t) => t.code)).toEqual(
      Array.from(
        { length: 24 },
        (_, i) => `MI-${String(i + 1).padStart(3, '0')}`,
      ),
    );
    expect(library.groups.map((g) => g.code)).toEqual([
      'FULL',
      'FOCUSED',
      'TOPIC',
      'HOME_CARE',
    ]);
    expect(new Set(templates.map((t) => t.group))).toEqual(
      new Set(['FULL', 'FOCUSED', 'TOPIC', 'HOME_CARE']),
    );
  });

  it('the full inspection covers every quality statement, and each one has guidance', () => {
    const full = templates.find((t) => t.code === 'MI-001')!;
    expect(full.statements.map((s) => s.code).sort()).toEqual(
      [...codes].sort(),
    );
    // Two core assessment questions each (68), with evidence examples and sources.
    for (const s of full.statements) {
      expect(s.guidance.questions).toHaveLength(2);
      expect(s.guidance.evidence.length).toBeGreaterThan(0);
      expect(s.guidance.sources.length).toBeGreaterThan(0);
    }
    expect(
      Object.keys(read('statement-guidance.json') as object).sort(),
    ).toEqual([...codes].sort());
  });

  it("joins each statement's guidance and keeps template focus notes", () => {
    const medicines = templates.find((t) => t.code === 'MI-006')!;
    expect(medicines.groupName).toBe('Topic deep dives');
    const staffing = medicines.statements.find(
      (s) => s.code === 'SAFE_STAFFING',
    )!;
    expect(staffing.focus).toMatch(/competency/);
    expect(
      medicines.statements.find((s) => s.code === 'SAFE_MEDICINES')!.focus,
    ).toBeNull();
  });

  it('full and focused inspections reuse the core questions; topic ones ask their own', () => {
    const core = read('statement-guidance.json') as Record<
      string,
      { questions: string[]; inCareFlow: string[] }
    >;
    for (const code of ['MI-001', 'MI-002', 'MI-003', 'MI-004', 'MI-005'])
      for (const s of templates.find((t) => t.code === code)!.statements)
        expect(s.guidance.questions).toEqual(core[s.code].questions);

    const medicines = templates.find((t) => t.code === 'MI-006')!;
    const staffing = medicines.statements.find(
      (s) => s.code === 'SAFE_STAFFING',
    )!;
    expect(staffing.guidance.questions).toEqual([
      'Are carers observed and assessed as competent before giving medicines independently?',
      'Are medicines competencies reviewed at least annually for staff providing medicines support?',
    ]);
    expect(staffing.guidance.questions).not.toEqual(
      core.SAFE_STAFFING.questions,
    );
    // Where to look in CareFlow is still the statement's own.
    expect(staffing.guidance.inCareFlow).toEqual(core.SAFE_STAFFING.inCareFlow);

    // 68 core questions and 198 topic questions in all.
    const topic = templates
      .filter((t) => t.group === 'TOPIC' || t.group === 'HOME_CARE')
      .flatMap((t) => t.statements);
    expect(topic.reduce((n, s) => n + s.guidance.questions.length, 0)).toBe(
      198,
    );
  });

  it('topic inspections suggest their own policies and surveys; full ones the usual ones', () => {
    const core = read('statement-guidance.json') as Record<
      string,
      { policies: string[] }
    >;
    const full = templates.find((t) => t.code === 'MI-001')!;
    for (const s of full.statements) {
      expect(s.guidance.policies).toEqual(core[s.code].policies);
      expect(s.guidance.surveys).toBeUndefined();
    }
    for (const t of templates.filter(
      (x) => x.group === 'TOPIC' || x.group === 'HOME_CARE',
    ))
      for (const s of t.statements) {
        expect(s.guidance.policies.length).toBeGreaterThan(0);
        expect(s.guidance.surveys).toBeDefined();
      }
    const staffing = templates
      .find((t) => t.code === 'MI-006')!
      .statements.find((s) => s.code === 'SAFE_STAFFING')!;
    expect(staffing.guidance.policies).toEqual(['POL-MED-016', 'POL-HR-006']);
    expect(staffing.guidance.surveys).toEqual(['SUR-STF-005', 'SUR-STF-016']);
  });

  it('rejects unknown statements, missing guidance, unknown sources and bad codes', () => {
    const library = read('library.json');
    const guidance = read('statement-guidance.json') as Record<string, unknown>;
    const good = read('MI-006.json') as MockInspectionTemplateFile;
    const withoutIpc = { ...guidance };
    delete withoutIpc.SAFE_IPC;
    const errors = validateMockInspectionLibrary(
      library,
      withoutIpc,
      [
        {
          ...good,
          statements: [
            { code: 'NOT_A_STATEMENT' },
            { code: 'SAFE_IPC' },
            { code: 'SAFE_MEDICINES', questions: [], sources: ['nope'] },
          ],
          sources: ['nope'],
        },
        { ...good, code: 'X-1' },
      ],
      codes,
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        'template MI-006: NOT_A_STATEMENT is not a statement of the framework',
        'template MI-006: SAFE_IPC has no guidance in statement-guidance.json',
        'template MI-006: unknown source nope',
        'template MI-006 SAFE_MEDICINES: questions needs at least one question',
        'template MI-006 SAFE_MEDICINES: unknown source nope',
        'template X-1: code must look like MI-001',
      ]),
    );
  });
});
