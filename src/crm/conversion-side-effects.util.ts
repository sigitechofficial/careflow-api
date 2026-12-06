import type { ConversionSideEffectKind, Prisma } from '@prisma/client';

/**
 * RP-13: records a conversion side effect in the caller's (conversion) transaction, once per
 * conversion and kind. Kept apart from ConversionSideEffectsService (which needs QuotationsService)
 * so CrmService can use it without a circular import.
 */
export async function enqueueConversionSideEffect(
  tx: Prisma.TransactionClient,
  input: { enquiryId: string; serviceUserId: string; kind: ConversionSideEffectKind; quotationVersionId?: string | null; createdById: string },
): Promise<string> {
  const row = await tx.conversionSideEffect.upsert({
    where: { enquiryId_serviceUserId_kind: { enquiryId: input.enquiryId, serviceUserId: input.serviceUserId, kind: input.kind } },
    create: {
      enquiryId: input.enquiryId,
      serviceUserId: input.serviceUserId,
      kind: input.kind,
      quotationVersionId: input.quotationVersionId ?? null,
      createdById: input.createdById,
    },
    // A repeat conversion with a newer accepted quote re-arms a package not made yet.
    update: input.quotationVersionId ? { quotationVersionId: input.quotationVersionId } : {},
    select: { id: true },
  });
  return row.id;
}

