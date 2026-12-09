import { ApiProperty } from '@nestjs/swagger';
import {
  IsArray,
  IsEmail,
  IsNotEmpty,
  IsString,
  ValidateNested,
  ArrayMinSize,
  ArrayMaxSize,
  IsBoolean,
  IsOptional,
} from 'class-validator';
import { Type } from 'class-transformer';

export class InviteItemDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({ example: ['employee'], type: [String] })
  @IsArray()
  @IsString({ each: true })
  @ArrayMinSize(1)
  roles: string[];

  @ApiProperty({ example: false, required: false })
  @IsBoolean()
  @IsOptional()
  sendPortalEmail?: boolean;
}

// The app's CSV import sends every row in one request, so keep room for a
// large organization's roster while bounding per-request work.
export const MAX_INVITES_PER_REQUEST = 1000;

export class InvitePeopleDto {
  @ApiProperty({ type: [InviteItemDto], maxItems: MAX_INVITES_PER_REQUEST })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InviteItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_INVITES_PER_REQUEST)
  invites: InviteItemDto[];
}
