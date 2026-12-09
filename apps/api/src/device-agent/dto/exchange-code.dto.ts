import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MinLength } from 'class-validator';
import { CODE_VERIFIER_PATTERN } from '../device-auth-pkce';

export class ExchangeCodeDto {
  @ApiProperty({
    description: 'Single-use authorization code from the portal redirect',
  })
  @IsString()
  @MinLength(1)
  code: string;

  @ApiProperty({
    description:
      'PKCE verifier the device agent generated when it started the sign-in; its S256 hash must match the code_challenge',
    minLength: 43,
    maxLength: 128,
  })
  @IsString()
  @Matches(CODE_VERIFIER_PATTERN)
  code_verifier: string;
}
