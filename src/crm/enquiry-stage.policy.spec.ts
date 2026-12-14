import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { EnquiryStage } from '@prisma/client';
import { decideStageTransition, type EnquiryStageCause } from './enquiry-stage.policy';

const STAGES = Object.values(EnquiryStage);
const OPEN = ['NEW', 'CONTACTED', 'ASSESSMENT', 'OFFER'];
const ORDER: Record<string, number> = { NEW: 0, CONTACTED: 1, ASSESSMENT: 2, OFFER: 3 };
const CAUSES: EnquiryStageCause[] = [
  'MANUAL', 'CONVERSION', 'REOPEN', 'CONTACT_MADE', 'ASSESSMENT_BOOKED', 'ASSESSMENT_STARTED', 'ASSESSMENT_DONE',
  'QUOTE_SENT', 'QUOTE_ACCEPTED', 'QUOTE_DECLINED', 'REFERRAL_DECLINED', 'LEGACY_RECONCILE',
];
const MILESTONES = new Set(['CONTACT_MADE', 'ASSESSMENT_BOOKED', 'ASSESSMENT_STARTED', 'ASSESSMENT_DONE', 'QUOTE_SENT', 'QUOTE_ACCEPTED']);

/** The rule written out independently of the implementation, for every (from, to, cause). */
function expected(from: string, to: string, cause: EnquiryStageCause, canReopen: boolean): 'move' | 'skip' | number {
  const milestone = MILESTONES.has(cause);
  if (from === to) return milestone || cause === 'CONVERSION' ? 'skip' : 400;
  if (from === 'WON') return milestone ? 'skip' : 409;
  if (to === 'WON') return cause !== 'CONVERSION' ? 400 : from === 'LOST' ? 409 : 'move';
  if (from === 'LOST') {
    if (milestone) return 'skip';
    if (cause !== 'REOPEN') return 409;
    if (!canReopen) return 403;
    return OPEN.includes(to) ? 'move' : 400;
  }
  if (cause === 'REOPEN') return 409;
  if (to === 'LOST') return ['MANUAL', 'QUOTE_DECLINED', 'REFERRAL_DECLINED'].includes(cause) ? 'move' : 400;
  if (milestone) return ORDER[to] > ORDER[from] ? 'move' : 'skip';
  return cause === 'MANUAL' || cause === 'LEGACY_RECONCILE' ? 'move' : 400;
}

describe('RP-05 enquiry stage transition table', () => {
  it(`decides every pair of stages for every cause (${STAGES.length * STAGES.length * CAUSES.length * 2} cases)`, () => {
    for (const from of STAGES)
      for (const to of STAGES)
        for (const cause of CAUSES)
          for (const canReopen of [false, true]) {
            const d = decideStageTransition({ from, to, cause, canReopen });
            const got = d.kind === 'refuse' ? d.status : d.kind;
            expect({ from, to, cause, canReopen, got }).toEqual({ from, to, cause, canReopen, got: expected(from, to, cause, canReopen) });
          }
  });

  it('the refusals staff see say what to do instead', () => {
    const won = decideStageTransition({ from: 'OFFER', to: 'WON', cause: 'MANUAL' });
    expect(won).toEqual(expect.objectContaining({ code: 'ENQUIRY_WON_NEEDS_CONVERSION' }));
    expect((won as { message: string }).message).toMatch(/Request conversion/);
    expect(decideStageTransition({ from: 'WON', to: 'LOST', cause: 'MANUAL' })).toEqual(
      expect.objectContaining({ status: 409, code: 'ENQUIRY_WON_TERMINAL', message: expect.stringMatching(/discharge the person/) }),
    );
    expect(decideStageTransition({ from: 'LOST', to: 'NEW', cause: 'MANUAL' })).toEqual(expect.objectContaining({ code: 'ENQUIRY_LOST_REOPEN' }));
  });
});

describe('RP-05 one writer of the stage', () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return files(p);
      return p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
    });
  }

  it('only EnquiryStageService writes stageChangedAt (every stage write sets it), and nothing else sets stage on an enquiry', () => {
    const src = join(__dirname, '..');
    const writers = files(src).filter((f) => {
      const text = readFileSync(f, 'utf8');
      return /stageChangedAt:\s*(new Date|now)/.test(text) || /enquiry\.(update|updateMany|create|upsert)\([\s\S]{0,400}?\bstage:\s*(EnquiryStage\.|dto\.stage|moveTo|'(NEW|CONTACTED|ASSESSMENT|OFFER|WON|LOST)')/.test(text);
    });
    expect(writers.map((f) => f.slice(src.length + 1).replace(/\\/g, '/'))).toEqual(['crm/enquiry-stage.service.ts']);
  });
});
