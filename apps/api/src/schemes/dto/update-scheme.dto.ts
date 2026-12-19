import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { SchemeProductOptions } from './create-scheme.dto';

export class UpdateSchemeDto extends SchemeProductOptions {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/)
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional({ description: '方案内容，支持多行' })
  @IsOptional()
  @IsString()
  @MaxLength(5_000)
  productName?: string;

  @ApiPropertyOptional({
    description: '方案内容富文本 HTML，可包含压缩图片数据，保存前会清洗',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1_000_000)
  productNameHtml?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1_000_000)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  defaultValues?: object;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-100_000)
  @Max(100_000)
  sortOrder?: number;
}
