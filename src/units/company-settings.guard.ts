import { ForbiddenException, Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertCompanySettingsAccess } from './company-settings-access.js';

/** Run after TenantGuard; provider configuration/QR credentials belong to the whole company. */
@Injectable()
export class CompanySettingsGuard implements CanActivate {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    if (!req.tenant?.companyId || !req.auth?.user?.id)
      throw new ForbiddenException('Contexto de empresa obrigatório.');
    await assertCompanySettingsAccess(this.db, req.tenant.companyId, req.auth.user.id);
    return true;
  }
}
