import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Why a record was deleted. Sent in the request body, never in the web address: a reason often holds
 * personal details, and addresses are kept in server, proxy and hosting logs (SET-1).
 */
export class DeleteReasonDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/**
 * The old `?reason=`, for admin tabs opened before the SET-1 release. Cut to 500 characters as before.
 * TODO remove in the next release (with deleteReason below): the admin no longer sends it.
 */
export class LegacyDeleteReasonQueryDto {
  @ApiPropertyOptional({ deprecated: true, description: 'Use the request body. Removed in the next release.' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().slice(0, 500) || undefined : value,
  )
  @IsString()
  reason?: string;
}

/** The reason from the body, else the one an older admin tab put in the web address. */
export const deleteReason = (
  body: DeleteReasonDto | undefined,
  legacy: LegacyDeleteReasonQueryDto | undefined,
): string | undefined => body?.reason ?? legacy?.reason;
