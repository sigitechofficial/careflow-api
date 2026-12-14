import { SpecialVisitsService } from './special-visits.service';

/**
 * A special visit and the carer's weekly hours (Settings → Dom Rules "Carer weekly hours limit"):
 * no contracted hours or above the carer's maximum (not allowed) is refused; otherwise it waits
 * for a manager (approval Yes) or the carer goes on with a warning (approval No).
 */
describe('SpecialVisitsService.create — carer weekly hours', () => {
  const dto = {
    employeeId: 'emp-1',
    serviceUserId: 'su-1',
    title: 'Hospital visit',
    startDateTime: '2026-11-02T09:00:00.000Z',
    endDateTime: '2026-11-02T11:00:00.000Z',
  };

  function build(
    rule: { behavior: 'MANAGER_APPROVAL' | 'REQUEST_CONFIRMATION'; allowOverMax: 'NO' | 'YES' },
    opts: { overMax?: boolean; noContractedHours?: boolean } = {},
  ) {
    const { overMax = true, noContractedHours = false } = opts;
    const tx = {
      scheduledJob: {
        create: jest.fn().mockResolvedValue({
          id: 'job-1',
          jobName: 'Special',
          serviceUserId: 'su-1',
          scheduledStartDateTime: new Date('2026-11-04T10:00:00Z'),
          scheduledEndDateTime: new Date('2026-11-04T11:00:00Z'),
          requiredCarers: 1,
        }),
      },
      scheduledVisit: { create: jest.fn().mockResolvedValue({ id: 'visit-1' }) },
      jobAllocation: { create: jest.fn() },
    };
    const prisma = {
      employee: { findFirst: jest.fn().mockResolvedValue({ id: 'emp-1' }) },
      serviceUser: { findFirst: jest.fn().mockResolvedValue({ id: 'su-1' }) },
      scheduleBatch: { findFirst: jest.fn().mockResolvedValue({ id: 'batch-1' }) },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    // Service user weekly hours: special visits don't count here, so no SU check runs.
    const weeklyHours = {
      context: jest.fn().mockResolvedValue({ timeZone: 'Europe/London', rules: { specialVisitsCount: false } }),
    };
    const carerHours = {
      rule: jest.fn().mockResolvedValue({ graceMinutes: 0, ...rule }),
      checkNewVisits: jest.fn().mockResolvedValue({
        limitMinutes: noContractedHours ? null : 40 * 60,
        over: noContractedHours ? [] : [0],
        maxMinutes: 60 * 60,
        noContractedHours,
        overMax: overMax ? [0] : [],
        weeks: [{ weekStart: '2026-11-02', minutes: 61 * 60, limitMinutes: 40 * 60, extraMinutes: 0 }],
      }),
      requestRotaVisitApproval: jest.fn().mockResolvedValue({ id: 'req-1' }),
      weekStartOf: jest.fn().mockResolvedValue('2026-11-02'),
    };
    const audit = { logAudit: jest.fn() };
    const service = new SpecialVisitsService(
      prisma as never,
      weeklyHours as never,
      carerHours as never,
      audit as never,
    );
    return { service, tx, carerHours };
  }

  it('no contracted hours: refused with a code the admin opens a dialog for', async () => {
    const { service, tx } = build({ behavior: 'MANAGER_APPROVAL', allowOverMax: 'YES' }, { noContractedHours: true });
    await expect(service.create('user-1', dto as never)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CARER_NO_CONTRACTED_HOURS', employeeId: 'emp-1' }),
    });
    expect(tx.scheduledJob.create).not.toHaveBeenCalled();
  });

  it("allowOverMax NO: refused above the carer's maximum (both approval choices)", async () => {
    for (const behavior of ['MANAGER_APPROVAL', 'REQUEST_CONFIRMATION'] as const) {
      const { service, tx } = build({ behavior, allowOverMax: 'NO' });
      await expect(service.create('user-1', dto as never)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CARER_OVER_MAX_WEEKLY_HOURS' }),
      });
      expect(tx.scheduledJob.create).not.toHaveBeenCalled();
    }
  });

  it('allowOverMax YES + approval: created without the carer and sent to a manager', async () => {
    const { service, tx, carerHours } = build({ behavior: 'MANAGER_APPROVAL', allowOverMax: 'YES' });
    const result = await service.create('user-1', dto as never);
    expect(tx.scheduledJob.create.mock.calls[0][0].data.status).toBe('UNALLOCATED');
    expect(tx.jobAllocation.create).not.toHaveBeenCalled();
    expect(carerHours.requestRotaVisitApproval).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ employeeId: 'emp-1', scheduledJobId: 'job-1', source: 'SPECIAL_VISIT', weekMinutes: 61 * 60 }),
    );
    expect(result.data.carerHoursApprovalRequested).toMatch(/so a manager must approve/);
  });

  it('allowOverMax YES + no approval: the carer goes on with a warning', async () => {
    const { service, tx, carerHours } = build({ behavior: 'REQUEST_CONFIRMATION', allowOverMax: 'YES' });
    const result = await service.create('user-1', dto as never);
    expect(tx.jobAllocation.create).toHaveBeenCalled();
    expect(carerHours.requestRotaVisitApproval).not.toHaveBeenCalled();
    expect(result.data.carerHoursWarning).toMatch(/weekly maximum/);
  });

  it('always writes a visit row with the job, and the allocation points at it (W1)', async () => {
    const { service, tx } = build({ behavior: 'REQUEST_CONFIRMATION', allowOverMax: 'YES' });
    await service.create('user-1', dto as never);
    expect(tx.scheduledVisit.create).toHaveBeenCalledTimes(1);
    expect(tx.scheduledVisit.create.mock.calls[0][0].data).toMatchObject({
      scheduledJobId: 'job-1',
      serviceUserId: 'su-1',
      status: 'PLANNED',
    });
    expect(tx.jobAllocation.create.mock.calls[0][0].data.scheduledVisitId).toBe('visit-1');
  });

  it('under the maximum + approval: waits for a manager', async () => {
    const { service, carerHours } = build({ behavior: 'MANAGER_APPROVAL', allowOverMax: 'NO' }, { overMax: false });
    await service.create('user-1', dto as never);
    expect(carerHours.requestRotaVisitApproval).toHaveBeenCalled();
  });

  it('under the maximum + no approval: the carer goes on to be confirmed, with a warning', async () => {
    const { service, tx, carerHours } = build({ behavior: 'REQUEST_CONFIRMATION', allowOverMax: 'NO' }, { overMax: false });
    const result = await service.create('user-1', dto as never);
    expect(tx.jobAllocation.create.mock.calls[0][0].data.status).toBe('PENDING_CONFIRMATION');
    expect(carerHours.requestRotaVisitApproval).not.toHaveBeenCalled();
    expect(result.data.carerHoursWarning).toMatch(/contracted weekly hours/);
  });
});

