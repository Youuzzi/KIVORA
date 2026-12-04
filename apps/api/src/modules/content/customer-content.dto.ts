import { ContentEntryStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateContentTypeDto {
  @IsString()
  @MaxLength(63)
  key!: string;

  @IsString()
  @MaxLength(120)
  displayName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @IsDefined()
  fieldSchema!: unknown;
}

export class UpdateContentTypeSchemaDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedSchemaVersion!: number;

  @IsDefined()
  fieldSchema!: unknown;
}

export class CreateContentEntryDto {
  @IsUUID()
  contentTypeId!: string;

  @IsString()
  @MaxLength(128)
  slug!: string;

  @IsDefined()
  content!: unknown;
}

export class SaveContentEntryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevisionNumber!: number;

  @IsDefined()
  content!: unknown;
}

export class ContentEntryTransitionDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevisionNumber!: number;
}

export class CustomerContentEntryQueryDto {
  @IsOptional()
  @IsUUID()
  contentTypeId?: string;

  @IsOptional()
  @IsEnum(ContentEntryStatus)
  status?: ContentEntryStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize = 20;
}


export class CustomerContentRevisionQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize = 10;
}
