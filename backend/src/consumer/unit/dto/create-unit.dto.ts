import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateUnitDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  /** Quantities of this unit may have up to three decimals (kg, litre) */
  @IsOptional()
  @IsBoolean()
  allow_decimals?: boolean;
}
