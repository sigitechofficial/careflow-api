import { accessSettingsChanges } from './organisation-general-settings.service';

/** SET-2: switching an access protection on or off is audited with old and new values. */
describe('accessSettingsChanges', () => {
  const row = (over: Record<string, unknown> = {}) =>
    ({
      optionalAllowInspectorLogin: true,
      optionalFamilyShareVisitInfo: { observations: true },
      privacySensitiveViewerRoles: ['role-1'],
      timezone: 'Europe/London',
      ...over,
    }) as never;

  it('lists only the access settings that changed', () => {
    expect(
      accessSettingsChanges(
        row(),
        row({ optionalAllowInspectorLogin: false, timezone: 'Europe/Paris' }),
      ),
    ).toEqual({
      oldValues: { optionalAllowInspectorLogin: true },
      newValues: { optionalAllowInspectorLogin: false },
    });
  });

  it('compares lists and JSON by value', () => {
    expect(
      accessSettingsChanges(
        row(),
        row({ privacySensitiveViewerRoles: ['role-1'] }),
      ),
    ).toBeNull();
    expect(
      accessSettingsChanges(
        row(),
        row({ optionalFamilyShareVisitInfo: { observations: false } }),
      )?.newValues,
    ).toEqual({ optionalFamilyShareVisitInfo: { observations: false } });
  });
});
