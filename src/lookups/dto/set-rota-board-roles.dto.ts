import { ApiProperty } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsUUID } from 'class-validator';

export class SetRotaBoardRolesDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    description:
      'Roles not listed on the rota board unless they have a visit that day.',
  })
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  hiddenRoleIds!: string[];
}
