import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { MedicationOrder, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import { requiredDateOnly } from '../common/utils/date-only.util';
import { operationalTodayIso } from '../common/utils/operational-day.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { loadMarTimeZone } from '../medications/mar-due-time.util';
import type { CancelMedicationOrderDto, CreateMedicationOrderDto, ReceiveMedicationOrderDto } from './dto/medication-order.dto';

/**
 * M-2: orders placed with the pharmacy. An order is outstanding until it is marked received or cancelled.
 * Receiving it does not add stock: the quantity of each medicine is recorded as a delivery, where it is counted.
 */
@Injectable()
export class MedicationOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
  ) {}

  private async today() {
    return operationalTodayIso(new Date(), await loadMarTimeZone(this.prisma));
  }

  async list(serviceUserId: string) {
    const rows = await this.prisma.medicationOrder.findMany({
      where: { serviceUserId },
      orderBy: [{ orderedOn: 'desc' }, { createdAt: 'desc' }],
    });
    return { data: rows };
  }

  async create(userId: string, serviceUserId: string, dto: CreateMedicationOrderDto, meta: RequestAuditMeta) {
    const orderedOn = requiredDateOnly(dto.orderedOn, 'The order date');
    const dueOn = requiredDateOnly(dto.dueOn, 'The due date');
    if (dto.orderedOn > (await this.today())) throw new BadRequestException('The order date cannot be in the future');
    if (dto.dueOn < dto.orderedOn) throw new BadRequestException('The due date cannot be before the order date');
    const found = await this.prisma.serviceUserMedication.count({
      where: { id: { in: dto.medicationIds }, serviceUserId, deletedAt: null },
    });
    if (found !== dto.medicationIds.length) throw new BadRequestException('Some of these medicines are not on this person’s record');
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.medicationOrder.create({
        data: {
          serviceUserId,
          medicationIds: dto.medicationIds,
          pharmacyName: dto.pharmacyName,
          orderedOn,
          dueOn,
          notes: dto.notes || null,
          createdById: userId,
        },
      });
      await this.log(tx, AuditAction.MEDICATION_ORDER_PLACED, userId, created, null, meta);
      return created;
    });
    return { message: 'Order recorded', data: row };
  }

  async receive(userId: string, serviceUserId: string, id: string, dto: ReceiveMedicationOrderDto, meta: RequestAuditMeta) {
    const order = await this.outstanding(serviceUserId, id);
    const receivedOn = requiredDateOnly(dto.receivedOn, 'The date received');
    if (dto.receivedOn > (await this.today())) throw new BadRequestException('The date received cannot be in the future');
    if (receivedOn < order.orderedOn) throw new BadRequestException('The date received cannot be before the order date');
    const data = { receivedOn, receivedNotes: dto.notes || null, receivedById: userId };
    return { message: 'Order received', data: await this.close(order, data, AuditAction.MEDICATION_ORDER_RECEIVED, userId, meta) };
  }

  async cancel(userId: string, serviceUserId: string, id: string, dto: CancelMedicationOrderDto, meta: RequestAuditMeta) {
    const order = await this.outstanding(serviceUserId, id);
    const data = { cancelledAt: new Date(), cancelReason: dto.reason, cancelledById: userId };
    return { message: 'Order cancelled', data: await this.close(order, data, AuditAction.MEDICATION_ORDER_CANCELLED, userId, meta) };
  }

  private async outstanding(serviceUserId: string, id: string): Promise<MedicationOrder> {
    const order = await this.prisma.medicationOrder.findFirst({ where: { id, serviceUserId } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.receivedOn) throw new BadRequestException('This order has already been received');
    if (order.cancelledAt) throw new BadRequestException('This order was cancelled');
    return order;
  }

  private close(
    order: MedicationOrder,
    data: Prisma.MedicationOrderUncheckedUpdateInput,
    action: AuditAction,
    userId: string,
    meta: RequestAuditMeta,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Only while it is still outstanding, so two people closing it at once cannot both succeed.
      const done = await tx.medicationOrder.updateMany({ where: { id: order.id, receivedOn: null, cancelledAt: null }, data });
      if (done.count !== 1) throw new BadRequestException('This order has already been received or cancelled');
      const next = await tx.medicationOrder.findUniqueOrThrow({ where: { id: order.id } });
      await this.log(tx, action, userId, next, order, meta);
      return next;
    });
  }

  private log(
    tx: Prisma.TransactionClient,
    action: AuditAction,
    userId: string,
    row: MedicationOrder,
    before: MedicationOrder | null,
    meta: RequestAuditMeta,
  ) {
    return this.audit.logAudit({
      tx,
      userId,
      module: AuditModule.MEDICATION,
      action,
      recordType: 'MedicationOrder',
      recordId: row.id,
      oldValues: before ? auditSnapshot(before) : undefined,
      newValues: auditSnapshot(row),
      metadata: { serviceUserId: row.serviceUserId },
      ...meta,
    });
  }
}
