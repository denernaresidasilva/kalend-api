import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.types.js';
import {
  assertCapabilities,
  requiredCapabilities,
} from '../auth/capabilities.js';
import { UnitSessionService } from './unit-session.service.js';
@Injectable()
export class UnitGuard implements CanActivate {
  constructor(
    @Inject(UnitSessionService) private readonly units: UnitSessionService,
  ) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    if (!req.auth || !req.tenant) throw new ForbiddenException();
    const scope = await this.units.operation(
      req.auth,
      req.headers['x-kalend-unit'],
    );
    if (
      scope.companyId !== req.tenant.companyId ||
      scope.membershipId !== req.tenant.membershipId ||
      scope.role !== req.tenant.role
    )
      throw new ForbiddenException({
        code: 'TENANT_ACCESS_REQUIRED',
        message: 'O vínculo da sessão mudou.',
      });
    assertCapabilities(scope, requiredCapabilities(req.method, req.path));
    req.tenant.unitId = scope.unitId;
    return true;
  }
}
