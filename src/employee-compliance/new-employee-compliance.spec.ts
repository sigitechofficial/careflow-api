import { EmployeeComplianceStatus } from '@prisma/client';
import { evaluateEmployeeAllocationCompliance, formatComplianceAllocationMessages, parseComplianceAllocationPolicy } from './allocation-compliance.util';
import { isUnderNewEmployeeRule, mayApproveNewEmployeeItem, newEmployeeItemGap, parseNewEmployeeComplianceRule } from './new-employee-compliance';

const FROM = new Date('2026-12-16T09:00:00Z');
const rule = (over = {}) =>
  parseNewEmployeeComplianceRule({ mandateComplianceForNewEmployees: true, mandateComplianceForNewEmployeesFrom: FROM, ...over });

const req = (code: string, over = {}) => ({
  id: `r-${code}`, complianceTypeId: `t-${code}`, isMandatory: true, blocksAllocation: true, renewalBeforeDays: 30,
  roleId: null, workAreaId: null, jobTitleId: null, contractTypeId: null, locationId: null, zoneId: null,
  complianceTypeName: code, complianceTypeCode: code, ...over,
});
const record = (code: string, over = {}) => ({
  employeeId: 'e', complianceTypeId: `t-${code}`, requirementId: null, hasNonDeletedDocument: true,
  rejectedAt: null, submittedAt: new Date(), verifiedAt: null as Date | null, expiryDate: null, issueDate: null, isNoLongerRequired: false, documentUrl: null,
  type: { hasExpiry: false, requiresDocument: true, requiresVerification: true, name: code }, requirementRenewalBeforeDays: null, ...over,
});
const dims = { roleId: 'role', workAreaId: 'area', jobTitleId: null, contractTypeId: null, locationId: null };
const run = (r: ReturnType<typeof rule> | null, requirements: unknown[], records: unknown[], over = {}) =>
  evaluateEmployeeAllocationCompliance({
    policy: parseComplianceAllocationPolicy({}), dims, requirements: requirements as never, records: records as never,
    newEmployee: r ? { rule: r, visaTypeId: 'british_citizen' } : null, ...over,
  });

describe('SET-2: new employees must complete their compliance first', () => {
  it('never reaches back, and does nothing while it is off', () => {
    expect(isUnderNewEmployeeRule(rule(), new Date('2026-12-16T08:59:59Z'))).toBe(false);
    expect(isUnderNewEmployeeRule(rule(), FROM)).toBe(true);
    expect(isUnderNewEmployeeRule(rule({ mandateComplianceForNewEmployees: false }), FROM)).toBe(false);
    expect(isUnderNewEmployeeRule(rule({ mandateComplianceForNewEmployeesFrom: null }), FROM)).toBe(false);
  });

  it('keeps the usual rule for existing staff: missing is a warning, waiting for approval is nothing', () => {
    const r = run(null, [req('DBS'), req('REF')], [record('REF')]);
    expect(r.blocksAllocation).toBe(false);
    expect(r.warningIssues).toHaveLength(1);
  });

  it('holds a new employee until each required item is there and approved', () => {
    const r = run(rule(), [req('DBS'), req('REF')], [record('REF')]);
    expect(formatComplianceAllocationMessages(r).block).toBe(
      'Cannot allocate: new employee whose compliance isn’t complete: DBS (missing), REF (waiting for a manager to approve)',
    );
    const done = run(rule(), [req('DBS'), req('REF')], [record('DBS', { verifiedAt: FROM }), record('REF', { verifiedAt: FROM })]);
    expect(done.blocksAllocation).toBe(false);
  });

  it('by citizenship looks only at right-to-work items', () => {
    const byCitizenship = rule({ complianceRequiredBy: 'CITIZENSHIP' });
    const r = run(byCitizenship, [req('DBS'), req('ID_PASSPORT')], []);
    expect(r.blockingIssues.map((i) => i.label)).toEqual(['ID_PASSPORT (missing)']);
    expect(r.warningIssues).toHaveLength(1);
  });

  it('holds someone whose role or immigration status is not filled in, since what they need is unknown', () => {
    expect(run(rule(), [], [], { dims: null }).blockingIssues[0]!.label).toMatch(/role and work area/);
    const r = run(null, [], [], { newEmployee: { rule: rule({ complianceRequiredBy: 'CITIZENSHIP' }), visaTypeId: null } });
    expect(r.blockingIssues[0]!.label).toMatch(/immigration status/);
  });

  it('lets a manager or HR approve, as the setting says', () => {
    const hr = rule({ complianceApprovalForNewEmployee: 'HR_APPROVAL' });
    expect(mayApproveNewEmployeeItem(rule(), { roleKeys: ['MANAGER'] })).toBe(true);
    expect(mayApproveNewEmployeeItem(rule(), { roleKeys: ['HR'] })).toBe(false);
    expect(mayApproveNewEmployeeItem(hr, { roleKeys: ['HR'] })).toBe(true);
    expect(mayApproveNewEmployeeItem(hr, { roleKeys: ['MANAGER'] })).toBe(false);
    expect(mayApproveNewEmployeeItem(hr, { roleKeys: ['SUPER_ADMIN'] })).toBe(true);
    expect(newEmployeeItemGap(EmployeeComplianceStatus.PENDING_REVIEW, 'HR_APPROVAL')).toBe('waiting for HR to approve');
  });
});
