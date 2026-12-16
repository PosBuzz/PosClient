import { IsBoolean, IsOptional } from 'class-validator';

/** The four switches; anything else is refused by the whitelist */
export class UpdateOrderMessagesDto {
  @IsOptional()
  @IsBoolean()
  cod_sms?: boolean;

  @IsOptional()
  @IsBoolean()
  cod_email?: boolean;

  @IsOptional()
  @IsBoolean()
  paid_sms?: boolean;

  @IsOptional()
  @IsBoolean()
  paid_email?: boolean;
}
