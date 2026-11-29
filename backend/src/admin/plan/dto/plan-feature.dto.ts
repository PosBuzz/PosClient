import { IsInt, IsOptional, IsString, Min } from 'class-validator';

/** One feature a plan includes. `limit` null / omitted = unlimited (only meaningful for features that have a limit). */
export class PlanFeatureDto {
  @IsString()
  key: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  limit?: number | null;
}
