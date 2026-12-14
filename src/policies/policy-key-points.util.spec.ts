import { extractKeyPointsFromHtml, normaliseKeyPointsInput, resolveKeyPoints } from './policy-key-points.util';

describe('policy key points', () => {
  const libraryHtml =
    '<h2>Key points for staff</h2><p>In brief &amp; plain.</p><ul><li>Read the <b>care plan</b>.</li><li>Don&#39;t rub skin.</li></ul><h2>1. Purpose</h2><p>Body</p>';

  it('reads the ready-made "Key points for staff" heading', () => {
    expect(extractKeyPointsFromHtml(libraryHtml)).toEqual({
      intro: 'In brief & plain.',
      points: ['Read the care plan.', "Don't rub skin."],
    });
  });

  it('ignores HTML that does not start with the heading', () => {
    expect(extractKeyPointsFromHtml('<p>Intro</p><h2>Key points for staff</h2><ul><li>x</li></ul>')).toBeNull();
    expect(extractKeyPointsFromHtml(null)).toBeNull();
  });

  it('prefers stored key points, and a cleared value has no fallback', () => {
    expect(resolveKeyPoints({ intro: null, points: ['Own point'] }, libraryHtml)).toEqual({ intro: null, points: ['Own point'] });
    expect(resolveKeyPoints({ intro: null, points: [] }, libraryHtml)).toBeNull();
    expect(resolveKeyPoints(null, libraryHtml)?.points).toHaveLength(2);
    expect(resolveKeyPoints(null, '<p>Office policy</p>')).toBeNull();
  });

  it('tidies admin input as plain text and drops empty points', () => {
    expect(normaliseKeyPointsInput({ intro: '  <i>Hi</i> ', points: [' a ', '', '<script>x</script>b'] })).toEqual({
      intro: 'Hi',
      points: ['a', 'xb'],
    });
    expect(normaliseKeyPointsInput({ points: [] })).toEqual({ intro: null, points: [] });
    expect(normaliseKeyPointsInput(null)).toEqual({ intro: null, points: [] });
    expect(() => normaliseKeyPointsInput({ points: 'x' })).toThrow();
  });
});
