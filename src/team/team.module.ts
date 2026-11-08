import { BillingModule } from '../billing/billing.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthOriginGuard } from '../auth/auth.guard.js';
import { CommunicationModule } from '../communication/communication.module.js';
import { SecretVault } from '../billing/secret-vault.js';
import { TeamMembershipService } from './team-membership.service.js';
import { TeamInvitationsService } from './team-invitations.service.js';
import {
  Body,
  Controller,
  Get,
  Inject,
  Module,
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
import { operator } from '../operations/operations.controllers.js';
import { TeamService } from './team.service.js';
@Controller('team')
@UseGuards(TenantGuard, ProductAccessGuard)
@TenantRoles('OWNER')
export class TeamController {
  constructor(
    @Inject(TeamService) private readonly service: TeamService,
    @Inject(TeamInvitationsService)
    private readonly invites: TeamInvitationsService,
    @Inject(TeamMembershipService)
    private readonly memberships: TeamMembershipService,
  ) {}
  @Get() list(@Req() req: AuthRequest, @Query() query: Record<string, string>) {
    return this.service.list(operator(req), query);
  }
  @Get('invitations') invitations(
    @Req() req: AuthRequest,
    @Query() q: Record<string, string>,
  ) {
    return this.invites.list(operator(req), q);
  }
  @Post('invitations') invite(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.invites.create(operator(req), body, req.headers.origin);
  }
  @Post('invitations/:id/revoke') revoke(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.invites.revoke(operator(req), id, body);
  }
  @Get(':id/state') statePreview(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: Record<string, string>,
  ) {
    return this.memberships.preview(operator(req), id, q);
  }
  @Post(':id/state') state(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.memberships.state(operator(req), id, body);
  }
  @Post(':id/restrictions') restrictions(
    @Req() req: AuthRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ) {
    return this.service.restrictions(operator(req), id, body);
  }
}
@Controller('team-invitations')
@UseGuards(AuthOriginGuard)
export class TeamInvitationAcceptanceController {
  constructor(
    @Inject(TeamInvitationsService)
    private readonly invites: TeamInvitationsService,
  ) {}
  @Post('preview') preview(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.invites.preview(body, req.ip ?? 'unknown');
  }
  @Post('accept') accept(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.invites.accept(body, req.ip ?? 'unknown');
  }
}
@Module({
  imports: [BillingModule, AuthModule, CommunicationModule],
  controllers: [TeamController, TeamInvitationAcceptanceController],
  providers: [
    TeamService,
    TeamInvitationsService,
    TeamMembershipService,
    SecretVault,
  ],
  exports: [TeamInvitationsService],
})
export class TeamModule {}
