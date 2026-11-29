import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { ClientAuthGuard } from '../../auth/guards/client.auth.guard';
import { SignUploadDto } from './dto/sign-upload.dto';
import { UploadsService } from './uploads.service';

/**
 * Image uploads go from the browser straight to Cloudinary, but only with a signature from here (the unsigned upload
 * preset let anyone upload to the account). The permission depends on the purpose, so it is checked in the service.
 */
@UseGuards(ClientAuthGuard)
@Controller('consumer/uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post('signature')
  sign(@Body() dto: SignUploadDto, @Req() req: Request) {
    return this.uploads.signUpload(req.user, dto.purpose);
  }
}
