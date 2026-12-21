import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { unlink } from 'fs/promises';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { PrismaService } from '../prisma/prisma.service';
import { EmployeeDocumentsService } from '../employee-documents/employee-documents.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationModule, NotificationType } from '@prisma/client';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { StaffDocumentReviewService } from '../employee-compliance/staff-document-review.service';
import { SYSTEM_ROLE } from '../common/auth/system-roles';

/** Tag on documents a carer uploaded from the app; the office list and app use it to show the source. */
export const CARER_APP_DOCUMENT_TAG = 'carer-app';

/**
 * Carer uploads own documents from the app (1 Dec 2026). User decisions: the carer can never remove documents, the office gets an in-app notice, and the
 * type list is the same Compliance types list the office uses. Same table and storage as office uploads,
 * so the file shows on the carer's admin Documents tab (and as compliance evidence when a type is chosen).
 * A type that needs checking goes to the people who can approve it (StaffDocumentReviewService, 17 Dec 2026).
 */
@Injectable()
export class EmployeeAppDocumentsService {
  private readonly logger = new Logger(EmployeeAppDocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: EmployeeDocumentsService,
    private readonly notifications: NotificationsService,
    private readonly review: StaffDocumentReviewService,
    private readonly carePolicies: CarePolicyService,
  ) {}

  /**
   * CARER_DOCUMENT_TYPE_REQUIRED (default yes). Never required while the organisation has no
   * active document types, or the carer could not upload anything.
   */
  private async typeRequired(activeTypes?: number): Promise<boolean> {
    if ((await this.carePolicies.value<string>('CARER_DOCUMENT_TYPE_REQUIRED', {})) === 'NO') return false;
    const count =
      activeTypes ?? (await this.prisma.complianceType.count({ where: { deletedAt: null, isActive: true } }));
    return count > 0;
  }

  /** Same list as the admin Documents "Document type" field (active Compliance types). */
  async documentTypes() {
    const rows = await this.prisma.complianceType.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });
    return { data: rows, typeRequired: await this.typeRequired(rows.length) };
  }

  async upload(params: {
    portalAccountId: string;
    employeeId: string;
    file: Express.Multer.File | undefined;
    name?: string;
    description?: string;
    complianceTypeId?: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }) {
    if (!params.file) {
      throw new BadRequestException('Choose a PDF, Word, JPEG or PNG file up to 10 MB.');
    }
    try {
      await this.checkType(params.complianceTypeId);
    } catch (e) {
      // Multer has already stored the file: nothing is kept from a refused upload.
      await unlink(params.file.path).catch(() => undefined);
      throw e;
    }

    const fileUrl = `/uploads/employees/documents/${params.file.filename}`;
    const result = await this.documents.create({
      userId: null,
      employeeId: params.employeeId,
      dto: {
        name: params.name?.trim() || undefined,
        description: params.description?.trim() || undefined,
        complianceTypeId: params.complianceTypeId || undefined,
        tags: [CARER_APP_DOCUMENT_TAG],
      },
      file: params.file,
      fileUrl,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      auditMetadata: { channel: 'employee_app', portalAccountId: params.portalAccountId, employeeId: params.employeeId },
    });

    await this.notifyOffice(params.employeeId, result.data.id, result.data.name, params.complianceTypeId).catch((e) =>
      this.logger.warn(`Document upload notice not sent for ${result.data.id}: ${e instanceof Error ? e.message : e}`),
    );

    return {
      id: result.data.id,
      name: result.data.name,
      uploadedDate: result.data.uploadedDate.toISOString(),
    };
  }

  private async checkType(complianceTypeId: string | undefined) {
    if (!complianceTypeId) {
      if (await this.typeRequired()) throw new BadRequestException('Choose a document type.');
      return;
    }
    const type = await this.prisma.complianceType.findFirst({
      where: { id: complianceTypeId, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!type) throw new BadRequestException('That document type is no longer available.');
  }

  /** In-app notice to the carer's branch managers (and supervisor), opening the carer's Documents tab. */
  private async notifyOffice(employeeId: string, documentId: string, documentName: string, complianceTypeId?: string) {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId },
      select: {
        personalDetail: { select: { firstName: true, lastName: true } },
        employment: { select: { locationId: true, baseLocationId: true, supervisorUserId: true } },
      },
    });
    const carerName =
      [employee?.personalDetail?.firstName, employee?.personalDetail?.lastName].filter(Boolean).join(' ').trim() || 'A carer';
    const locationId = employee?.employment?.locationId ?? employee?.employment?.baseLocationId ?? null;
    const recipients = new Set(await resolveManagerUserIds(this.prisma, { locationId }));
    if (employee?.employment?.supervisorUserId) recipients.add(employee.employment.supervisorUserId);
    // Super Admins too (user decision 1 Dec 2026); the shared manager helper leaves them out.
    const superAdmins = await this.prisma.userRole.findMany({
      where: { role: { systemKey: SYSTEM_ROLE.SUPER_ADMIN, deletedAt: null, isActive: true } },
      select: { userId: true },
    });
    for (const s of superAdmins) recipients.add(s.userId);
    // Anyone just asked to approve it has that notice instead of this one.
    if (complianceTypeId) {
      for (const id of await this.review.approversTold(employeeId, complianceTypeId)) recipients.delete(id);
    }
    if (!recipients.size) return;

    const typeName = complianceTypeId
      ? (await this.prisma.complianceType.findFirst({ where: { id: complianceTypeId }, select: { name: true } }))?.name
      : null;

    await this.notifications.notifyUsers({
      recipientUserIds: [...recipients],
      type: NotificationType.EMPLOYEE_DOCUMENT_UPLOADED,
      module: NotificationModule.EMPLOYEE,
      title: 'Document uploaded from the carer app',
      message: `${carerName} uploaded "${documentName}"${typeName ? ` (${typeName})` : ''} from the app.`,
      recordType: 'EmployeeDocument',
      recordId: documentId,
      metadata: { employeeId, href: `/employee/${employeeId}/edit?tab=documents`, source: CARER_APP_DOCUMENT_TAG },
    });
  }
}
