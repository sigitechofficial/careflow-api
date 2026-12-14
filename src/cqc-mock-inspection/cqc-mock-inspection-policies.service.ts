import { BadRequestException, Injectable } from '@nestjs/common';
import { PolicyStatus } from '@prisma/client';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { PrismaService } from '../prisma/prisma.service';
import { PolicyLibraryService } from '../policies/policy-library.service';
import { readTemplateStatements } from './cqc-mock-inspection.service';
import {
  linkTopicAdoptions,
  topicAdoptedIds,
  unlinkTopicAdoption,
} from './cqc-mock-topic-adoption.util';

/** A ready-made policy a quality statement relies on. */
export type StatementPolicy = {
  /** The ready-made (library) policy. */
  id: string;
  reference: string;
  title: string;
  documentType: string;
  categoryName: string | null;
  /** The organisation's own copy, when adopted. */
  adoptedPolicyId: string | null;
  /** The adopted copy's status (ARCHIVED when it is no longer in use). */
  adoptedStatus: PolicyStatus | null;
  /** The adopted copy is a draft that was never published, so adopting can be undone (it is deleted). */
  canUndoAdopt: boolean;
};

/**
 * Ready-made policies by quality statement, for mock inspections: the policies an inspector would
 * expect to see behind each statement. The links are part of the mock inspection library
 * (statement-guidance.json `policies`, stored with each template's statements; a topic template
 * may choose its own for a statement); titles and whether the organisation has adopted each policy
 * come from the policy library.
 */
@Injectable()
export class CqcMockInspectionPoliciesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly library: PolicyLibraryService,
  ) {}

  /**
   * Statement code → ready-made policies for it, in the order listed. With a ready-made inspection's
   * code, the ones that inspection chose for its statements; otherwise each statement's usual ones
   * (from the first template in display order that has it, a full inspection).
   */
  async byStatement(
    templateCode?: string,
  ): Promise<{ data: Record<string, StatementPolicy[]> }> {
    const [templates, library] = await Promise.all([
      this.prisma.cqcMockInspectionTemplate.findMany({
        where: templateCode
          ? { code: templateCode, retiredAt: null }
          : { retiredAt: null },
        select: { statements: true },
        orderBy: [{ displayOrder: 'asc' }, { code: 'asc' }],
      }),
      this.library.list(),
    ]);
    const byRef = new Map(library.data.map((p) => [p.reference, p]));
    const adoptedIds = library.data.flatMap((p) =>
      p.adoptedPolicyId ? [p.adoptedPolicyId] : [],
    );
    const adopted = adoptedIds.length
      ? await this.prisma.policyDocument.findMany({
          where: { id: { in: adoptedIds } },
          select: {
            id: true,
            status: true,
            versions: { select: { status: true } },
          },
        })
      : [];
    // Same rule as deleting a policy: only a draft that was never published can be deleted.
    const adoptedById = new Map(
      adopted.map((d) => [
        d.id,
        {
          status: d.status,
          canUndo:
            d.status === PolicyStatus.DRAFT &&
            d.versions.length > 0 &&
            d.versions.every((v) => v.status === PolicyStatus.DRAFT),
        },
      ]),
    );
    const refsByStatement = new Map<string, string[]>();
    for (const t of templates) {
      for (const s of readTemplateStatements(t.statements)) {
        if (!refsByStatement.has(s.code))
          refsByStatement.set(s.code, s.guidance?.policies ?? []);
      }
    }
    const out: Record<string, StatementPolicy[]> = {};
    for (const [code, refs] of refsByStatement) {
      const policies = refs.flatMap((ref) => {
        const p = byRef.get(ref);
        return p
          ? [
              {
                id: p.id,
                reference: p.reference,
                title: p.title,
                documentType: p.documentType,
                categoryName: p.category?.name ?? null,
                adoptedPolicyId: p.adoptedPolicyId,
                adoptedStatus: p.adoptedPolicyId
                  ? (adoptedById.get(p.adoptedPolicyId)?.status ?? null)
                  : null,
                canUndoAdopt: p.adoptedPolicyId
                  ? (adoptedById.get(p.adoptedPolicyId)?.canUndo ?? false)
                  : false,
              },
            ]
          : [];
      });
      if (policies.length) out[code] = policies;
    }
    return { data: out };
  }

  /**
   * As byStatement, but a policy shows as adopted only when it was adopted for this inspection topic
   * (cqc-mock-topic-adoption.util.ts), so adopting it for another topic does not mark it here.
   */
  async forTopic(
    templateCode?: string,
  ): Promise<{ data: Record<string, StatementPolicy[]> }> {
    const [{ data }, adoptedHere] = await Promise.all([
      this.byStatement(templateCode),
      topicAdoptedIds(this.prisma, 'POLICY', templateCode),
    ]);
    for (const list of Object.values(data)) {
      for (const [i, p] of list.entries()) {
        if (!adoptedHere.has(p.id))
          list[i] = {
            ...p,
            adoptedPolicyId: null,
            adoptedStatus: null,
            canUndoAdopt: false,
          };
      }
    }
    return { data };
  }

  /**
   * Adopt ready-made policies for an inspection topic: each becomes the organisation's draft (or, already
   * adopted, its existing copy is used) and is recorded as adopted for the topic. Only policies the topic
   * suggests can be adopted from it.
   */
  async adoptForTopic(
    user: RequestUser,
    templateCode: string | undefined,
    ids: string[],
    meta?: RequestAuditMeta,
  ) {
    const { data: suggested } = await this.byStatement(templateCode);
    const inTopic = new Set(
      Object.values(suggested).flatMap((list) => list.map((p) => p.id)),
    );
    if (ids.some((id) => !inTopic.has(id)))
      throw new BadRequestException(
        'Some policies are not suggested for this inspection',
      );
    const result = await this.library.adopt(user, ids, meta);
    const { created, skipped } = result.data;
    const existing = skipped.filter((s) => s.reason === 'Already adopted');
    await linkTopicAdoptions(
      this.prisma,
      'POLICY',
      templateCode,
      [...created, ...existing].map((p) => p.libraryId),
      user.id,
    );
    return {
      message: result.message,
      data: {
        created,
        /** Already the organisation's policy: now adopted for this topic too. */
        linked: existing.map(({ libraryId, reference, title }) => ({
          libraryId,
          reference,
          title,
        })),
        skipped: skipped.filter((s) => s.reason !== 'Already adopted'),
      },
    };
  }

  /** Undo adopting a ready-made policy for an inspection topic (the caller deletes the copy when no other topic has it). */
  undoForTopic(templateCode: string | undefined, libraryId: string) {
    return unlinkTopicAdoption(this.prisma, 'POLICY', templateCode, libraryId);
  }
}
