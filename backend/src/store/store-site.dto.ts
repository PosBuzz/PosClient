import { IsObject, IsString, MaxLength } from 'class-validator';

export class SaveSiteDto {
  /** The whole draft; checked against the storefront schema */
  @IsObject({ message: 'The site content is missing.' })
  data!: Record<string, unknown>;

  /** The `revision` the editor loaded, so two editors cannot silently overwrite each other */
  @IsString()
  @MaxLength(64)
  base_revision!: string;
}
