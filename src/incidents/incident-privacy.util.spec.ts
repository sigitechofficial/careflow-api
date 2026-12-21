import { readFileSync } from 'fs';
import { join } from 'path';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { carePolicyRule } from '../care-policies/care-policy.catalog';
import { isRegisteredManagerOnly } from '../../prisma/seeds/additional-roles.seed';
import {
  DEFAULT_PRIVACY_RULES,
  assertCanSetPrivacy,
  automaticPrivacyLevel,
  correctedPrivacyLevel,
} from './incident-privacy.util';

/** I-7: an incident can be marked highly confidential, by the settings or by someone allowed to. */
describe('incident privacy', () => {
  const high = { staffAllegation: 'HIGHLY_CONFIDENTIAL', safeguardingWithStaff: 'RESTRICTED' } as const;
  const highSafeguarding = { staffAllegation: 'RESTRICTED', safeguardingWithStaff: 'HIGHLY_CONFIDENTIAL' } as const;
  const about = (over: Partial<Parameters<typeof automaticPrivacyLevel>[0]>) => ({
    categoryKey: 'SAFEGUARDING',
    categoryDetails: null,
    employeeIds: [],
    ...over,
  });

  describe('from the settings', () => {
    it('an allegation against staff takes the level of its setting', () => {
      const facts = about({ categoryDetails: { allegedPerson: { kind: 'STAFF', employeeId: 'e1' } } });
      expect(automaticPrivacyLevel(facts, DEFAULT_PRIVACY_RULES)).toBe('RESTRICTED');
      expect(automaticPrivacyLevel(facts, high)).toBe('HIGHLY_CONFIDENTIAL');
      // Both settings apply: the higher one wins.
      expect(automaticPrivacyLevel(facts, highSafeguarding)).toBe('HIGHLY_CONFIDENTIAL');
    });

    it('"not sure who" counts as an allegation from the carer app only', () => {
      const facts = about({ categoryDetails: { allegedPerson: { kind: 'UNKNOWN' } } });
      expect(automaticPrivacyLevel(facts, DEFAULT_PRIVACY_RULES)).toBe('NORMAL');
      expect(automaticPrivacyLevel({ ...facts, unknownMayBeStaff: true }, DEFAULT_PRIVACY_RULES)).toBe('RESTRICTED');
    });

    it('a safeguarding incident involving staff, but not just because staff reported it', () => {
      expect(automaticPrivacyLevel(about({ employeeIds: ['e1'] }), highSafeguarding)).toBe('HIGHLY_CONFIDENTIAL');
      expect(
        automaticPrivacyLevel(about({ employeeIds: ['e1', null], reporterEmployeeId: 'e1' }), highSafeguarding),
      ).toBe('NORMAL');
      expect(automaticPrivacyLevel(about({}), highSafeguarding)).toBe('NORMAL');
    });

    it('safeguarding incidents involving staff can stay Normal, but an allegation still wins', () => {
      const normal = { staffAllegation: 'RESTRICTED', safeguardingWithStaff: 'NORMAL' } as const;
      expect(automaticPrivacyLevel(about({ employeeIds: ['e1'] }), normal)).toBe('NORMAL');
      const alleged = about({ employeeIds: ['e1'], categoryDetails: { allegedPerson: { kind: 'STAFF', employeeId: 'e1' } } });
      expect(automaticPrivacyLevel(alleged, normal)).toBe('RESTRICTED');
      expect(automaticPrivacyLevel(alleged, { ...normal, staffAllegation: 'HIGHLY_CONFIDENTIAL' })).toBe('HIGHLY_CONFIDENTIAL');
    });

    it('only the safeguarding setting offers Normal', () => {
      const values = (key: string) => carePolicyRule(key)?.options?.map((o) => o.value);
      expect(values('INCIDENT_PRIVACY_SAFEGUARDING_STAFF')).toEqual(['NORMAL', 'RESTRICTED', 'HIGHLY_CONFIDENTIAL']);
      expect(values('INCIDENT_PRIVACY_STAFF_ALLEGATION')).toEqual(['RESTRICTED', 'HIGHLY_CONFIDENTIAL']);
    });

    it('other incidents involving staff stay normal', () => {
      expect(automaticPrivacyLevel(about({ categoryKey: 'FALL', employeeIds: ['e1'] }), highSafeguarding)).toBe('NORMAL');
    });

    it('both settings exist, with today’s level as the default', () => {
      for (const key of ['INCIDENT_PRIVACY_STAFF_ALLEGATION', 'INCIDENT_PRIVACY_SAFEGUARDING_STAFF']) {
        expect(carePolicyRule(key)).toMatchObject({ group: 'INCIDENTS', default: 'RESTRICTED' });
      }
    });
  });

  describe('who may choose a level', () => {
    const user = (...permissions: string[]) => ({ permissions, roles: [], roleKeys: [] });
    const manager = user('incidents.set_privacy', 'incidents.view_confidential');
    const registeredManager = user(
      'incidents.set_privacy',
      'incidents.view_confidential',
      'incidents.view_highly_confidential',
    );

    it('needs the permission; leaving the level alone does not', () => {
      const viewer = user('incidents.view_highly_confidential');
      expect(() => assertCanSetPrivacy(viewer, 'NORMAL', 'RESTRICTED')).toThrow(ForbiddenException);
      expect(() => assertCanSetPrivacy(user(), 'NORMAL', 'NORMAL')).not.toThrow();
    });

    it('never above what they can view', () => {
      expect(() => assertCanSetPrivacy(manager, 'NORMAL', 'RESTRICTED')).not.toThrow();
      expect(() => assertCanSetPrivacy(manager, 'NORMAL', 'HIGHLY_CONFIDENTIAL')).toThrow(/view yourself/);
      expect(() => assertCanSetPrivacy(registeredManager, 'NORMAL', 'HIGHLY_CONFIDENTIAL')).not.toThrow();
    });

    it('lowering needs "view highly confidential"', () => {
      expect(() => assertCanSetPrivacy(manager, 'RESTRICTED', 'NORMAL')).toThrow(/lower/);
      expect(() => assertCanSetPrivacy(registeredManager, 'HIGHLY_CONFIDENTIAL', 'RESTRICTED')).not.toThrow();
    });
  });

  describe('on a correction', () => {
    const base = {
      current: 'NORMAL',
      automaticBefore: 'NORMAL',
      automaticAfter: 'NORMAL',
      staffAllegation: false,
    } as const;

    it('an existing incident keeps its level when only the settings changed', () => {
      expect(
        correctedPrivacyLevel({
          ...base,
          current: 'RESTRICTED',
          automaticBefore: 'HIGHLY_CONFIDENTIAL',
          automaticAfter: 'HIGHLY_CONFIDENTIAL',
          staffAllegation: true,
        }),
      ).toBe('RESTRICTED');
    });

    it('a correction that names a staff member applies the setting, whatever was chosen', () => {
      const now = { ...base, automaticAfter: 'HIGHLY_CONFIDENTIAL', staffAllegation: true } as const;
      expect(correctedPrivacyLevel(now)).toBe('HIGHLY_CONFIDENTIAL');
      expect(correctedPrivacyLevel({ ...now, requested: 'RESTRICTED' })).toBe('HIGHLY_CONFIDENTIAL');
    });

    it('can be lowered, but an allegation against staff never to Normal', () => {
      const allegation = { ...base, current: 'HIGHLY_CONFIDENTIAL', staffAllegation: true } as const;
      expect(correctedPrivacyLevel({ ...allegation, requested: 'RESTRICTED' })).toBe('RESTRICTED');
      expect(() => correctedPrivacyLevel({ ...allegation, requested: 'NORMAL' })).toThrow(BadRequestException);
      expect(correctedPrivacyLevel({ ...allegation, staffAllegation: false, requested: 'NORMAL' })).toBe('NORMAL');
    });
  });

  it('the new permission is not a Registered Manager only key, and its migration only adds', () => {
    expect(isRegisteredManagerOnly('incidents.set_privacy')).toBe(false);
    const sql = readFileSync(
      join(__dirname, '../../prisma/migrations/20270416010000_incident_set_privacy_permission/migration.sql'),
      'utf8',
    );
    expect(sql).not.toMatch(/\bDELETE\b|\bUPDATE\b/);
    expect(sql).toContain("IN ('incidents.correct', 'incidents.view_confidential')");
  });
});
