import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class CustomerLoginDto {
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(320)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @IsString()
  @MaxLength(63)
  @Matches(/^(?:[a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/)
  organizationSlug!: string;
}
