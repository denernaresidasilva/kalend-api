import { releaseRevision } from './common/release-identity.js';
import { Inject } from '@nestjs/common';
import { Controller, Get, Header } from '@nestjs/common';
import { AppService } from './app.service.js';
import { PrismaService } from './prisma/prisma.service.js';

@Controller()
export class AppController {
  constructor(
    @Inject(AppService) private readonly appService: AppService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Get('health')
  @Header('Cache-Control', 'no-store')
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    const additionalUnitHistory = Boolean(await this.prisma.businessUnit.findFirst({ where: { isDefault: false, activatedAt: { not: null } }, select: { id: true } }));

    const unitScopeRequired = additionalUnitHistory || Boolean(await this.prisma.unitScopeRelease.findFirst({ select: { revision: true } }));
    return {
      status: 'ok',
      revision: releaseRevision(),
      contractVersion: 1,
      unitScopeVersion: 1,
      additionalUnitHistory,
      unitScopeRequired,
      api: 'online',
      database: 'connected',
      timestamp: new Date().toISOString(),
    };
  }
}
