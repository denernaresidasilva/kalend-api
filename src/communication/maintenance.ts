import type { Prisma } from '@prisma/client';
import { protectConfirmationLink } from './outbox-capability.js';
import type { PrismaService } from '../prisma/prisma.service.js';
/** Bounded non-financial retention. Financial ledgers and uncertain AI cost reservations are never purged. */
export async function maintain(db: PrismaService) {
  return db.$transaction(async (tx) => {
    const rateLimits =
      await tx.$executeRaw`DELETE FROM "AuthRateLimit" WHERE key IN (SELECT key FROM "AuthRateLimit" WHERE "expiresAt"<(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') ORDER BY "expiresAt" LIMIT 1000 FOR UPDATE SKIP LOCKED)`;
    const expiredLinks =
      await tx.$executeRaw`UPDATE "PasswordRecovery" SET "tokenEncrypted"=NULL,"deliveryStatus"=CASE WHEN "deliveryStatus" IN ('PENDING','SENDING') THEN 'CANCELLED' ELSE "deliveryStatus" END WHERE id IN (SELECT id FROM "PasswordRecovery" WHERE "expiresAt"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND "tokenEncrypted" IS NOT NULL LIMIT 1000 FOR UPDATE SKIP LOCKED)`;
    const oldRecovery =
      await tx.$executeRaw`DELETE FROM "PasswordRecovery" WHERE id IN (SELECT id FROM "PasswordRecovery" WHERE "expiresAt"<(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')-INTERVAL '7 days' LIMIT 1000 FOR UPDATE SKIP LOCKED)`;
    const toolProbes =
      await tx.$executeRaw`DELETE FROM "AiToolAudit" WHERE id IN (SELECT a.id FROM "AiToolAudit" a JOIN "AiAssistantSettings" s ON s."companyId"=a."companyId" WHERE a.provider='TOOL_PROBE' AND a."requestKey" IS NULL AND a."reservedCents"=0 AND a."createdAt"<(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')-(s."retentionDays" * INTERVAL '1 day') ORDER BY a."createdAt" LIMIT 1000 FOR UPDATE OF a SKIP LOCKED)`;
    // Retire spent/expired capabilities without deleting evidence of attempts or delivery.
    const retiredConfirmationLinks =
      await tx.$executeRaw`UPDATE "GlobalCommunicationOutbox" o SET variables=o.variables-'url_confirmacao'-'__confirmationLinkEncrypted' WHERE o.id IN (SELECT q.id FROM "GlobalCommunicationOutbox" q WHERE q.event='OP_APPOINTMENT_CONFIRMATION' AND (q.variables ? 'url_confirmacao' OR q.variables ? '__confirmationLinkEncrypted') AND (q."expandedAt" IS NOT NULL OR NOT EXISTS (SELECT 1 FROM "BookingConfirmationInvitation" i WHERE i.id::text=q.variables->>'__confirmationInvitationId' AND i."companyId"=q."companyId" AND i."usedAt" IS NULL AND i."expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))) ORDER BY q."createdAt" LIMIT 1000 FOR UPDATE OF q SKIP LOCKED)`;
    // Rolling-upgrade compatibility: protect legacy pending rows in bounded batches.
    const legacyLinks = await tx.$queryRaw<
      Array<{
        id: string;
        businessKey: string;
        companyId: string | null;
        userId: string | null;
        variables: Prisma.JsonValue;
      }>
    >`SELECT id,"businessKey","companyId","userId",variables FROM "GlobalCommunicationOutbox" WHERE event='OP_APPOINTMENT_CONFIRMATION' AND "expandedAt" IS NULL AND variables ? 'url_confirmacao' ORDER BY "createdAt" LIMIT 1000 FOR UPDATE SKIP LOCKED`;
    for (const event of legacyLinks) {
      await tx.globalCommunicationOutbox.update({
        where: { id: event.id },
        data: {
          variables: protectConfirmationLink(
            event.variables as Prisma.InputJsonObject,
            event,
          ),
        },
      });
    }
    const expiredIntakePayloads =
      await tx.$executeRaw`DELETE FROM "IntakeResponsePayload" p WHERE p."responseId" IN (SELECT q."responseId" FROM "IntakeResponsePayload" q JOIN "IntakeResponse" r ON r.id=q."responseId" AND r."companyId"=q."companyId" WHERE r."expiresAt"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') ORDER BY r."expiresAt" LIMIT 1000 FOR UPDATE OF q SKIP LOCKED)`;
    const expiredTeamInvitations=await tx.$executeRaw`UPDATE "TeamInvitation" SET "tokenEncrypted"=NULL,"deliveryStatus"=CASE WHEN "deliveryStatus" IN ('PENDING','SENDING') THEN 'CANCELLED' ELSE "deliveryStatus" END WHERE id IN (SELECT id FROM "TeamInvitation" WHERE "expiresAt"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND "tokenEncrypted" IS NOT NULL LIMIT 1000 FOR UPDATE SKIP LOCKED)`;
    const oldTeamInvitations=await tx.$executeRaw`DELETE FROM "TeamInvitation" WHERE id IN (SELECT id FROM "TeamInvitation" WHERE "expiresAt"<(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')-INTERVAL '90 days' LIMIT 1000 FOR UPDATE SKIP LOCKED)`;
    const expiredCommercialTelemetry = await tx.$executeRaw`
      DELETE FROM "CommercialEvent" WHERE id IN (
        SELECT id FROM "CommercialEvent"
        WHERE kind IN ('VISIT','BUY_CLICK','TRIAL_CLICK','SIGNUP_STARTED')
          AND "createdAt" < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '90 days'
        ORDER BY "createdAt" LIMIT 1000 FOR UPDATE SKIP LOCKED
      )
    `;
    return {
      expiredTeamInvitations,oldTeamInvitations,expiredCommercialTelemetry,
      expiredIntakePayloads,
      rateLimits,
      expiredLinks,
      oldRecovery,
      toolProbes,
      retiredConfirmationLinks,
      protectedLegacyLinks: legacyLinks.length,
    };
  });
}
