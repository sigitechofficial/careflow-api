import { Injectable, Logger, Optional } from '@nestjs/common';
import { MailService } from '../mail/mail.service';
import { ORGANISATION_GENERAL_SETTINGS_ID } from '../organisation-general-settings/organisation-general-settings.constants';
import { PrismaService } from '../prisma/prisma.service';

/**
 * SET-2: "Email an employee when they become active" (General settings › Employee).
 * Asked after the save, whichever screen changed the status. Only a real change from Inactive to Active counts: a
 * first status, or Active saved again, sends nothing. It never fails the save.
 */
@Injectable()
export class EmployeeBecameActive {
  private readonly logger = new Logger(EmployeeBecameActive.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mail?: MailService,
  ) {}

  async afterStatusChange(
    employeeId: string,
    before: string | null | undefined,
    after: string | null | undefined,
  ): Promise<void> {
    if (!before || !after || before === after) return;
    try {
      const statuses = await this.prisma.employeeStatus.findMany({
        where: { id: { in: [before, after] } },
        select: { id: true, name: true },
      });
      const name = (id: string) => statuses.find((s) => s.id === id)?.name.trim().toLowerCase();
      if (name(before) !== 'inactive' || name(after) !== 'active') return;
      await this.email(employeeId);
    } catch (e) {
      this.warn(e);
    }
  }

  /** The record itself was switched back on. */
  async afterReactivated(employeeId: string): Promise<void> {
    try {
      await this.email(employeeId);
    } catch (e) {
      this.warn(e);
    }
  }

  private warn(e: unknown) {
    this.logger.warn(`Could not email an employee that they are active: ${e instanceof Error ? e.message : String(e)}`);
  }

  private async email(employeeId: string): Promise<void> {
    if (!this.mail) return;
    const settings = await this.prisma.organisationGeneralSettings.findUnique({
      where: { id: ORGANISATION_GENERAL_SETTINGS_ID },
      select: { sendEmailWhenEmployeeActive: true },
    });
    if (!settings?.sendEmailWhenEmployeeActive) return;
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, deletedAt: null, isActive: true },
      select: { personalDetail: { select: { firstName: true, email: true, status: { select: { name: true } } } } },
    });
    const to = employee?.personalDetail?.email?.trim();
    if (!to || employee?.personalDetail?.status?.name.trim().toLowerCase() === 'inactive') return;
    await this.mail.send({
      kind: 'employee-active',
      to,
      subject: 'Your staff record is active',
      text:
        `Hi ${employee?.personalDetail?.firstName?.trim() || 'there'},\n\n` +
        `Your staff record is now active, so the office can give you visits.\n` +
        `If you don’t recognise this, please contact your manager.\n`,
    });
  }
}
