import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { OrgScopeType } from '../org-scope/org-scope.types';

export type AccountKind = 'user' | 'temporary_inspector' | 'service_user' | 'employee';

export type RequestUser = {
  id: string;
  /** The signed-in device (office website and Care app sign-ins), for signing out just this one. */
  sessionId?: string;
  email: string;
  /** Display names of the roles held: for showing and auditing only, never for deciding privilege. */
  roles: string[];
  /**
   * System keys of the built-in roles held (`identity.Role.systemKey`, e.g. SUPER_ADMIN): the only role
   * identity used for privilege (QA-V4-001). Absent or empty = holds no built-in role.
   */
  roleKeys?: string[];
  permissions: string[];
  accountKind: AccountKind;
  /** Populated for `temporary_inspector` sessions (for `/auth/me` and audits). */
  firstName?: string;
  lastName?: string;
  username?: string;
  /**
   * Temporary inspector sessions: the chosen service users (empty = all) and when the access ends. Enforced in
   * JwtAuthGuard (temporary-inspectors/inspector-access.ts) and by the service user list.
   */
  inspectorAccess?: { serviceUserIds: string[]; validTo: string };
  /** Populated for `service_user` portal sessions. */
  serviceUserId?: string;
  /** Populated for `employee` app sessions. */
  employeeId?: string;
  preferredName?: string | null;
  profilePhotoUrl?: string | null;
  /**
   * null/undefined = unrestricted header locations (company/platform scope).
   * string[] = restrict picker and server-side list/detail queries.
   */
  assignedLocationIds?: string[] | null;
  /** Display names for assigned branches (header); null when unrestricted. */
  assignedLocations?: Array<{ id: string; name: string }> | null;
  /** Organizational scope type derived from identity roles. */
  scopeType?: OrgScopeType;
};

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestUser | undefined => {
    const req = ctx.switchToHttp().getRequest();
    return req.user;
  },
);