/**
 * SV-1: a special visit runs the rota's allocation checks (Settings › Dom Rules › Allocation rules)
 * before anything is saved, with the same outcomes as the rota board.
 */
describe('SpecialVisitsService.create — allocation checks (SV-1)', () => {
  const dto = {
    employeeId: 'emp-1',
    serviceUserId: 'su-1',
    title: 'Abeeha SV-1',
    startDateTime: '2027-03-10T10:00:00.000Z',
    endDateTime: '2027-03-10T11:00:00.000Z',
  };
  type W = {
    type: string;
    message: string;
    severity: 'blocking' | 'warning' | 'info';
    hardBlock?: boolean;
  };

  function build(warnings: W[]) {
    const tx = {
      scheduledJob: {
        create: jest.fn().mockResolvedValue({
          id: 'job-1',
          jobName: 'Abeeha SV-1',
          serviceUserId: 'su-1',
          scheduledStartDateTime: new Date(dto.startDateTime),
          scheduledEndDateTime: new Date(dto.endDateTime),
          requiredCarers: 1,
        }),
      },
      scheduledVisit: {
        create: jest.fn().mockResolvedValue({ id: 'visit-1' }),
      },
      jobAllocation: {
        create: jest.fn<unknown, [{ data: Record<string, unknown> }]>(),
      },
    };
    const prisma = {
      employee: { findFirst: jest.fn().mockResolvedValue({ id: 'emp-1' }) },
      serviceUser: { findFirst: jest.fn().mockResolvedValue({ id: 'su-1' }) },
      scheduleBatch: {
        findFirst: jest.fn().mockResolvedValue({ id: 'batch-1' }),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const weeklyHours = {
      context: jest.fn().mockResolvedValue({
        timeZone: 'Europe/London',
        rules: { specialVisitsCount: false },
      }),
    };
    const carerHours = {
      rule: jest.fn().mockResolvedValue({
        behavior: 'REQUEST_CONFIRMATION',
        allowOverMax: 'YES',
        graceMinutes: 0,
      }),
      checkNewVisits: jest.fn().mockResolvedValue({
        limitMinutes: 40 * 60,
        over: [],
        maxMinutes: 60 * 60,
        noContractedHours: false,
        overMax: [],
        weeks: [
          {
            weekStart: '2027-03-08',
            minutes: 10 * 60,
            limitMinutes: 40 * 60,
            extraMinutes: 0,
          },
        ],
      }),
    };
    const hardTypes = [
      'TIME_CONFLICT',
      'BLOCKED_CARER',
      'COMPLIANCE_BLOCK',
      'CAPACITY_EXCEEDED',
    ];
    const checks = {
      runAllChecks: jest.fn().mockResolvedValue(warnings),
      hasBlockingWarnings: (ws: W[]) =>
        ws.some((w) => w.severity === 'blocking'),
      hasNonOverridableBlockingWarnings: (ws: W[]) =>
        ws.some(
          (w) =>
            w.severity === 'blocking' &&
            (w.hardBlock === true || hardTypes.includes(w.type)),
        ),
    };
    const service = new SpecialVisitsService(
      prisma as never,
      weeklyHours as never,
      carerHours as never,
      { logAudit: jest.fn() } as never,
      undefined,
      checks as never,
    );
    return { service, tx, checks };
  }

  it('checks the carer at the visit time before saving, with the special-visit flag and no weekly-hours double check', async () => {
    const { service, checks } = build([]);
    await service.create('user-1', dto);
    expect(checks.runAllChecks).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: 'emp-1',
        serviceUserId: 'su-1',
        jobStart: new Date(dto.startDateTime),
        jobEnd: new Date(dto.endDateTime),
        jobMetadata: { special: true },
        skipWeeklyHours: true,
      }),
    );
  });

  it('refuses a double booking or a "Don\'t allow" rule (off sick), even when forced; nothing is saved', async () => {
    for (const w of [
      {
        type: 'TIME_CONFLICT',
        message: 'This carer already has a visit at 10:00–11:00.',
        severity: 'blocking' as const,
      },
      {
        type: 'EMPLOYEE_ON_LEAVE',
        message: 'Employee is off sick for this visit date',
        severity: 'blocking' as const,
        hardBlock: true,
      },
    ]) {
      const { service, tx } = build([w]);
      await expect(
        service.create('user-1', { ...dto, force: true }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ requiresConfirmation: false }),
      });
      expect(tx.scheduledJob.create).not.toHaveBeenCalled();
    }
  });

  it('a warning the office may override needs "Add anyway", then is kept on the booking', async () => {
    const skills = {
      type: 'MISSING_SKILLS',
      message: 'Carer is missing: Hoist',
      severity: 'blocking' as const,
    };
    const first = build([skills]);
    await expect(
      first.service.create('user-1', dto as never),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ requiresConfirmation: true }),
    });
    expect(first.tx.scheduledJob.create).not.toHaveBeenCalled();

    const forced = build([skills]);
    const result = await forced.service.create('user-1', {
      ...dto,
      force: true,
    });
    const alloc = forced.tx.jobAllocation.create.mock.calls[0][0].data;
    expect(alloc).toMatchObject({
      status: 'ALLOCATED',
      requiresConfirmation: false,
      warningTypes: ['MISSING_SKILLS'],
      warningMessages: ['Carer is missing: Hoist'],
    });
    expect(result.data.allocationWarnings).toEqual([
      expect.objectContaining({ type: 'MISSING_SKILLS' }),
    ]);
  });

  it('non-blocking warnings: made, waiting for confirmation as on the rota; none: confirmed', async () => {
    const warn = build([
      {
        type: 'COMPLIANCE_WARNING',
        message: '2 compliance items need attention',
        severity: 'warning',
      },
    ]);
    await warn.service.create('user-1', dto);
    expect(warn.tx.jobAllocation.create.mock.calls[0][0].data).toMatchObject({
      status: 'PENDING_CONFIRMATION',
      requiresConfirmation: true,
    });
    const clean = build([]);
    await clean.service.create('user-1', dto);
    expect(clean.tx.jobAllocation.create.mock.calls[0][0].data).toMatchObject({
      status: 'CONFIRMED',
      requiresConfirmation: false,
    });
  });
});
