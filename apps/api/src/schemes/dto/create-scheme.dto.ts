import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ShareFormStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsArray,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  ArrayMaxSize,
  MaxLength,
  Min,
} from 'class-validator';

export class SchemeProductOptions {
  @ApiPropertyOptional({
    description: '报单页商品可选列表，报单人从中单选',
    example: ['iPhone 16 128G * 1', 'iPhone 16 256G * 1'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(5_000, { each: true })
  productOptions?: string[];
}

export class CreateSchemeDto extends SchemeProductOptions {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ example: 'iphone-16-128' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/)
  code?: string;

  @ApiProperty({ example: 'iPhone 16 128G 方案 A' })
  @IsString()
  @MaxLength(150)
  name!: string;

  @ApiProperty({
    description: '方案内容，支持多行',
    example: 'iPhone 16 128G * 1\n颜色：黑色',
  })
  @IsString()
  @MaxLength(5_000)
  productName!: string;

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

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-100_000)
  @Max(100_000)
  sortOrder?: number;

  @ApiPropertyOptional({
    enum: ShareFormStatus,
    default: ShareFormStatus.DRAFT,
  })
  @IsOptional()
  @IsEnum(ShareFormStatus)
  shareFormStatus?: ShareFormStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  shareTitle?: string;
}
