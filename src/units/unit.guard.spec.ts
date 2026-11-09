import { UnitGuard, StaffUnitGuard } from './unit.guard.js';
function setup(
  path = '/operations/sales',
  query: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  const scope = {
    companyId: 'company',
    membershipId: 'member',
    role: 'ADMIN',
    restrictedCapabilities: [],
    unitId: null,
  };
  const units = { operation: vi.fn().mockResolvedValue(scope) };
  const req = {
    method: 'GET',
    path,
    query,
    headers,
    auth: { user: { id: 'user' } },
    tenant: { companyId: 'company', membershipId: 'member', role: 'ADMIN' },
  };
  const context = { switchToHttp: () => ({ getRequest: () => req }) };
  return { req, scope, units, guard: new UnitGuard(units as never), context };
}
it('accepts query expectation only for the SSE route and still verifies live session scope', async () => {
  const ordinary = setup('/operations/sales', { unit: 'forged-query' });
  await ordinary.guard.canActivate(ordinary.context as never);
  expect(ordinary.units.operation).toHaveBeenCalledWith(
    ordinary.req.auth,
    undefined,
  );
  const sse = setup('/booking/events', { unit: 'expected-unit' });
  await sse.guard.canActivate(sse.context as never);
  expect(sse.units.operation).toHaveBeenCalledWith(
    sse.req.auth,
    'expected-unit',
  );
});
it('header expectation wins over SSE query and cannot override a changed live membership', async () => {
  const { guard, units, scope, context, req } = setup(
    '/booking/events',
    { unit: 'query' },
    { 'x-kalend-unit': 'header' },
  );
  await guard.canActivate(context as never);
  expect(units.operation).toHaveBeenCalledWith(req.auth, 'header');
  scope.membershipId = 'changed';
  await expect(guard.canActivate(context as never)).rejects.toThrow();
});
it('revalidates current granular permissions before stamping an operational unit', async () => {
  const { guard, context, units } = setup();
  units.operation.mockResolvedValue({
    companyId: 'company',
    membershipId: 'member',
    role: 'ADMIN',
    restrictedCapabilities: ['pos'],
    unitId: null,
  } as never);
  await expect(guard.canActivate(context as never)).rejects.toThrow('revogada');
});

it('staff unit enforcement leaves client ownership methods available after tenant authentication', async () => {
  const { req, context, units } = setup('/intake/assignments');
  req.tenant.role = 'CLIENT';
  const guard = new StaffUnitGuard(units as never);
  await expect(guard.canActivate(context as never)).resolves.toBe(true);
  expect(units.operation).not.toHaveBeenCalled();
  req.tenant.role = 'ADMIN';
  await expect(guard.canActivate(context as never)).resolves.toBe(true);
  expect(units.operation).toHaveBeenCalledOnce();
});
it('personal client exemption never bypasses a missing authenticated identity', async () => {
  const { req, context, units } = setup('/intake/assignments');
  req.tenant.role = 'CLIENT';
  req.auth = undefined as never;
  await expect(
    new StaffUnitGuard(units as never).canActivate(context as never),
  ).rejects.toThrow();
  expect(units.operation).not.toHaveBeenCalled();
});
