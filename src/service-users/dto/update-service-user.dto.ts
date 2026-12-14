import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateServiceUserDto } from './create-service-user.dto';

/**
 * Editing a person's details. The status is sent back unchanged by the edit form; a different status
 * is refused here (RP-60): status changes go through PATCH /service-users/:id/status, activation
 * through POST /service-users/:id/activate and re-admission through POST /service-users/:id/readmit,
 * each with its own permission, care-start checks and audit. The duplicate confirmation and the
 * care-start override reason belong to creating a person and to those routes, not to an edit.
 */
export class UpdateServiceUserDto extends PartialType(OmitType(CreateServiceUserDto, ['overrideReason', 'confirmDuplicate'] as const)) {}
