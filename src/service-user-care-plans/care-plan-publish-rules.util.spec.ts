import {
  carePlanPublishRefusal,
  countFilledCarePlanFields,
} from './care-plan-publish-rules.util';

describe('B4: care plan publish rules', () => {
  const base = { today: '2026-12-14', filledFields: 0, minFields: 0 };

  it('refuses a next review date of today or earlier', () => {
    expect(
      carePlanPublishRefusal({ ...base, nextReviewDay: '2026-12-14' }),
    ).toMatch(/after today/);
    expect(
      carePlanPublishRefusal({ ...base, nextReviewDay: '2026-11-30' }),
    ).toMatch(/after today/);
    expect(
      carePlanPublishRefusal({ ...base, nextReviewDay: '2026-12-15' }),
    ).toBeNull();
  });

  it('applies the minimum-fields setting only when it is above 0', () => {
    expect(
      carePlanPublishRefusal({
        ...base,
        nextReviewDay: null,
        filledFields: 0,
        minFields: 0,
      }),
    ).toBeNull();
    expect(
      carePlanPublishRefusal({
        ...base,
        nextReviewDay: null,
        filledFields: 2,
        minFields: 5,
      }),
    ).toMatch(
      /2 of the 5 answered fields.*Minimum fields to publish a care plan/,
    );
    expect(
      carePlanPublishRefusal({
        ...base,
        nextReviewDay: null,
        filledFields: 5,
        minFields: 5,
      }),
    ).toBeNull();
  });

  it('counts answered fields, not meta keys or empty answers', () => {
    expect(
      countFilledCarePlanFields({
        a: 'x',
        b: ' ',
        c: [],
        d: ['y'],
        e: false,
        f: null,
        __reviewDate: '2027-01-01',
        g: { h: '' },
      }),
    ).toBe(3);
    expect(countFilledCarePlanFields(null)).toBe(0);
  });
});
