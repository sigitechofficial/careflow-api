import {
  LearningSettingsService,
  learningSettingsChanges,
} from './learning-settings.service';

/** LS-A: every Learning settings change is audited: who, when, each field old → new. */
describe('LS-A Learning settings audit', () => {
  const before = {
    id: 's1',
    defaultFailedAttemptFeedback: 'SCORE_ONLY',
    defaultCertificateValidityDays: 365,
    taskRoleId: null,
  };

  it('records only the fields that change', () => {
    expect(
      learningSettingsChanges(before, {
        defaultFailedAttemptFeedback: 'WRONG_QUESTIONS',
        defaultCertificateValidityDays: 365,
        taskRoleId: 'r1',
        automaticRefresherAssignment: undefined,
      }),
    ).toEqual({
      oldValues: {
        defaultFailedAttemptFeedback: 'SCORE_ONLY',
        taskRoleId: null,
      },
      newValues: {
        defaultFailedAttemptFeedback: 'WRONG_QUESTIONS',
        taskRoleId: 'r1',
      },
    });
  });

  it('a save that changes nothing records nothing', () => {
    expect(
      learningSettingsChanges(before, { defaultCertificateValidityDays: 365 }),
    ).toBeNull();
  });

  it('the save and its audit entry are written in one transaction, with the request details', async () => {
    const saved = {
      ...before,
      defaultFailedAttemptFeedback: 'WRONG_QUESTIONS',
      updatedAt: new Date(),
    };
    const tx = {
      learningSettings: { update: jest.fn().mockResolvedValue(saved) },
    };
    const prisma = {
      learningSettings: { findFirst: jest.fn().mockResolvedValue(before) },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const audit = { logAudit: jest.fn().mockResolvedValue(null) };
    const svc = new LearningSettingsService(prisma as never, audit as never);

    await svc.upsert(
      'u1',
      { defaultFailedAttemptFeedback: 'WRONG_QUESTIONS' } as never,
      {
        ipAddress: '127.0.0.1',
      } as never,
    );

    expect(audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        tx,
        userId: 'u1',
        module: 'LEARNING',
        action: 'learning_settings_updated',
        recordType: 'LearningSettings',
        recordId: 's1',
        oldValues: { defaultFailedAttemptFeedback: 'SCORE_ONLY' },
        newValues: { defaultFailedAttemptFeedback: 'WRONG_QUESTIONS' },
        ipAddress: '127.0.0.1',
      }),
    );
  });
});
