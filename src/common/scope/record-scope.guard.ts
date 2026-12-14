import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { RequestUser } from '../decorators/current-user.decorator';
import { OrgScopeService } from '../org-scope/org-scope.service';
import type { OrgScope } from '../org-scope/org-scope.types';
import { RECORD_SCOPE_KEY, type RecordScopeRule, type RecordScopeSource } from './record-scope.decorator';

export const ORGANISATION_RECORD_MESSAGE =
  'This covers every branch. Your access is limited to your own branches; an administrator can grant organisation-wide access.';

/** The rules declared for a route (method rule replaces class rule). */
export function recordScopeRulesFor(reflector: Reflector, handler: object, cls: object): RecordScopeRule[] | undefined {
  return reflector.getAllAndOverride<RecordScopeRule[] | undefined>(RECORD_SCOPE_KEY, [handler as never, cls as never]);
}

/**
 * Enforces the `@RecordScope` rules of a route (see record-scope.decorator.ts). Must be listed after
 * `JwtAuthGuard` and `PermissionsGuard` so the user is known; with a rule and no user it refuses.
 */
@Injectable()
export class RecordScopeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly orgScope: OrgScopeService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rules = recordScopeRulesFor(this.reflector, context.getHandler(), context.getClass());
    if (!rules?.length) return true;

    const req = context.switchToHttp().getRequest();
    const user = req.user as RequestUser | undefined;
    if (!user) throw new UnauthorizedException();
    // Branch-scoped office records are for staff; carer app and portal sessions have their own routes.
    if (user.accountKind === 'employee' || user.accountKind === 'service_user') {
      throw new ForbiddenException('Staff access required');
    }

    const scope = this.orgScope.fromRequestUser(user);
    for (const rule of rules) {
      await this.check(rule, scope, user, req);
    }
    return true;
  }

  private async check(
    rule: RecordScopeRule,
    scope: OrgScope,
    user: RequestUser,
    req: Record<RecordScopeSource, Record<string, unknown> | undefined>,
  ): Promise<void> {
    switch (rule.kind) {
      case 'filteredInService':
      case 'organisationReference':
        return;

      case 'organisation': {
        if (scope.locationIds === null) return;
        const permissions = rule.permission === undefined ? [] : [rule.permission].flat();
        if (permissions.some((p) => (user.permissions ?? []).includes(p))) return;
        throw new ForbiddenException(rule.message ?? ORGANISATION_RECORD_MESSAGE);
      }

      case 'branchList': {
        if (scope.locationIds === null) return;
        if (rule.organisationPermission && (user.permissions ?? []).includes(rule.organisationPermission)) return;
        const locationId = req.query?.[rule.key ?? 'locationId'];
        if (typeof locationId !== 'string' || !locationId) {
          throw new ForbiddenException('Choose one of your branches: your access is limited to your own branches.');
        }
        this.orgScope.assertLocationAccess(scope, locationId);
        return;
      }

      case 'serviceUser':
      case 'enquiry':
      case 'referralEmail':
      case 'location':
      case 'employee':
      case 'employeeDocument':
      case 'bodyMapRecord':
      case 'bodyMapMarker':
      case 'serviceUserArea':
      case 'funder':
      case 'chargeCard':
      case 'payCard':
      case 'employeeFunderPayAssignment':
      case 'approvalRequest': {
        // Company-wide users are never restricted; skip the lookups (existence is the service's job).
        if (scope.locationIds === null) return;
        const source = rule.source ?? 'params';
        const raw = req[source]?.[rule.key];
        if (raw === undefined || raw === null || raw === '') {
          if (rule.optional) return;
          throw new NotFoundException('Resource not found');
        }
        if (typeof raw !== 'string') throw new NotFoundException('Resource not found');
        if (rule.kind === 'serviceUser') return this.orgScope.assertServiceUserInScope(scope, raw);
        if (rule.kind === 'enquiry') return this.orgScope.assertEnquiryInScope(scope, raw);
        if (rule.kind === 'referralEmail') return this.orgScope.assertReferralEmailInScope(scope, raw);
        if (rule.kind === 'serviceUserArea') return this.orgScope.assertServiceUserAreaInScope(scope, raw);
        if (rule.kind === 'employee') return this.orgScope.assertEmployeeInScope(scope, raw);
        if (rule.kind === 'employeeDocument') return this.orgScope.assertEmployeeDocumentInScope(scope, raw);
        if (rule.kind === 'bodyMapRecord') return this.orgScope.assertBodyMapRecordInScope(scope, raw);
        if (rule.kind === 'bodyMapMarker') return this.orgScope.assertBodyMapMarkerInScope(scope, raw);
        if (rule.kind === 'funder') return this.orgScope.assertFunderInScope(scope, raw, rule.access);
        if (rule.kind === 'chargeCard') return this.orgScope.assertChargeCardInScope(scope, raw, rule.access);
        if (rule.kind === 'payCard') return this.orgScope.assertPayCardInScope(scope, raw, rule.access);
        if (rule.kind === 'approvalRequest') return this.orgScope.assertApprovalRequestInScope(scope, raw);
        if (rule.kind === 'employeeFunderPayAssignment') {
          return this.orgScope.assertEmployeeFunderPayAssignmentInScope(scope, raw);
        }
        this.orgScope.assertLocationAccess(scope, raw);
        return;
      }
    }
  }
}
