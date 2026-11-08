import 'reflect-metadata';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { TenantGuard } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import {
  InventoryController,
  GiftCardsController,
  ClientSubscriptionsController,
  PackagesController,
  LoyaltyController,
  OperationsController,
  CommissionsController,
  FinancialReportController,
  AutomationsController,
} from './operations.controllers.js';
const controllers = [
  InventoryController,
  GiftCardsController,
  ClientSubscriptionsController,
  PackagesController,
  LoyaltyController,
  OperationsController,
  CommissionsController,
  FinancialReportController,
  AutomationsController,
];
for (const controller of controllers) {
  it(`${controller.name} requires a tenant, product access and explicit role for every route`, () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      controller,
    ) as unknown[];
    expect(guards).toContain(TenantGuard);
    expect(guards).toContain(ProductAccessGuard);
    for (const name of Object.getOwnPropertyNames(controller.prototype)) {
      if (name === 'constructor') continue;
      const handler =
        controller.prototype[name as keyof typeof controller.prototype];
      if (
        typeof handler !== 'function' ||
        Reflect.getMetadata(PATH_METADATA, handler) === undefined
      )
        continue;
      const roles =
        Reflect.getMetadata('kalend:tenant-roles', handler) ??
        Reflect.getMetadata('kalend:tenant-roles', controller);
      expect(
        Array.isArray(roles),
        `${controller.name}.${name} must declare authorized roles`,
      ).toBe(true);
      expect(roles.length).toBeGreaterThan(0);
      if (Reflect.getMetadata(METHOD_METADATA, handler) !== RequestMethod.GET)
        expect(
          roles,
          `accountant must never mutate ${controller.name}.${name}`,
        ).not.toContain('ACCOUNTANT');
    }
  });
}
