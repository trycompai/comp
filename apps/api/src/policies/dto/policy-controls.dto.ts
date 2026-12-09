import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsString, MinLength } from 'class-validator';

export class AddPolicyControlsDto {
  @ApiProperty({
    description: 'IDs of controls in your organization to map to the policy',
    type: [String],
    example: ['ctl_abc123def456'],
  })
  @IsArray()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  controlIds!: string[];
}
