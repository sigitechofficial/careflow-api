import { NotFoundException } from '@nestjs/common';
import { AuditLogsService } from './audit-logs.service';

/** I-7: the audit log never shows what an incident above the reader's clearance says. */
describe('audit log: entries about confidential incidents', () => {
  function setup(row?: unknown) {
    const none = { findMany: jest.fn(async () => []) };
    const prisma: any = {
      survey: { findMany: jest.fn(async () => []), findFirst: jest.fn(), findUnique: jest.fn() },
      role: none,
      surveyAlertOwnerRole: none,
      incident: { findMany: jest.fn(async () => [{ id: 'inc-secret' }]) },
      incidentInjury: { findMany: jest.fn(async () => [{ id: 'injury-secret' }]) },
      incidentWitness: none,
      incidentAttachment: none,
      incidentAction: none,
      incidentRelatedCareRecord: none,
      incidentRelatedIncident: none,
      cqcNotification: { findMany: jest.fn(async () => [{ id: 'cqc-secret' }]) },
      auditLog: { count: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(async () => row) },
      $transaction: jest.fn(async () => [0, []]),
    };
    return { prisma, service: new AuditLogsService(prisma) };
  }
  const reader = (...permissions: string[]) =>
    ({ id: 'u1', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: ['audit_logs.read', ...permissions], accountKind: 'user' }) as any;
  const manager = reader('incidents.view_confidential');
  const registeredManager = reader('incidents.view_highly_confidential');

  it('leaves out the incident, what was recorded on it and its CQC notifications; keeps entries with no record', async () => {
    const { prisma, service } = setup();
    await service.findAuditLogs({} as any, { reader: manager });
    expect(prisma.incident.findMany).toHaveBeenCalledWith({
      where: { privacyLevel: { notIn: ['NORMAL', 'RESTRICTED'] } },
      select: { id: true },
    });
    expect(prisma.auditLog.findMany.mock.calls[0][0].where.AND).toContainEqual({
      OR: [
        { module: { notIn: ['INCIDENT', 'CQC_NOTIFICATIONS'] } },
        { recordId: null },
        { recordId: { notIn: ['inc-secret', 'injury-secret', 'cqc-secret'] } },
      ],
    });
  });

  it('someone who can view highly confidential incidents sees everything', async () => {
    const { prisma, service } = setup();
    await service.findAuditLogs({} as any, { reader: registeredManager });
    expect(prisma.incident.findMany).not.toHaveBeenCalled();
  });

  it('one entry: not found for a hidden incident, found for another module with the same reader', async () => {
    const row = { id: 'x', module: 'INCIDENT', recordType: 'IncidentInjury', recordId: 'injury-secret', metadata: null, newValues: null };
    await expect(setup(row).service.findAuditLogById('x', { reader: manager })).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup(row).service.findAuditLogById('x', { reader: registeredManager })).resolves.toEqual({ data: row });
    const other = { ...row, recordId: 'injury-normal' };
    await expect(setup(other).service.findAuditLogById('x', { reader: manager })).resolves.toEqual({ data: other });
  });
});
