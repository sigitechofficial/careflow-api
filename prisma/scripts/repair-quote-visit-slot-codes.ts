/**
 * A2 repair: visits made from an accepted quote before the fix were saved as slot codes `Q1`,
 * `Q2`, `Q1-1` … with no time slot. The visit plan editor never showed them, and the rota and the
 * carer app named them "Q1".
 *
 * For every visit plan row whose code is `Q<n>` or `Q<n>-<m>` this:
 *  - puts it in the time slot whose window holds its start time, with the editor's code style
 *    (MORNING, MORNING__2, …), or under "Other visits" (OTHER-1, …) when no window covers it;
 *  - gives it the quote visit's name (pattern n of the plan's source quote version, e.g.
 *    "Morning call") when it has none;
 *  - renames its rota visits from "Q1" to that name (ScheduledVisit.visitName and the
 *    "Q1 — Name" job name).
 *
 * Idempotent: once a row is re-coded it no longer matches, so a second run changes nothing.
 * Dry run by default; pass --apply to write. Each plan is repaired in one transaction.
 *
 *   npx ts-node --transpile-only prisma/scripts/repair-quote-visit-slot-codes.ts          # dry run
 *   npx ts-node --transpile-only prisma/scripts/repair-quote-visit-slot-codes.ts --apply
 */
import { PrismaClient } from '@prisma/client';
import {
  OTHER_VISITS_SLOT_CODE,
  nextVisitSlotCode,
  normalizeVisitPlanSlotCode,
  roundForStartTime,
} from '../../src/service-user-visit-plans/visit-plan-slot-defaults';

const QUOTE_CODE = /^Q(\d+)(?:-(\d+))?$/;
const apply = process.argv.includes('--apply');
const prisma = new PrismaClient();

async function main() {
  const rounds = await prisma.medicationAdministrationRound.findMany({
    where: { deletedAt: null, isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { code: true, name: true, windowStart: true, windowEnd: true },
  });
  const plans = await prisma.serviceUserVisitPlan.findMany({
    where: { slots: { some: { slotCode: { startsWith: 'Q' } } } },
    select: {
      id: true,
      status: true,
      serviceUserId: true,
      sourceEnquiryQuotationVersionId: true,
      slots: {
        orderBy: [{ sortOrder: 'asc' }, { slotCode: 'asc' }],
        select: {
          id: true,
          slotCode: true,
          plannedStartTime: true,
          visitName: true,
          medicationRoundCode: true,
        },
      },
    },
  });

  let rowsFixed = 0;
  let visitsRenamed = 0;
  let jobsRenamed = 0;
  for (const plan of plans) {
    const quoteRows = plan.slots.filter((s) => QUOTE_CODE.test(s.slotCode));
    if (!quoteRows.length) continue;
    const patterns = plan.sourceEnquiryQuotationVersionId
      ? await prisma.enquiryQuotationVisitPattern.findMany({
          where: { versionId: plan.sourceEnquiryQuotationVersionId },
          orderBy: { sortOrder: 'asc' },
          select: { label: true },
        })
      : [];
    const taken = new Set(
      plan.slots
        .filter((s) => !QUOTE_CODE.test(s.slotCode))
        .map((s) => s.slotCode),
    );
    let otherCount = [...taken].filter((c) =>
      c.startsWith(`${OTHER_VISITS_SLOT_CODE}-`),
    ).length;

    const changes = quoteRows.map((row) => {
      const m = QUOTE_CODE.exec(row.slotCode)!;
      const round = roundForStartTime(rounds, row.plannedStartTime);
      const roundCode = round ? normalizeVisitPlanSlotCode(round.code) : null;
      const slotCode = roundCode
        ? nextVisitSlotCode(roundCode, taken)
        : `${OTHER_VISITS_SLOT_CODE}-${++otherCount}`;
      taken.add(slotCode);
      const visitName =
        row.visitName?.trim() ||
        patterns[Number(m[1]) - 1]?.label?.trim() ||
        null;
      return {
        row,
        slotCode,
        medicationRoundCode: roundCode ?? slotCode,
        visitName,
      };
    });

    console.log(
      `Plan ${plan.id} (${plan.status}, service user ${plan.serviceUserId}):`,
    );
    for (const c of changes) {
      console.log(
        `  ${c.row.slotCode} ${c.row.plannedStartTime} → ${c.slotCode} (time slot ${c.medicationRoundCode}), name "${c.visitName ?? '(time slot name)'}"`,
      );
    }
    if (!apply) continue;

    await prisma.$transaction(async (tx) => {
      // Move the old codes out of the way first: the new codes may swap with each other
      // (@@unique visitPlanId + slotCode).
      for (const c of changes) {
        await tx.visitPlanSlot.update({
          where: { id: c.row.id },
          data: { slotCode: `__repair_${c.row.id}` },
        });
      }
      for (const c of changes) {
        await tx.visitPlanSlot.update({
          where: { id: c.row.id },
          data: {
            slotCode: c.slotCode,
            medicationRoundCode: c.medicationRoundCode,
            visitName: c.visitName,
          },
        });
        rowsFixed += 1;
        const newName =
          c.visitName ??
          rounds.find(
            (r) => normalizeVisitPlanSlotCode(r.code) === c.medicationRoundCode,
          )?.name;
        if (!newName) continue;
        const visits = await tx.scheduledVisit.findMany({
          where: { visitPlanSlotId: c.row.id, visitName: c.row.slotCode },
          select: { id: true, scheduledJobId: true },
        });
        if (!visits.length) continue;
        const renamed = await tx.scheduledVisit.updateMany({
          where: { id: { in: visits.map((v) => v.id) } },
          data: { visitName: newName },
        });
        visitsRenamed += renamed.count;
        const jobs = await tx.scheduledJob.findMany({
          where: {
            id: { in: [...new Set(visits.map((v) => v.scheduledJobId))] },
            jobName: { startsWith: `${c.row.slotCode} — ` },
          },
          select: { id: true, jobName: true },
        });
        for (const job of jobs) {
          await tx.scheduledJob.update({
            where: { id: job.id },
            data: {
              jobName: `${newName}${job.jobName.slice(c.row.slotCode.length)}`,
            },
          });
          jobsRenamed += 1;
        }
      }
    });
  }
  console.log(
    apply
      ? `Done: ${rowsFixed} visit rows re-coded, ${visitsRenamed} rota visits and ${jobsRenamed} rota jobs renamed.`
      : `Dry run: ${plans.length} plan(s) checked. Pass --apply to write.`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
