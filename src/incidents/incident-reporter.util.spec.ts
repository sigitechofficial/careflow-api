import { BadRequestException } from '@nestjs/common';
import { normaliseReporter, reporterSummary } from './incident-reporter.util';

describe('normaliseReporter', () => {
  it('treats an older client that only sends the carer as a staff report', () => {
    expect(normaliseReporter({ reporterEmployeeId: 'e1' })).toMatchObject({
      reporterType: 'STAFF',
      reporterEmployeeId: 'e1',
      reporterName: null,
    });
  });

  it('needs the staff member, service user or name the type calls for', () => {
    expect(() => normaliseReporter({ reporterType: 'STAFF' })).toThrow(BadRequestException);
    expect(() => normaliseReporter({ reporterType: 'SERVICE_USER' })).toThrow(BadRequestException);
    expect(() => normaliseReporter({ reporterType: 'FAMILY', reporterName: '  ' })).toThrow(BadRequestException);
    expect(() => normaliseReporter({ reporterType: 'PROFESSIONAL' })).toThrow(BadRequestException);
    expect(() => normaliseReporter({ reporterType: 'NEIGHBOUR' })).toThrow(BadRequestException);
  });

  it('keeps only the fields that belong to the chosen type', () => {
    const family = normaliseReporter({
      reporterType: 'FAMILY',
      reporterEmployeeId: 'stale-carer',
      reporterName: ' Sarah Jones ',
      reporterRelationship: 'Daughter',
      reporterOrganisation: 'ignored',
      reporterContact: '07700 900123',
      reportChannel: 'PHONE',
      reporterWantsUpdate: true,
    });
    expect(family).toEqual({
      reporterType: 'FAMILY',
      reporterEmployeeId: null,
      reporterServiceUserId: null,
      reporterName: 'Sarah Jones',
      reporterRelationship: 'Daughter',
      reporterOrganisation: null,
      reporterContact: '07700 900123',
      reportChannel: 'PHONE',
      reporterWantsUpdate: true,
    });
    const pro = normaliseReporter({ reporterType: 'PROFESSIONAL', reporterName: 'Dr Patel', reporterRelationship: 'GP', reporterOrganisation: 'Greenwich Surgery' });
    expect(pro.reporterOrganisation).toBe('Greenwich Surgery');
  });

  it('keeps nothing about an anonymous reporter, and no update without a way to reach a member of the public', () => {
    expect(normaliseReporter({ reporterType: 'ANONYMOUS', reporterName: 'x', reporterWantsUpdate: true })).toMatchObject({
      reporterName: null,
      reporterWantsUpdate: false,
    });
    expect(normaliseReporter({ reporterType: 'PUBLIC', reporterWantsUpdate: true }).reporterWantsUpdate).toBe(false);
    expect(normaliseReporter({ reporterType: 'PUBLIC', reporterContact: 'a@b.com', reporterWantsUpdate: true }).reporterWantsUpdate).toBe(true);
  });

  it('refuses the carer app channel from the office, and unknown channels', () => {
    expect(() => normaliseReporter({ reporterEmployeeId: 'e1', reportChannel: 'CARER_APP' })).toThrow(BadRequestException);
    expect(() => normaliseReporter({ reporterEmployeeId: 'e1', reportChannel: 'FAX' })).toThrow(BadRequestException);
  });
});

describe('reporterSummary', () => {
  it('reads naturally for each kind of reporter', () => {
    expect(reporterSummary({ type: 'STAFF', name: 'Amina Yusuf' })).toBe('Amina Yusuf');
    expect(reporterSummary({ type: 'FAMILY', name: 'Sarah Jones', relationship: 'Daughter' })).toBe('Family or representative: Sarah Jones (Daughter)');
    expect(reporterSummary({ type: 'PROFESSIONAL', name: 'Dr Patel', relationship: 'GP', organisation: 'Greenwich Surgery' })).toBe(
      'Professional: Dr Patel (GP, Greenwich Surgery)',
    );
    expect(reporterSummary({ type: 'PUBLIC', name: null })).toBe('Member of the public: Name not given');
    expect(reporterSummary({ type: 'ANONYMOUS', name: null })).toBe('Anonymous');
  });
});
