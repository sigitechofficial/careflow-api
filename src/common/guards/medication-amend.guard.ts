import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { isSuperAdmin } from '../auth/system-roles';
import type { RequestUser } from '../decorators/current-user.decorator';

/**
 * SET-2: General settings › Optional › "Roles that can change medicines". Applies to every change to a person's
 * medicines, dose times and packs (reading is never limited), on top of the usual permissions. No role chosen =
 * anyone with the permission. A Super Admin can always change medicines, so nobody can be locked out.
 */
@Injectable()
export class MedicationAmendGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ method: string; user?: RequestUser }>();
    if (req.method === 'GET' || !req.user || isSuperAdmin(req.user)) return true;
    const row = await this.prisma.organisationGeneralSettings.findFirst({ select: { optionalMedicationAmendRoles: true } });
    const chosen = Array.isArray(row?.optionalMedicationAmendRoles)
      ? row.optionalMedicationAmendRoles.filter((r): r is string => typeof r === 'string')
      : [];
    if (!chosen.length) return true;
    const held = await this.prisma.userRole.findFirst({
      where: { userId: req.user.id, roleId: { in: chosen } },
      select: { id: true },
    });
    if (held) return true;
    throw new ForbiddenException(
      'Your role cannot change medicines. An administrator chooses who can in General settings › Optional.',
    );
  }
}
