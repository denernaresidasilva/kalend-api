import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Module,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthModule } from './auth.module.js';
import { CommunicationModule } from '../communication/communication.module.js';
import { SecretVault } from '../billing/secret-vault.js';
import { AuthGuard, AuthOriginGuard } from './auth.guard.js';
import type { AuthRequest } from './auth.types.js';
import { clearAuthCookies } from './auth.http.js';
import { PasswordSecurityService } from './password-security.service.js';
@Controller('auth/password')
export class PasswordSecurityController {
  constructor(
    @Inject(PasswordSecurityService)
    private readonly service: PasswordSecurityService,
  ) {}
  @Post('request')
  @HttpCode(202)
  @UseGuards(AuthOriginGuard)
  request(@Body() b: unknown, @Req() r: AuthRequest) {
    return this.service.request(b, r.ip ?? 'unknown', r.headers.origin);
  }
  @Post('reset')
  @HttpCode(200)
  @UseGuards(AuthOriginGuard)
  async reset(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: Response,
  ) {
    const result = await this.service.reset(b, r.ip ?? 'unknown');
    clearAuthCookies(s);
    return result;
  }
  @Post('change')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async change(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: Response,
  ) {
    const result = await this.service.change(
      r.auth.user.id,
      b,
      r.ip ?? 'unknown',
    );
    clearAuthCookies(s);
    return result;
  }
}
@Module({
  imports: [AuthModule, CommunicationModule],
  controllers: [PasswordSecurityController],
  providers: [PasswordSecurityService, SecretVault],
  exports: [PasswordSecurityService],
})
export class PasswordSecurityModule {}
