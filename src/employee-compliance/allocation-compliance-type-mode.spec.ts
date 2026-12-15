import { ComplianceAllocationMode, ComplianceCategory, EmployeeComplianceStatus } from '@prisma/client';
import {
  classifyEmployeeComplianceForAllocation,
  evaluateEmployeeAllocationCompliance,
  type ComplianceAllocationPolicy,
  type RequirementForAllocation,
} from './allocation-compliance.util';
import { newOrganisationAllocationMode } from '../../prisma/seed-data/compliance-allocation-defaults';

const policy = (mode: 'WARN' | 'BLOCK'): ComplianceAllocationPolicy => ({
  mode,
  blockStatuses: [EmployeeComplianceStatus.MISSING, EmployeeComplianceStatus.EXPIRED, EmployeeComplianceStatus.REJECTED],
  includeLearning: false,
});

const req = (id: string, name: string, mode: ComplianceAllocationMode | null): RequirementForAllocation => ({
  id: `req-${id}`,
  complianceTypeId: `type-${id}`,
  isMandatory: true,
  blocksAllocation: true,
  renewalBeforeDays: 30,
  roleId: null,
  workAreaId: null,
  jobTitleId: null,
  contractTypeId: null,
  locationId: null,
  zoneId: null,
  complianceTypeName: name,
  complianceTypeAllocationMode: mode,
});

const dims = { roleId: null, workAreaId: null, jobTitleId: null, contractTypeId: null, locationId: null };

describe('W-4 compliance on the rota, per document type', () => {
  it('a type set to BLOCK blocks even when the organisation only warns', () => {
    expect(classifyEmployeeComplianceForAllocation(EmployeeComplianceStatus.EXPIRED, policy('WARN'), 'BLOCK')).toBe('block');
  });

  it('a type set to WARN only warns even when the organisation blocks', () => {
    expect(classifyEmployeeComplianceForAllocation(EmployeeComplianceStatus.EXPIRED, policy('BLOCK'), 'WARN')).toBe('warn');
  });

  it('no type setting follows the organisation (existing organisations unchanged)', () => {
    expect(classifyEmployeeComplianceForAllocation(EmployeeComplianceStatus.EXPIRED, policy('WARN'), null)).toBe('warn');
    expect(classifyEmployeeComplianceForAllocation(EmployeeComplianceStatus.EXPIRED, policy('BLOCK'), undefined)).toBe('block');
  });

  it('missing right to work blocks while missing training only warns', () => {
    const result = evaluateEmployeeAllocationCompliance({
      policy: policy('WARN'),
      dims,
      requirements: [req('rtw', 'Right to Work', 'BLOCK'), req('trn', 'TRAINING', 'WARN'), req('ref', 'REFERENCE 1', null)],
      records: [],
    });
    expect(result.blocksAllocation).toBe(true);
    expect(result.blockingIssues.map((i) => i.label)).toEqual(['Right to Work (MISSING)']);
    expect(result.warningIssues.map((i) => i.label).sort()).toEqual(['REFERENCE 1 (MISSING)', 'TRAINING (MISSING)']);
  });

  it('with no type settings and the organisation on WARN nothing blocks (as before)', () => {
    const result = evaluateEmployeeAllocationCompliance({
      policy: policy('WARN'),
      dims,
      requirements: [req('rtw', 'Right to Work', null)],
      records: [],
    });
    expect(result.blocksAllocation).toBe(false);
    expect(result.warningIssues).toHaveLength(1);
  });

  it('new organisations: right to work and DBS block, training warns, the rest follow the organisation', () => {
    expect(newOrganisationAllocationMode('RIGHT_TO_WORK', ComplianceCategory.RIGHT_TO_WORK)).toBe('BLOCK');
    expect(newOrganisationAllocationMode('BIOMETRIC_CARD', ComplianceCategory.RIGHT_TO_WORK)).toBe('BLOCK');
    expect(newOrganisationAllocationMode('DBS', ComplianceCategory.SAFEGUARDING)).toBe('BLOCK');
    expect(newOrganisationAllocationMode('DBS_CODE', ComplianceCategory.SAFEGUARDING)).toBe('BLOCK');
    expect(newOrganisationAllocationMode('SAFEGUARDING_ADULTS', ComplianceCategory.SAFEGUARDING)).toBeNull();
    expect(newOrganisationAllocationMode('CARE_CERTIFICATE', ComplianceCategory.TRAINING)).toBe('WARN');
    expect(newOrganisationAllocationMode('REFERENCE_1', ComplianceCategory.EMPLOYMENT)).toBeNull();
  });
});
