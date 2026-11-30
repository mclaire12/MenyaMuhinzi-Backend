import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/validation/validators';
import { Language, TeachingMaterialStatus } from '../../../generated/prisma/client';
import { CropSummaryDto } from '../../crops/dto/crop.dto';

export class TeachingSectionDto {
  @ApiProperty({ example: 'sec-1' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  id: string;

  @ApiProperty({ example: 'Opening' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ example: 'Welcome farmers and introduce the topic.' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  body: string;

  @ApiPropertyOptional({ example: 'intro' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(40)
  kind?: string;
}

export class GenerateTeachingMaterialDto {
  @ApiProperty({ example: 'Nursery bed preparation for tomatoes', maxLength: 500 })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  topic: string;

  @ApiProperty({ example: 90, minimum: 30, maximum: 480 })
  @Type(() => Number)
  @IsInt()
  @Min(30)
  @Max(480)
  durationMinutes: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cropId?: string;

  @ApiPropertyOptional({ example: 'beginner', default: 'beginner' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(40)
  audience?: string;

  @ApiPropertyOptional({ enum: Language, default: Language.rw })
  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  objectives?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  instructions?: string;
}

export class CreateTeachingMaterialDto {
  @ApiProperty({ maxLength: 200 })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ maxLength: 500 })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  topic: string;

  @ApiProperty({ example: 'beginner' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  audience: string;

  @ApiProperty({ example: 90 })
  @Type(() => Number)
  @IsInt()
  @Min(30)
  @Max(480)
  durationMinutes: number;

  @ApiPropertyOptional({ enum: Language, default: Language.rw })
  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cropId?: string | null;

  @ApiProperty({ type: TeachingSectionDto, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => TeachingSectionDto)
  sections: TeachingSectionDto[];
}

export class UpdateTeachingMaterialDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  topic?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  audience?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(30)
  @Max(480)
  durationMinutes?: number;

  @ApiPropertyOptional({ enum: Language })
  @IsOptional()
  @IsEnum(Language)
  language?: Language;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  cropId?: string | null;

  @ApiPropertyOptional({ type: TeachingSectionDto, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => TeachingSectionDto)
  sections?: TeachingSectionDto[];
}

export class PublishTeachingMaterialGroupsDto {
  @ApiProperty({ type: String, isArray: true, format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  groupIds: string[];
}

export class TeachingMaterialGroupDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  name: string;
}

export class TeachingMaterialResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  topic: string;

  @ApiProperty()
  audience: string;

  @ApiProperty()
  durationMinutes: number;

  @ApiProperty({ enum: Language })
  language: Language;

  @ApiPropertyOptional({ type: CropSummaryDto, nullable: true })
  crop: CropSummaryDto | null;

  @ApiProperty({ type: TeachingSectionDto, isArray: true })
  sections: TeachingSectionDto[];

  @ApiProperty({ enum: TeachingMaterialStatus })
  status: TeachingMaterialStatus;

  @ApiProperty({ type: TeachingMaterialGroupDto, isArray: true })
  groups: TeachingMaterialGroupDto[];

  @ApiProperty({ format: 'uuid' })
  createdById: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class GeneratedTeachingDraftDto {
  @ApiProperty()
  title: string;

  @ApiProperty()
  topic: string;

  @ApiProperty()
  audience: string;

  @ApiProperty()
  durationMinutes: number;

  @ApiProperty({ enum: Language })
  language: Language;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  cropId: string | null;

  @ApiProperty({ type: TeachingSectionDto, isArray: true })
  sections: TeachingSectionDto[];
}
