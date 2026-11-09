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
    // EventSource cannot send a custom header. Only this SSE route accepts
    // the expected context in its query; authorization still comes from the session.
    const expected =
      req.headers['x-kalend-unit'] ??
      (req.method === 'GET' && req.path === '/booking/events'
        ? req.query.unit
        : undefined);
    const scope = await this.units.operation(req.auth, expected);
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

// Must follow TenantGuard. Client methods authorize ownership of their records
// across units; staff methods additionally require the selected operational unit.
@Injectable()
export class StaffUnitGuard extends UnitGuard {
  constructor(@Inject(UnitSessionService) units: UnitSessionService) {
    super(units);
  }
  override canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    if (req.auth && req.tenant?.role === 'CLIENT') return Promise.resolve(true);
    return super.canActivate(context);
  }
}
