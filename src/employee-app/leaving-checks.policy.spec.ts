import {
  evaluateLeavingChecks,
  type LeavingCheckRequirement,
  type LeavingCheckRequirements,
  type MissingLeavingChecksPolicy,
} from './leaving-checks.policy';

const all = (r: LeavingCheckRequirement): LeavingCheckRequirements => ({
  personSafeComfortable: r,
  homeSecure: r,
});

function run(
  requirements: LeavingCheckRequirements,
  checks: Record<string, boolean> | undefined,
  opts: {
    notes?: Record<string, string>;
    missingPolicy?: MissingLeavingChecksPolicy;
    careNotDelivered?: boolean;
  } = {},
) {
  return evaluateLeavingChecks({
    requirements,
    checks,
    notes: opts.notes,
    missingPolicy: opts.missingPolicy ?? 'ACCEPT_AND_FLAG',
    careNotDelivered: opts.careNotDelivered ?? false,
  });
}

describe('leaving checks (X18 / D13 / D27)', () => {
  describe('default: required, No allowed with a note', () => {
    const req = all('REQUIRED_NO_WITH_NOTE');

    it('accepts both confirmed, with no concern', () => {
      expect(
        run(req, { personSafeComfortable: true, homeSecure: true }),
      ).toEqual({
        ok: true,
        concerns: [],
        flagMissing: false,
        notes: {},
      });
    });

    it('refuses an unanswered check', () => {
      expect(run(req, { personSafeComfortable: true })).toMatchObject({
        ok: false,
        code: 'LEAVING_CHECK_UNANSWERED',
      });
    });

    it('refuses a No without a note, and accepts it with one as a concern', () => {
      expect(
        run(req, { personSafeComfortable: true, homeSecure: false }),
      ).toMatchObject({
        ok: false,
        code: 'LEAVING_CHECK_NOTE_REQUIRED',
      });
      expect(
        run(
          req,
          { personSafeComfortable: true, homeSecure: false },
          { notes: { homeSecure: '  Back door lock broken, told family  ' } },
        ),
      ).toEqual({
        ok: true,
        concerns: [
          {
            key: 'homeSecure',
            label: 'Home secure',
            note: 'Back door lock broken, told family',
          },
        ],
        flagMissing: false,
        notes: { homeSecure: 'Back door lock broken, told family' },
      });
    });
  });

  it('REQUIRED refuses a No, unless care was not delivered (never stuck at the door)', () => {
    const req = all('REQUIRED');
    const checks = { personSafeComfortable: false, homeSecure: true };
    expect(
      run(req, checks, { notes: { personSafeComfortable: 'x' } }),
    ).toMatchObject({
      ok: false,
      code: 'LEAVING_CHECK_MUST_BE_CONFIRMED',
    });
    expect(
      run(req, checks, {
        notes: { personSafeComfortable: 'Not home' },
        careNotDelivered: true,
      }),
    ).toMatchObject({ ok: true, concerns: [{ key: 'personSafeComfortable' }] });
    expect(run(req, checks, { careNotDelivered: true })).toMatchObject({
      ok: false,
      code: 'LEAVING_CHECK_NOTE_REQUIRED',
    });
  });

  it('OPTIONAL may be skipped; a No still reaches the office without a note', () => {
    const req = all('OPTIONAL');
    expect(run(req, {})).toMatchObject({ ok: true, concerns: [] });
    expect(run(req, { homeSecure: false })).toMatchObject({
      ok: true,
      concerns: [{ key: 'homeSecure', note: '' }],
    });
  });

  it('OFF ignores the answer completely', () => {
    expect(run(all('OFF'), { homeSecure: false })).toMatchObject({
      ok: true,
      concerns: [],
    });
  });

  describe('older app that sends no checks', () => {
    it('follows the office setting when checks are required', () => {
      const req = all('REQUIRED_NO_WITH_NOTE');
      expect(run(req, undefined, { missingPolicy: 'ACCEPT' })).toMatchObject({
        ok: true,
        flagMissing: false,
      });
      expect(run(req, undefined)).toMatchObject({
        ok: true,
        flagMissing: true,
      });
      expect(run(req, undefined, { missingPolicy: 'REJECT' })).toMatchObject({
        ok: false,
        code: 'LEAVING_CHECKS_MISSING',
      });
    });

    it('is never flagged or refused when no check is required', () => {
      expect(
        run(all('OPTIONAL'), undefined, { missingPolicy: 'REJECT' }),
      ).toMatchObject({
        ok: true,
        flagMissing: false,
      });
      expect(
        run(all('OFF'), undefined, { missingPolicy: 'REJECT' }),
      ).toMatchObject({ ok: true });
    });
  });
});
