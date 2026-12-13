import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthOriginGuard } from '../auth/auth.guard.js';
import { AuthRateLimit } from '../auth/auth-rate-limit.service.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { AdminGuard } from '../common/admin.guard.js';
import { uuid } from '../common/validation.js';
import { SystemPagesService } from './system-pages.service.js';

@Controller('system-pages')
@UseGuards(AdminGuard)
class SystemPagesController {
  constructor(
    @Inject(SystemPagesService) private readonly pages: SystemPagesService,
  ) {}
  @Get() list() {
    return this.pages.list();
  }
  @Get('sales') editor() {
    return this.pages.editor();
  }
  @Put('sales') save(@Req() request: AuthRequest, @Body() body: unknown) {
    return this.pages.save(request.auth.user.id, body);
  }
  @Post('sales/versions') publish(
    @Req() request: AuthRequest,
    @Body() body: unknown,
  ) {
    return this.pages.publish(request.auth.user.id, body);
  }
  @Get('offers') offers() {
    return this.pages.offers();
  }
  @Post('offers') saveOffer(
    @Req() request: AuthRequest,
    @Body() body: unknown,
  ) {
    return this.pages.saveOffer(request.auth.user.id, body);
  }
  @Put('offers/:id') updateOffer(
    @Req() request: AuthRequest,
    @Body() body: unknown,
    @Param('id') id: string,
  ) {
    return this.pages.saveOffer(request.auth.user.id, body, uuid(id));
  }
  @Get('funnel') funnel() {
    return this.pages.funnel();
  }
  @Get('logs') logs(
    @Query('correlationId') correlationId?: string,
    @Query('errors') errors?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.pages.logs(correlationId, errors === 'true', cursor);
  }
}

@Controller('public/system-pages')
class PublicSystemPagesController {
  constructor(
    @Inject(SystemPagesService) private readonly pages: SystemPagesService,
    @Inject(AuthRateLimit) private readonly limit: AuthRateLimit,
  ) {}
  @Get('sales') sales() {
    return this.pages.publicSales();
  }
  @Post('events')
  @HttpCode(204)
  @UseGuards(AuthOriginGuard)
  async event(@Req() request: Request, @Body() body: unknown) {
    await this.limit.consume(
      'commercial-browser-events',
      request.ip ?? 'unknown',
      100,
      3600,
    );
    await this.pages.recordBrowserEvent(body);
  }
}

@Module({
  controllers: [SystemPagesController, PublicSystemPagesController],
  providers: [SystemPagesService],
})
export class SystemPagesModule {}
