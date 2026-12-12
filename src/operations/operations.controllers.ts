import {ClubRecurring} from './club-recurring.js';
import { InventoryTransfersService } from './inventory-transfers.service.js';
import { UnitGuard } from '../units/unit.guard.js';
import { operator } from '../auth/operator.js';
export { operator } from '../auth/operator.js';
import { InventoryService } from './inventory.service.js';
import { GiftCardsService } from './gift-cards.service.js';
import { object } from '../common/validation.js';
import { ClientSubscriptionsService } from './client-subscriptions.service.js';
import { ClientServiceGatewayService } from './client-service-gateway.service.js';
import { PackagesService } from './packages.service.js';
import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantGuard, TenantRoles } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { LoyaltyService } from './loyalty.service.js';
import { OperationalAutomations } from './automations.service.js';
import { FinancialReportService } from './financial-report.service.js';
import { CommissionsService } from './commissions.service.js';
import { OperationsService } from './operations.service.js';
@Controller('operations/inventory')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class InventoryController {
  constructor(
    @Inject(InventoryService) private readonly service: InventoryService,
    @Inject(InventoryTransfersService) private readonly transfers: InventoryTransfersService,
  ) {}
  @Get() @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'ACCOUNTANT') dashboard(
    @Req() r: AuthRequest,
  ) {
    return this.service.dashboard(operator(r));
  }
  @Get('transfer-units') @TenantRoles('OWNER', 'ADMIN') transferUnits(@Req() r: AuthRequest) {
    return this.transfers.targets(operator(r));
  }
  @Get('transfers') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'ACCOUNTANT') transferHistory(@Req() r: AuthRequest, @Query() q: unknown) {
    return this.transfers.history(operator(r), q);
  }
  @Post('transfers') @TenantRoles('OWNER', 'ADMIN') transfer(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.transfers.create(operator(r), b);
  }
  @Post('references') @TenantRoles('OWNER', 'ADMIN') reference(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.reference(operator(r), b);
  }
  @Post('products/:id') @TenantRoles('OWNER', 'ADMIN') configure(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.configure(operator(r), id, b);
  }
  @Post('services/:id/materials') @TenantRoles('OWNER', 'ADMIN') recipe(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.recipe(operator(r), id, b);
  }
  @Post('movements') @TenantRoles('OWNER', 'ADMIN') move(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.move(operator(r), b);
  }
  @Post('movements/:id/restore') @TenantRoles('OWNER', 'ADMIN') restore(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.restore(operator(r), id, b);
  }
}
@Controller('operations/gift-cards')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class GiftCardsController {
  constructor(
    @Inject(GiftCardsService) private readonly service: GiftCardsService,
  ) {}
  @Get('status') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') status(
    @Req() r: AuthRequest,
  ) {
    return this.service.status(operator(r));
  }
  @Get() @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') list(
    @Req() r: AuthRequest,
  ) {
    return this.service.list(operator(r));
  }
  @Get('mine') @TenantRoles('CLIENT') mine(@Req() r: AuthRequest) {
    return this.service.list(operator(r), true);
  }
  @Post('sales') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') sell(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.sell(operator(r), b);
  }
  @Post(':id/code')
  @Header('Cache-Control', 'no-store')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'CLIENT')
  code(@Req() r: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.code(operator(r), id);
  }
  @Post('sales/:id/redeem')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  redeem(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.redeem(operator(r), id, b);
  }
}
@Controller('operations/client-subscriptions')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class ClientSubscriptionsController {
  constructor(
    @Inject(ClientSubscriptionsService)
    private readonly service: ClientSubscriptionsService,
    @Inject(ClubRecurring) private readonly recurring:ClubRecurring,
    @Inject(ClientServiceGatewayService)
    private readonly serviceGateway: ClientServiceGatewayService,
  ) {}
  @Get('revenue') @TenantRoles('OWNER','ADMIN') revenue(@Req() r:AuthRequest){return this.service.revenue(operator(r))}
  @Get('offers') @TenantRoles('CLIENT') offers(@Req() r:AuthRequest){return this.recurring.offers(operator(r))}
  @Post('offers/:id/checkout') @TenantRoles('CLIENT') enroll(@Req() r:AuthRequest,@Param('id',new ParseUUIDPipe()) id:string,@Body() input:unknown){return this.recurring.checkout(operator(r),id,input,true)}
  @Post(':id/checkout') @TenantRoles('CLIENT') checkout(@Req() r:AuthRequest,@Param('id',new ParseUUIDPipe()) id:string,@Body() input:unknown){return this.recurring.checkout(operator(r),id,input)}
  @Post(':id/sync-card') @TenantRoles('CLIENT','OWNER','ADMIN') syncCard(@Req() r:AuthRequest,@Param('id',new ParseUUIDPipe()) id:string){return this.recurring.sync(operator(r),id)}
  @Post(':id/stop-card') @TenantRoles('CLIENT','OWNER','ADMIN') stopCard(@Req() r:AuthRequest,@Param('id',new ParseUUIDPipe()) id:string){return this.recurring.stop(operator(r),id)}
  @Get('gateway') @TenantRoles('OWNER', 'ADMIN') gateway(@Req() r: AuthRequest) {
    return this.serviceGateway.get(operator(r));
  }
  @Post('gateway') @TenantRoles('OWNER', 'ADMIN') configureGateway(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.serviceGateway.configure(operator(r), b);
  }
  @Post('gateway/test') @TenantRoles('OWNER', 'ADMIN') testGateway(
    @Req() r: AuthRequest,
  ) {
    return this.serviceGateway.test(operator(r));
  }
  @Get() @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') list(
    @Req() r: AuthRequest,
  ) {
    return this.service.list(operator(r));
  }
  @Get('mine') @TenantRoles('CLIENT') mine(@Req() r: AuthRequest) {
    return this.service.list(operator(r), true);
  }
  @Post(':id/cancel') @TenantRoles('CLIENT') cancel(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    const input = object(b, ['reason', 'idempotencyKey']);
    return this.service.change(operator(r), id, { ...input, action: 'CANCEL' });
  }
  @Post(':id/change') @TenantRoles('OWNER', 'ADMIN') change(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.change(operator(r), id, b);
  }
  @Post('reconcile') @TenantRoles('OWNER', 'ADMIN') reconcile(
    @Req() r: AuthRequest,
  ) {
    return this.service.runReconcile(operator(r));
  }
}
@Controller('operations/packages')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class PackagesController {
  constructor(
    @Inject(PackagesService) private readonly service: PackagesService,
  ) {}
  @Get('status') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') status(
    @Req() r: AuthRequest,
  ) {
    return this.service.status(operator(r));
  }
  @Get('definitions')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  definitions(@Req() r: AuthRequest) {
    return this.service.definitions(operator(r));
  }
  @Post('definitions') @TenantRoles('OWNER', 'ADMIN') create(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.create(operator(r), b);
  }
  @Post('definitions/:id/deactivate') @TenantRoles('OWNER', 'ADMIN') deactivate(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.deactivate(operator(r), id);
  }
  @Get('wallets') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') wallets(
    @Req() r: AuthRequest,
    @Query('customerId') customerId?: string,
  ) {
    return this.service.wallets(operator(r), false, customerId);
  }
  @Get('mine') @TenantRoles('CLIENT') mine(@Req() r: AuthRequest) {
    return this.service.wallets(operator(r), true);
  }
  @Post('sales') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') sell(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.sell(operator(r), b);
  }
  @Post('lines/:id/reserve')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  reserve(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.reserve(operator(r), id, b);
  }
  @Post('uses/:id/release')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  release(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.release(operator(r), id, b);
  }
  @Post('uses/:id/restore') @TenantRoles('OWNER', 'ADMIN') restore(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.service.restore(operator(r), id, b);
  }
}
@Controller('operations/loyalty')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class LoyaltyController {
  constructor(
    @Inject(LoyaltyService) private readonly service: LoyaltyService,
  ) {}
  @Get('settings') @TenantRoles('OWNER', 'ADMIN') settings(
    @Req() r: AuthRequest,
  ) {
    return this.service.settings(operator(r));
  }
  @Post('settings') @TenantRoles('OWNER', 'ADMIN') configure(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.configure(operator(r), b);
  }
  @Post('rewards')
  @TenantRoles('OWNER', 'ADMIN')
  createReward(@Req() r: AuthRequest, @Body() body: unknown) {
    return this.service.createReward(operator(r), body);
  }
  @Post('rewards/:id/state')
  @TenantRoles('OWNER', 'ADMIN')
  rewardState(@Req() r: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    return this.service.rewardState(operator(r), id, body);
  }
  @Post('rewards/redeem')
  @TenantRoles('CLIENT', 'OWNER', 'ADMIN', 'PROFESSIONAL', 'RECEPTIONIST')
  redeem(@Req() r: AuthRequest, @Body() body: unknown) {
    return this.service.redeem(operator(r), body);
  }
  @Post('rewards/fulfill')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  fulfill(@Req() r: AuthRequest, @Body() body: unknown) {
    return this.service.fulfill(operator(r), body);
  }
  @Get('card')
  @TenantRoles('CLIENT', 'OWNER', 'ADMIN', 'PROFESSIONAL', 'RECEPTIONIST')
  card(@Req() r: AuthRequest) {
    return this.service.mine(operator(r));
  }
  @Post('referral')
  @TenantRoles('CLIENT', 'OWNER', 'ADMIN', 'PROFESSIONAL', 'RECEPTIONIST')
  referral(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.service.mine(operator(r), b);
  }
}
@Controller('operations/automations')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class AutomationsController {
  constructor(
    @Inject(OperationalAutomations)
    private readonly service: OperationalAutomations,
  ) {}
  @Get() @TenantRoles('OWNER', 'ADMIN') get(@Req() r: AuthRequest) {
    return this.service.settings(operator(r));
  }
  @Post('template') @TenantRoles('OWNER', 'ADMIN') template(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.template(operator(r), b);
  }
  @Post('followup') @TenantRoles('OWNER', 'ADMIN') followup(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.service.followup(operator(r), b);
  }
  @Post('run-due') @TenantRoles('OWNER', 'ADMIN') due(@Req() r: AuthRequest) {
    return this.service.runDue(operator(r));
  }
  @Get('consent')
  @TenantRoles('CLIENT', 'OWNER', 'ADMIN', 'PROFESSIONAL', 'RECEPTIONIST')
  consent(@Req() r: AuthRequest) {
    return this.service.consent(operator(r));
  }
  @Post('consent')
  @TenantRoles('CLIENT', 'OWNER', 'ADMIN', 'PROFESSIONAL', 'RECEPTIONIST')
  saveConsent(@Req() r: AuthRequest, @Body() b: unknown) {
    return this.service.consent(operator(r), b);
  }
}
@Controller('operations/financial-report')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class FinancialReportController {
  @Get('entries') @TenantRoles('OWNER', 'ADMIN', 'ACCOUNTANT') entries(
    @Req() r: AuthRequest,
    @Query() q: Record<string, string>,
  ) {
    return this.report.entries(operator(r), q);
  }

  constructor(
    @Inject(FinancialReportService)
    private readonly report: FinancialReportService,
  ) {}
  @Get() @TenantRoles('OWNER', 'ADMIN', 'ACCOUNTANT') get(
    @Req() r: AuthRequest,
    @Query() q: Record<string, string>,
  ) {
    return this.report.report(operator(r), q);
  }
}
@Controller('operations/commissions')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class CommissionsController {
  constructor(
    @Inject(CommissionsService)
    private readonly commissions: CommissionsService,
  ) {}
  @Get() @TenantRoles('OWNER', 'ADMIN', 'PROFESSIONAL') list(
    @Req() r: AuthRequest,
  ) {
    return this.commissions.list(operator(r));
  }
  @Post('rules') @TenantRoles('OWNER', 'ADMIN') rule(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.commissions.rules(operator(r), b);
  }
  @Post(':id/release') @TenantRoles('OWNER', 'ADMIN') release(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.commissions.release(operator(r), id);
  }
  @Post(':id/pay') @TenantRoles('OWNER', 'ADMIN') pay(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.commissions.pay(operator(r), id, b);
  }
  @Post(':id/adjust') @TenantRoles('OWNER', 'ADMIN') adjust(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.commissions.adjust(operator(r), id, b);
  }
}
@Controller('operations')
@UseGuards(TenantGuard, ProductAccessGuard, UnitGuard)
export class OperationsController {
  constructor(
    @Inject(OperationsService) private readonly ops: OperationsService,
  ) {}
  @Get('board')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  board(@Req() r: AuthRequest) {
    return this.ops.board(operator(r));
  }
  @Get('catalog') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') catalog(
    @Req() r: AuthRequest,
  ) {
    return this.ops.catalog(operator(r));
  }
  @Post('products') @TenantRoles('OWNER', 'ADMIN') product(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.ops.createProduct(operator(r), b);
  }
  @Post('coupons') @TenantRoles('OWNER', 'ADMIN') couponCreate(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.ops.createCoupon(operator(r), b);
  }
  @Post('cash/open') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') cashOpen(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.ops.cashOpen(operator(r), b);
  }
  @Post('cash/:id/close')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  cashClose(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.ops.cashClose(operator(r), id, b);
  }
  @Post('sales') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') sale(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return this.ops.openSale(operator(r), b);
  }
  @Post('sales/:id/lines') @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST') line(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.ops.addLine(operator(r), id, b);
  }
  @Post('lines/:id/start')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  start(@Req() r: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.ops.lineAction(operator(r), id, 'start');
  }
  @Post('lines/:id/complete')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  complete(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.ops.lineAction(operator(r), id, 'complete');
  }
  @Post('lines/:id/void')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  voidLine(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.ops.lineAction(operator(r), id, 'void', b);
  }
  @Post('sales/:id/discount') @TenantRoles('OWNER', 'ADMIN') discount(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.ops.discount(operator(r), id, b);
  }
  @Post('sales/:id/coupon')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  coupon(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.ops.coupon(operator(r), id, b);
  }
  @Post('sales/:id/payments')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  pay(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.ops.receive(operator(r), id, b);
  }
  @Post('sales/:id/finalize')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  finalize(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.ops.finalize(operator(r), id);
  }
  @Post('receipts/:id/refund') @TenantRoles('OWNER', 'ADMIN') refund(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.ops.refund(operator(r), id, b);
  }
  @Post('sales/:id/cancel')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  cancel(
    @Req() r: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() b: unknown,
  ) {
    return this.ops.cancel(operator(r), id, b);
  }
}
