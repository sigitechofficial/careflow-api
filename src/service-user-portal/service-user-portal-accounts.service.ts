import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { hashPassword } from '../common/utils/password.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { ServiceUserPortalAccountQueryDto } from './dto/service-user-portal-account-query.dto';
import {
  hasPortalSharingAuthorisation,
  loadPortalSharing,
  PORTAL_NO_SHARING_AUTHORISATION_MESSAGE,
  PORTAL_SWITCHED_OFF_MESSAGE,
} from './portal-sharing.util';

export const SU_PORTAL_SESSION_PERMISSION = 'service_user.portal.session' as const;

@Injectable()
export class ServiceUserPortalAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orgScope: OrgScopeService,
  ) {}

  async findByEmailForLogin(email: string) {
    const e = email.trim().toLowerCase();
    if (!e) return null;
    return this.prisma.serviceUserPortalAccount.findFirst({
      where: {
        deletedAt: null,
        isEnabled: true,
        email: { equals: e, mode: 'insensitive' },
      },
      include: {
        serviceUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            preferredName: true,
            profilePhotoUrl: true,
            deletedAt: true,
            isActive: true,
          },
        },
      },
    });
  }

  async findForRefresh(id: string) {
    return this.prisma.serviceUserPortalAccount.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        email: true,
        serviceUserId: true,
        refreshTokenHash: true,
        isEnabled: true,
        deletedAt: true,
        serviceUser: {
          select: { id: true, deletedAt: true, isActive: true },
        },
      },
    });
  }

  async verifyPassword(row: { passwordHash: string }, plain: string): Promise<boolean> {
    return bcrypt.compare(plain, row.passwordHash);
  }

  async setRefreshTokenHash(id: string, refreshTokenHash: string) {
    await this.prisma.serviceUserPortalAccount.update({
      where: { id },
      data: { refreshTokenHash },
    });
  }

  async clearRefreshToken(id: string) {
    await this.prisma.serviceUserPortalAccount.update({
      where: { id },
      data: { refreshTokenHash: null },
    });
  }

  async touchLastLogin(id: string) {
    await this.prisma.serviceUserPortalAccount.update({
      where: { id },
      data: { lastLoginAt: new Date() },
    });
  }

  assertLoginable(row: {
    isEnabled: boolean;
    deletedAt: Date | null;
    serviceUser: { deletedAt: Date | null; isActive: boolean };
  }) {
    if (row.deletedAt) throw new UnauthorizedException('Invalid credentials');
    if (!row.isEnabled) throw new UnauthorizedException('Portal access is not enabled');
    if (row.serviceUser.deletedAt || !row.serviceUser.isActive) {
      throw new UnauthorizedException('Invalid credentials');
    }
  }

  /**
   * SET-2: why this portal account can't be used right now (General settings › Family Portal), or null. Checked at
   * sign-in, refresh and on every portal request, so switching the portal off or stopping a sharing agreement ends
   * access at once.
   */
  async portalRefusal(account: {
    serviceUserId: string;
    email: string;
  }): Promise<string | null> {
    const sharing = await loadPortalSharing(this.prisma);
    if (!sharing.enabled) return PORTAL_SWITCHED_OFF_MESSAGE;
    if (
      sharing.sharingAuthRequired &&
      !(await hasPortalSharingAuthorisation(
        this.prisma,
        account.serviceUserId,
        account.email,
      ))
    ) {
      return PORTAL_NO_SHARING_AUTHORISATION_MESSAGE;
    }
    return null;
  }

  /** Used by JWT strategy on every authenticated portal request. */
  async getAuthContextForJwt(accountId: string): Promise<RequestUser | null> {
    const row = await this.prisma.serviceUserPortalAccount.findFirst({
      where: { id: accountId, deletedAt: null, isEnabled: true },
      select: {
        id: true,
        email: true,
        serviceUserId: true,
        serviceUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            preferredName: true,
            profilePhotoUrl: true,
            deletedAt: true,
            isActive: true,
          },
        },
      },
    });
    if (!row) return null;
    if (row.serviceUser.deletedAt || !row.serviceUser.isActive) return null;
    const refusal = await this.portalRefusal(row);
    if (refusal) throw new UnauthorizedException(refusal);

    return {
      id: row.id,
      email: row.email,
      roles: ['Service User'],
      permissions: [SU_PORTAL_SESSION_PERMISSION],
      accountKind: 'service_user',
      serviceUserId: row.serviceUserId,
      firstName: row.serviceUser.firstName,
      lastName: row.serviceUser.lastName,
      preferredName: row.serviceUser.preferredName,
      profilePhotoUrl: row.serviceUser.profilePhotoUrl,
    };
  }

  /** Portal accounts for the admin screen; a branch-limited user sees only people in their branches (RP-39). */
  async listAdmin(query: ServiceUserPortalAccountQueryDto, actor: RequestUser) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const portalStatus = query.portalStatus ?? 'all';

    const scopeFragment = this.orgScope.serviceUserScopeWhere(this.orgScope.fromRequestUser(actor));
    const baseWhere: Prisma.ServiceUserWhereInput = {
      deletedAt: null,
      isActive: true,
      ...(scopeFragment ? { AND: [scopeFragment as Prisma.ServiceUserWhereInput] } : {}),
    };

    const where: Prisma.ServiceUserWhereInput = { ...baseWhere };

    if (portalStatus === 'not_configured') {
      where.portalAccount = { is: null };
    } else if (portalStatus === 'configured') {
      where.portalAccount = { is: { deletedAt: null } };
    } else if (portalStatus === 'enabled') {
      where.portalAccount = { is: { deletedAt: null, isEnabled: true } };
    } else if (portalStatus === 'disabled') {
      where.portalAccount = { is: { deletedAt: null, isEnabled: false } };
    }

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { preferredName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        {
          portalAccount: {
            is: {
              deletedAt: null,
              email: { contains: search, mode: 'insensitive' },
            },
          },
        },
      ];
    }

    const [total, rows, summaryConfigured, summaryEnabled, summaryNeverLoggedIn, totalActive] =
      await this.prisma.$transaction([
        this.prisma.serviceUser.count({ where }),
        this.prisma.serviceUser.findMany({
          where,
          skip: (page - 1) * limit,
          take: limit,
          orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
          select: {
            id: true,
            firstName: true,
            lastName: true,
            preferredName: true,
            email: true,
            isActive: true,
            portalAccount: {
              where: { deletedAt: null },
              select: {
                email: true,
                isEnabled: true,
                lastLoginAt: true,
              },
            },
          },
        }),
        this.prisma.serviceUserPortalAccount.count({
          where: { deletedAt: null, serviceUser: baseWhere },
        }),
        this.prisma.serviceUserPortalAccount.count({
          where: { deletedAt: null, isEnabled: true, serviceUser: baseWhere },
        }),
        this.prisma.serviceUserPortalAccount.count({
          where: {
            deletedAt: null,
            lastLoginAt: null,
            serviceUser: baseWhere,
          },
        }),
        this.prisma.serviceUser.count({ where: baseWhere }),
      ]);

    const data = rows.map((row) => {
      const account = row.portalAccount;
      return {
        serviceUserId: row.id,
        firstName: row.firstName,
        lastName: row.lastName,
        preferredName: row.preferredName,
        serviceUserEmail: row.email,
        isActive: row.isActive,
        configured: Boolean(account),
        isEnabled: account?.isEnabled ?? false,
        portalEmail: account?.email ?? null,
        lastLoginAt: account?.lastLoginAt?.toISOString() ?? null,
      };
    });

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        hasNextPage: page * limit < total,
        hasPrevPage: page > 1,
        summary: {
          totalActive,
          configured: summaryConfigured,
          enabled: summaryEnabled,
          neverLoggedIn: summaryNeverLoggedIn,
        },
        // SET-2: General settings › Family Portal Enabled (No: nobody can sign in, whatever the account says).
        familyPortalEnabled: (await loadPortalSharing(this.prisma)).enabled,
      },
    };
  }

  async getAdminStatus(serviceUserId: string) {
    await this.ensureServiceUserExists(serviceUserId);
    const row = await this.prisma.serviceUserPortalAccount.findFirst({
      where: { serviceUserId, deletedAt: null },
      select: {
        id: true,
        email: true,
        isEnabled: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    const sharing = await loadPortalSharing(this.prisma);
    // SET-2: what General settings › Family Portal means for this person's portal access.
    const familyPortal = async (email: string | null) => ({
      enabled: sharing.enabled,
      sharingAuthRequired: sharing.sharingAuthRequired,
      sharingAuthorised:
        !sharing.sharingAuthRequired ||
        (email
          ? await hasPortalSharingAuthorisation(
              this.prisma,
              serviceUserId,
              email,
            )
          : false),
    });
    if (!row) {
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: serviceUserId, deletedAt: null },
        select: { email: true },
      });
      return {
        configured: false,
        isEnabled: false,
        email: su?.email ?? null,
        lastLoginAt: null as string | null,
        familyPortal: await familyPortal(su?.email ?? null),
      };
    }
    return {
      configured: true,
      isEnabled: row.isEnabled,
      email: row.email,
      lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
      familyPortal: await familyPortal(row.email),
    };
  }

  async upsertAdmin(
    actorUserId: string,
    serviceUserId: string,
    dto: { isEnabled?: boolean; email?: string },
  ) {
    await this.ensureServiceUserExists(serviceUserId);
    const email = dto.email?.trim().toLowerCase();
    if (email !== undefined && !email) throw new BadRequestException('Email is required');

    const existing = await this.prisma.serviceUserPortalAccount.findFirst({
      where: { serviceUserId, deletedAt: null },
    });
    // SET-2: giving portal access (switching it on, or changing the email while on) follows General settings ›
    // Family Portal. Switching it off is always allowed.
    const willBeEnabled = dto.isEnabled ?? existing?.isEnabled ?? false;
    const finalEmail = email ?? existing?.email;
    const givingAccess =
      willBeEnabled &&
      (!existing?.isEnabled ||
        (email !== undefined && email !== existing.email));
    if (givingAccess && finalEmail)
      await this.assertCanGivePortalAccess(serviceUserId, finalEmail);

    if (!existing) {
      if (!email) throw new BadRequestException('Email is required when enabling portal access');
      try {
        await this.prisma.serviceUserPortalAccount.create({
          data: {
            serviceUserId,
            email,
            passwordHash: await hashPassword(cryptoRandomPlaceholderPassword()),
            isEnabled: dto.isEnabled ?? false,
            createdById: actorUserId,
            updatedById: actorUserId,
          },
        });
        return this.getAdminStatus(serviceUserId);
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          throw new ConflictException('Portal email already in use');
        }
        throw e;
      }
    }

    try {
      await this.prisma.serviceUserPortalAccount.update({
        where: { id: existing.id },
        data: {
          ...(email !== undefined ? { email } : {}),
          ...(dto.isEnabled !== undefined ? { isEnabled: dto.isEnabled } : {}),
          updatedById: actorUserId,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Portal email already in use');
      }
      throw e;
    }
    return this.getAdminStatus(serviceUserId);
  }

  async setPassword(actorUserId: string, serviceUserId: string, password: string) {
    if (password.length < 8) throw new BadRequestException('Password must be at least 8 characters');
    await this.ensureServiceUserExists(serviceUserId);
    const existing = await this.prisma.serviceUserPortalAccount.findFirst({
      where: { serviceUserId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Portal account not configured for this service user');

    const passwordHash = await hashPassword(password);
    await this.prisma.serviceUserPortalAccount.update({
      where: { id: existing.id },
      data: {
        passwordHash,
        refreshTokenHash: null,
        updatedById: actorUserId,
      },
    });
    return { message: 'Portal password updated', data: {} };
  }

  private async assertCanGivePortalAccess(
    serviceUserId: string,
    email: string,
  ) {
    const sharing = await loadPortalSharing(this.prisma);
    if (!sharing.enabled) {
      throw new ForbiddenException(
        'The family portal is switched off. Turn on "Family Portal Enabled" in General settings › Optional to give portal access.',
      );
    }
    if (
      sharing.sharingAuthRequired &&
      !(await hasPortalSharingAuthorisation(this.prisma, serviceUserId, email))
    ) {
      throw new BadRequestException(
        `A sharing authorisation is needed first. Add a sharing agreement for ${email} with the Portal channel (the person's Privacy › Sharing), or use the person's own email.`,
      );
    }
  }

  private async ensureServiceUserExists(serviceUserId: string) {
    const su = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: { id: true },
    });
    if (!su) throw new NotFoundException('Service user not found');
  }
}

function cryptoRandomPlaceholderPassword(): string {
  return `unset_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}
