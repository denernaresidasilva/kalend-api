import {operator} from '../auth/operator.js';
import {CompanySettingsGuard} from '../units/company-settings.guard.js';
import {UnitGuard} from '../units/unit.guard.js';
import { Body, Controller, ForbiddenException, UnauthorizedException, Get, Header, Sse, Inject, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthService } from '../auth/auth.service.js';
import { ACCESS_COOKIE } from '../auth/auth.config.js';
import { readCookie } from '../auth/auth.http.js';
import type { AuthRequest } from '../auth/auth.types.js';
import { AuthOriginGuard } from '../auth/auth.guard.js';
import { AuthRateLimit } from '../auth/auth-rate-limit.service.js';
import { TenantGuard, TenantRoles } from '../auth/tenant.guard.js';
import { ProductAccessGuard } from '../billing/product-access.guard.js';
import { CustomerAccessService } from './customer-access.service.js';
import { BookingEventsService } from './booking-events.service.js';
import { BookingsService } from './bookings.service.js';

@Controller('public/booking')
export class PublicBookingsController {
  constructor(
    @Inject(BookingsService) private readonly service: BookingsService,
    @Inject(AuthRateLimit) private readonly rateLimit: AuthRateLimit,
    @Inject(CustomerAccessService) private readonly customers: CustomerAccessService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Post('activate')
  @UseGuards(AuthOriginGuard)
  async activate(@Body() body: unknown, @Req() req: AuthRequest) {
    await this.rateLimit.consume('customer-activation', req.ip ?? 'unknown', 8, 900);
    const token = body && typeof body === 'object' && 'token' in body ? body.token : undefined;
    if (typeof token === 'string') await this.rateLimit.consume('customer-activation-token', token, 5, 900);
    return this.customers.activate(body);
  }

  @Get(':slug/catalog') async catalog(@Param('slug') slug: string, @Req() req: AuthRequest,@Query('unit') unit?:string) {
    await this.rateLimit.consume('public-booking-catalog', req.ip ?? 'unknown', 60, 300);
    return this.service.catalog(slug,unit);
  }

  @Get(':slug/availability') async availability(
    @Param('slug') slug: string,
    @Query('serviceId') serviceId: string,
    @Query('date') date: string,
    @Req() req: AuthRequest,
    @Query('professionalId') professionalId?: string,
    @Query('unit') unit?:string,
  ) {
    await this.rateLimit.consume('public-booking-availability', req.ip ?? 'unknown', 120, 60);
    return this.service.availability(slug, serviceId, date, professionalId,await this.service.publicUnitId(slug,unit));
  }

  @Post(':slug/coupon-quote')
  @UseGuards(AuthOriginGuard)
  async quoteCoupon(@Param('slug') slug: string, @Body() body: unknown, @Req() req: AuthRequest) {
    await this.rateLimit.consume('public-booking-coupon-quote', req.ip ?? 'unknown', 30, 300);
    return this.service.quoteCoupon(slug, body);
  }

  @Post(':slug/requests')
  @UseGuards(AuthOriginGuard)
  async request(@Param('slug') slug: string, @Body() body: unknown, @Req() req: AuthRequest) {
    await this.rateLimit.consume('public-booking-request-global', req.ip ?? 'unknown', 30, 300);
    await this.rateLimit.consume('public-booking-request', `${req.ip ?? 'unknown'}:${slug}`, 8, 300);
    let userId: string | undefined;
    const cookie = readCookie(req, ACCESS_COOKIE);
    if (cookie) {
      try { userId = (await this.auth.authenticate(cookie)).user.id; }
      catch (error) { if (!(error instanceof UnauthorizedException) && !(error instanceof ForbiddenException)) throw error; }
    }
    return this.service.request(slug, body, 0, userId);
  }
}

@Controller('booking')
@UseGuards(TenantGuard, ProductAccessGuard,UnitGuard)
export class TenantBookingsController {
  constructor(
    @Inject(BookingsService) private readonly service: BookingsService,
    @Inject(BookingEventsService) private readonly events: BookingEventsService,
    @Inject(CustomerAccessService) private readonly customers: CustomerAccessService,
  ) {}

  @Get('catalog/management')
  @TenantRoles('OWNER','ADMIN')
  managementCatalog(@Req()req:AuthRequest){return this.service.managementCatalog(operator(req));}

  @Get('members')
  @TenantRoles('OWNER', 'ADMIN')
  members(@Req() req: AuthRequest) { return this.service.members(req.tenant!.companyId); }

