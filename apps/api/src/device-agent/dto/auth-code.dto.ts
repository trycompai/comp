import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class AuthCodeDto {
  @ApiProperty({
    description:
      'Single-use token from POST /v1/device-agent/auth-consent, issued when the signed-in user confirmed the device sign-in',
    example: '5d2e8f1a3b4c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e',
  })
  @IsString()
  @MinLength(1)
  consent_token: string;
}
