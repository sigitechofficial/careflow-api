import type { PrismaService } from '../prisma/prisma.service';

/**
 * Which ready-made policies and surveys were adopted for which mock inspection topic. The organisation
 * has one copy of each (adopting again reuses it), but a topic shows it as adopted only once it has been
 * adopted for that topic, so adopting for one topic does not mark it adopted in the others.
 */
export type TopicAdoptionKind = 'POLICY' | 'SURVEY';

/** The topic a ready-made inspection code stands for; '' for an inspection of every statement. */
export const topicOf = (templateCode?: string) => templateCode ?? '';

/** The ready-made ids adopted for a topic. */
export async function topicAdoptedIds(
  prisma: PrismaService,
  kind: TopicAdoptionKind,
  templateCode?: string,
): Promise<Set<string>> {
  const rows = await prisma.cqcMockTopicAdoption.findMany({
    where: { topicCode: topicOf(templateCode), kind },
    select: { libraryId: true },
  });
  return new Set(rows.map((r) => r.libraryId));
}

/** Record ready-made ids as adopted for a topic (already recorded ones are left as they are). */
export async function linkTopicAdoptions(
  prisma: PrismaService,
  kind: TopicAdoptionKind,
  templateCode: string | undefined,
  libraryIds: string[],
  userId: string,
): Promise<void> {
  if (!libraryIds.length) return;
  await prisma.cqcMockTopicAdoption.createMany({
    data: libraryIds.map((libraryId) => ({
      topicCode: topicOf(templateCode),
      kind,
      libraryId,
      createdById: userId,
    })),
    skipDuplicates: true,
  });
}

/**
 * Undo adopting a ready-made id for a topic. `usedByOtherTopics` says whether another topic still has it
 * adopted, in which case the organisation's copy must be kept.
 */
export async function unlinkTopicAdoption(
  prisma: PrismaService,
  kind: TopicAdoptionKind,
  templateCode: string | undefined,
  libraryId: string,
): Promise<{ usedByOtherTopics: boolean }> {
  await prisma.cqcMockTopicAdoption.deleteMany({
    where: { topicCode: topicOf(templateCode), kind, libraryId },
  });
  const others = await prisma.cqcMockTopicAdoption.count({
    where: { kind, libraryId },
  });
  return { usedByOtherTopics: others > 0 };
}
