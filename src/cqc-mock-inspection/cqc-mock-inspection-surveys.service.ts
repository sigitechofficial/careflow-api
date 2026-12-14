import { BadRequestException, Injectable } from '@nestjs/common';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { PrismaService } from '../prisma/prisma.service';
import { CqcFrameworkService } from '../cqc-evidence/cqc-framework.service';
import { matchStatements } from '../cqc-evidence/cqc-statement-match.util';
import { SurveyLibraryService } from '../surveys/survey-library.service';
import { readTemplateStatements } from './cqc-mock-inspection.service';
import {
  linkTopicAdoptions,
  topicAdoptedIds,
  unlinkTopicAdoption,
} from './cqc-mock-topic-adoption.util';

/** A ready-made survey that gathers evidence for a quality statement. */
export type StatementSurvey = {
  id: string;
  reference: string | null;
  title: string;
  respondents: string;
  audience: string;
  groupName: string;
  /** The organisation's own template made from it, when adopted. */
  adoptedTemplateId: string | null;
  /** How many quality statements the survey covers: fewer means it is more about this one. */
  statementCount: number;
};

/**
 * Ready-made surveys by quality statement, for mock inspections: which surveys ask people, families,
 * staff or partners about each statement. Statements are matched from the survey library's own
 * labels with the same rules CQC evidence uses (cqc-statement-match.util.ts). A topic template may
 * choose its own surveys for a statement instead.
 */
@Injectable()
export class CqcMockInspectionSurveysService {
  constructor(
    private readonly library: SurveyLibraryService,
    private readonly framework: CqcFrameworkService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Statement code → ready-made surveys for it, most specific first. With a ready-made inspection's
   * code, a statement it chose surveys for gets those, in its order (none when it chose none).
   */
  async byStatement(
    templateCode?: string,
  ): Promise<{ data: Record<string, StatementSurvey[]> }> {
    const [library, framework, template] = await Promise.all([
      this.library.list(),
      this.framework.active(),
      templateCode
        ? this.prisma.cqcMockInspectionTemplate.findFirst({
            where: { code: templateCode, retiredAt: null },
            select: { statements: true },
          })
        : null,
    ]);
    const out: Record<string, StatementSurvey[]> = {};
    const byRef = new Map<string, StatementSurvey>();
    for (const s of library.data) {
      const { matched } = matchStatements(
        s.cqc?.qualityStatements ?? [],
        framework.statements,
      );
      const row: StatementSurvey = {
        id: s.id,
        reference: s.reference ?? null,
        title: s.title,
        respondents: s.respondents,
        audience: s.audience,
        groupName: s.group.name,
        adoptedTemplateId: s.adoptedTemplateId,
        statementCount: matched.length,
      };
      if (s.reference) byRef.set(s.reference, row);
      for (const st of matched) (out[st.code] ??= []).push(row);
    }
    // Most specific first: a survey about a few statements says more about each of them.
    for (const list of Object.values(out)) {
      list.sort(
        (a, b) =>
          a.statementCount - b.statementCount ||
          (a.reference ?? '').localeCompare(b.reference ?? ''),
      );
    }
    for (const st of readTemplateStatements(template?.statements)) {
      const refs = st.guidance?.surveys;
      if (!refs) continue;
      const chosen = refs.flatMap((ref) => byRef.get(ref) ?? []);
      if (chosen.length) out[st.code] = chosen;
      else delete out[st.code];
    }
    return { data: out };
  }

  /**
   * As byStatement, but a survey shows as adopted only when it was adopted for this inspection topic
   * (cqc-mock-topic-adoption.util.ts), so adopting it for another topic does not mark it here.
   */
  async forTopic(
    templateCode?: string,
  ): Promise<{ data: Record<string, StatementSurvey[]> }> {
    const [{ data }, adoptedHere] = await Promise.all([
      this.byStatement(templateCode),
      topicAdoptedIds(this.prisma, 'SURVEY', templateCode),
    ]);
    for (const list of Object.values(data)) {
      for (const [i, s] of list.entries()) {
        if (!adoptedHere.has(s.id)) list[i] = { ...s, adoptedTemplateId: null };
      }
    }
    return { data };
  }

  /**
   * Adopt ready-made surveys for an inspection topic: each becomes one of the organisation's templates
   * (or, already adopted, its existing template is used) and is recorded as adopted for the topic. Only
   * surveys the topic suggests can be adopted from it.
   */
  async adoptForTopic(
    user: RequestUser,
    templateCode: string | undefined,
    ids: string[],
    meta?: RequestAuditMeta,
  ) {
    const { data: suggested } = await this.byStatement(templateCode);
    const inTopic = new Set(
      Object.values(suggested).flatMap((list) => list.map((s) => s.id)),
    );
    if (ids.some((id) => !inTopic.has(id)))
      throw new BadRequestException(
        'Some surveys are not suggested for this inspection',
      );
    const result = await this.library.adopt(user, ids, meta);
    const { created, skipped } = result.data;
    const existing = skipped.filter((s) => s.reason === 'Already adopted');
    await linkTopicAdoptions(
      this.prisma,
      'SURVEY',
      templateCode,
      [...created, ...existing].map((s) => s.libraryId),
      user.id,
    );
    return {
      message: result.message,
      data: {
        created,
        /** Already one of the organisation's templates: now adopted for this topic too. */
        linked: existing.map(({ libraryId, reference, title }) => ({
          libraryId,
          reference,
          title,
        })),
        skipped: skipped.filter((s) => s.reason !== 'Already adopted'),
      },
    };
  }

  /** Undo adopting a ready-made survey for an inspection topic (the caller removes the template when no other topic has it). */
  undoForTopic(templateCode: string | undefined, libraryId: string) {
    return unlinkTopicAdoption(this.prisma, 'SURVEY', templateCode, libraryId);
  }
}
