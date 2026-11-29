import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigService } from '../config/config.service';
import { JwtAdminStrategy } from './admin.jwt.strategy';
import { JwtClientStrategy } from './client.jwt.strategy';
import { AuthController } from './controllers/auth.controller';
import { EmailModule } from '../email/email.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SecurityAdminController } from './two-factor/security-admin.controller';
import { TwoFactorService } from './two-factor/two-factor.service';
import {
  AdminTwoFactorController,
  ClientTwoFactorController,
} from './two-factor/two-factor.controller';
import { AuthService } from './services/auth.service';

@Module({
  imports: [
    EmailModule,
    PrismaModule,
    PassportModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => ({
        secret: configService.jwtSecret,
        signOptions: {
          expiresIn: configService.jwtExpiration,
          algorithm:
            configService.jwtAlgorithm as import('jsonwebtoken').Algorithm,
        },
      }),
    }),
  ],
  providers: [
    AuthService,
    TwoFactorService,
    JwtAdminStrategy,
    JwtClientStrategy,
  ],
  controllers: [
    AuthController,
    ClientTwoFactorController,
    AdminTwoFactorController,
    SecurityAdminController,
  ],
  exports: [AuthService, TwoFactorService],
})
export class AuthModule {}
