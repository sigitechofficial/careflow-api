import { BadRequestException } from '@nestjs/common';
import { ScheduledVisitStatus } from '@prisma/client';
import { EmployeeAppVisitsService } from './employee-app-visits.service';

/** X18: how clock-out applies the office's leaving-check policies and alerts the office. */
describe('clock-out leaving checks (X18)', () => {
  type Policy = {
    requirements: { personSafeComfortable: string; homeSecure: string };
    missingPolicy: string;
  };
  function make(
    policy: Policy,
    opts: { requiredCheckNotTicked?: boolean } = {},
  ) {
    const svc = Object.create(
      EmployeeAppVisitsService.prototype,
    ) as EmployeeAppVisitsService & Record<string, unknown>;
    const raise = jest
      .fn()
      .mockResolvedValue({
        officeAlerted: true,
        alertId: 'a1',
        tier: 'URGENT',
        channels: ['board'],
        carerAction: 'CALL_OFFICE',
      });
    svc.carePolicies = {
      leavingCheckPolicy: jest.fn().mockResolvedValue(policy),
    };
    svc.careAlerts = { raise };
    svc.prisma = {
      organisationGeneralSettings: {
        findFirst: jest
          .fn()
          .mockResolvedValue({
            alertRequiredCheckNotTicked: opts.requiredCheckNotTicked ?? true,
          }),
      },
    };
    const call = <T>(name: string, ...args: unknown[]) =>
      (svc[name] as (...a: unknown[]) => Promise<T>).apply(svc, args);
    return { svc, raise, call };
  }
  const ctx = { job: { serviceUserId: 'su1' }, primaryVisit: { id: 'v1' } };
  const strictNote: Policy = {
    requirements: {
      personSafeComfortable: 'REQUIRED_NO_WITH_NOTE',
      homeSecure: 'REQUIRED_NO_WITH_NOTE',
    },
    missingPolicy: 'ACCEPT_AND_FLAG',
  };

  it('refuses a clock-out with a No and no note, with a coded message', async () => {
    const { call } = make(strictNote);
    const err = await call(
      'assertLeavingChecks',
      ctx,
      ScheduledVisitStatus.COMPLETED,
      { leavingSafeChecks: { personSafeComfortable: true, homeSecure: false } },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'LEAVING_CHECK_NOTE_REQUIRED',
    });
  });

  it('does not apply to visits the carer did not attend (missed, needs attention)', async () => {
    const { call } = make(strictNote);
    await expect(
      call('assertLeavingChecks', ctx, ScheduledVisitStatus.MISSED, {}),
    ).resolves.toBeNull();
  });

  it('a No with a note raises an urgent safety alert and tells the carer the office knows', async () => {
    const { call, raise } = make(strictNote);
    const leaving = await call(
      'assertLeavingChecks',
      ctx,
      ScheduledVisitStatus.COMPLETED,
      {
        leavingSafeChecks: { personSafeComfortable: true, homeSecure: false },
        leavingSafeCheckNotes: { homeSecure: 'Key safe broken' },
      },
    );
    const result = await call(
      'raiseLeavingCheckAlerts',
      'e1',
      'job1',
      ctx,
      leaving,
    );
    expect(raise).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'LEAVING_SAFETY_CONCERN',
        scheduledJobId: 'job1',
        serviceUserId: 'su1',
        title: 'Leaving check answered No: Home secure',
        detail: 'Home secure: Key safe broken',
      }),
    );
    expect(result).toEqual({
      concerns: ['Home secure'],
      officeAlerted: true,
      escalationMessage: 'The office has been told.',
    });
  });

  it('an older app (no checks sent) is accepted and flagged, unless the S1 alert is off', async () => {
    for (const requiredCheckNotTicked of [true, false]) {
      const { call, raise } = make(strictNote, { requiredCheckNotTicked });
      const leaving = await call(
        'assertLeavingChecks',
        ctx,
        ScheduledVisitStatus.COMPLETED,
        {},
      );
      expect(leaving).toMatchObject({ flagMissing: true });
      await call('raiseLeavingCheckAlerts', 'e1', 'job1', ctx, leaving);
      if (requiredCheckNotTicked) {
        expect(raise).toHaveBeenCalledWith(
          expect.objectContaining({ kind: 'LEAVING_CHECKS_MISSING' }),
        );
      } else {
        expect(raise).not.toHaveBeenCalled();
      }
    }
  });

  it('sends the app only the checks that are asked, with how to ask them', async () => {
    const { call } = make({
      requirements: { personSafeComfortable: 'REQUIRED', homeSecure: 'OFF' },
      missingPolicy: 'ACCEPT',
    });
    await expect(call('leavingChecksForApp', 'su1')).resolves.toEqual([
      {
        key: 'personSafeComfortable',
        label: 'Person safe & comfortable',
        requirement: 'REQUIRED',
        required: true,
        noAllowed: false,
        noNeedsNote: true,
      },
    ]);
  });
});
