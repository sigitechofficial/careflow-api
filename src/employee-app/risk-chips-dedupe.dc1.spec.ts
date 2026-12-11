import {
  currentCarerRisks,
  onePerRiskType,
} from './employee-app-ia-source.util';

/**
 * DC1: a reassessment that records a risk type again left two OPEN records (the older one waits for
 * the office's decision, by design), and the visit header showed "Pressure ulcer risk" twice.
 */
describe('DC1 carer risk chips', () => {
  const older = {
    id: 'old',
    riskType: 'SKIN_INTEGRITY',
    riskLevel: 'HIGH',
    supersededBySubmissionId: 'sub2',
  };
  const newer = {
    id: 'new',
    riskType: 'SKIN_INTEGRITY',
    riskLevel: 'MEDIUM',
    supersededBySubmissionId: null,
  };
  const falls = {
    id: 'f',
    riskType: 'FALLS',
    riskLevel: 'LOW',
    supersededBySubmissionId: null,
  };
  const lone = {
    id: 'l',
    riskType: 'LONE_WORKER',
    riskLevel: 'MEDIUM',
    supersededBySubmissionId: null,
  };

  it('a reassessment that repeats a risk type shows the current record only', () => {
    expect(
      currentCarerRisks([lone, older, falls, newer]).map((r) => r.id),
    ).toEqual(['l', 'f', 'new']);
  });

  it('a superseded record still shows when no current record of its type exists', () => {
    expect(currentCarerRisks([older, falls]).map((r) => r.id)).toEqual([
      'old',
      'f',
    ]);
  });

  it('one chip per risk type, keeping the highest level (two questions raising the same type)', () => {
    const q1 = {
      id: 'q1',
      riskType: 'SKIN_INTEGRITY',
      riskLevel: 'LOW',
      supersededBySubmissionId: null,
    };
    const q2 = {
      id: 'q2',
      riskType: 'SKIN_INTEGRITY',
      riskLevel: 'HIGH',
      supersededBySubmissionId: null,
    };
    const chips = onePerRiskType(currentCarerRisks([lone, q1, falls, q2]));
    expect(chips.map((r) => `${r.riskType}:${r.riskLevel}`)).toEqual([
      'LONE_WORKER:MEDIUM',
      'SKIN_INTEGRITY:HIGH',
      'FALLS:LOW',
    ]);
  });
});
