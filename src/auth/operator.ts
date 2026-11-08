import type { AuthRequest } from './auth.types.js';
import type { Operator } from '../operations/operations.service.js';
import { requiredCapabilities } from './capabilities.js';
export const operator = (req: AuthRequest): Operator => ({
  companyId: req.tenant!.companyId,
  userId: req.auth.user.id,
  membershipId: req.tenant!.membershipId,
  role: req.tenant!.role,
  unitId: req.tenant!.unitId ?? null,
  requiredCapabilities: requiredCapabilities(req.method, req.path),
});
