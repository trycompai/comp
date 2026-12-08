import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class DeleteCommentDto {
  @ApiProperty({
    description:
      'Deprecated and ignored: the acting user is resolved from the credential.',
    example: 'usr_abc123def456',
    required: false,
    deprecated: true,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  userId?: string;
}
