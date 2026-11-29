import { IsIn } from 'class-validator';
import { UPLOAD_PURPOSE_KEYS, UploadPurpose } from '../upload-purposes';

export class SignUploadDto {
  @IsIn(UPLOAD_PURPOSE_KEYS, {
    message: `Purpose must be one of: ${UPLOAD_PURPOSE_KEYS.join(', ')}.`,
  })
  purpose: UploadPurpose;
}