  @Get('professionals')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  professionals(@Req() req: AuthRequest) { return this.service.professionals(req.tenant!.companyId,req.tenant!.unitId??null); }

  @Patch('services/:id')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  updateService(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) { return this.service.updateService(req.tenant!.companyId, id, body,operator(req)); }

  @Patch('professionals/:id')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  updateProfessional(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) { return this.service.updateProfessional(req.tenant!.companyId, id, body,operator(req)); }

  @Get('customers')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  customersList(@Req() req: AuthRequest) { return this.customers.customers(req.tenant!.companyId); }

  @Post('customers/directory')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  customerDirectory(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.customers.directory(operator(req), body);
  }

  @Post('customers/merge/preview')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  previewCustomerMerge(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.customers.mergeCustomers(operator(req), body, false);
  }

  @Post('customers/merge')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  mergeCustomers(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.customers.mergeCustomers(operator(req), body, true);
  }

  @Post('customers/directory/export')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  exportCustomerDirectory(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.customers.exportContacts(operator(req), body);
  }

  @Patch('customers/:id')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  updateCustomer(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    return this.customers.updateContact(operator(req), id, body);
  }

  @Post('customers/:id/invitation')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  invite(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string) { return this.customers.issue(req.tenant!.companyId, id, req.auth.user.id); }

  @Get('my-requests')
  @TenantRoles('CLIENT')
  mine(@Req() req: AuthRequest) { return this.customers.mine(req.tenant!.companyId, req.auth.user.id); }

  @Sse('events')
  @Header('X-Accel-Buffering', 'no')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  eventsStream(@Req() req: AuthRequest) { return this.events.stream(req); }

  @Get('agenda')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  agenda(@Req() req: AuthRequest, @Query('date') date: string) {
    return this.service.agenda(req.tenant!.companyId, req.tenant!.role, req.tenant!.membershipId, date,req.tenant!.unitId??null);
  }

  @Get('requests')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  requests(@Req() req: AuthRequest) {
    return this.service.listRequests(req.tenant!.companyId, req.tenant!.role, req.tenant!.membershipId,req.tenant!.unitId??null);
  }

  @Post('requests/internal')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST')
  requestInternal(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.requestInternal(operator(req), body);
  }

  @Post('requests/:id/accept')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  accept(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.decide(req.tenant!.companyId, id, 'CONFIRMED',req.tenant!.unitId??null,operator(req));
  }

  @Post('requests/:id/reject')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  reject(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.decide(req.tenant!.companyId, id, 'REJECTED',req.tenant!.unitId??null,operator(req));
  }

  @Get('services')
  @TenantRoles('OWNER', 'ADMIN', 'RECEPTIONIST', 'PROFESSIONAL')
  services(@Req() req: AuthRequest) {
    return this.service.listServices(req.tenant!.companyId,req.tenant!.unitId??null);
  }

  @Post('services')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  createService(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createService(req.tenant!.companyId, body,req.tenant!.unitId??null,operator(req));
  }

  @Post('setup/first-service')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  setupFirstService(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.setupFirstService(req.tenant!.companyId, body,req.tenant!.unitId??null,operator(req));
  }

  @Post('professionals')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  createProfessional(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.createProfessional(req.tenant!.companyId, body,req.tenant!.unitId??null,operator(req));
  }

  @Post('professionals/:id/availability')
  @TenantRoles('OWNER', 'ADMIN')
  availability(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    return this.service.setAvailability(req.tenant!.companyId, id, body,req.tenant!.unitId??null,operator(req));
  }

  @Get('professionals/:id/schedule-blocks')
  @TenantRoles('OWNER', 'ADMIN')
  scheduleBlocks(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.service.scheduleBlocks(operator(req), id);
  }

  @Post('professionals/:id/schedule-blocks')
  @TenantRoles('OWNER', 'ADMIN')
  createScheduleBlock(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    return this.service.createScheduleBlock(operator(req), id, body);
  }

  @Post('professionals/:id/schedule-blocks/:blockId/cancel')
  @TenantRoles('OWNER', 'ADMIN')
  cancelScheduleBlock(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('blockId', new ParseUUIDPipe()) blockId: string,
  ) {
    return this.service.cancelScheduleBlock(operator(req), id, blockId);
  }

  @Post('services/:id/professionals')
  @UseGuards(CompanySettingsGuard)
  @TenantRoles('OWNER', 'ADMIN')
  linkProfessionals(@Req() req: AuthRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    return this.service.linkProfessionalServices(req.tenant!.companyId, id, body,operator(req));
  }
}
