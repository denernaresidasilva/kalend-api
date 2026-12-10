import { runtimeProtocolIdentity } from '../common/runtime-protocol.js';
import {TeamInvitationsService} from '../team/team-invitations.service.js';
import { LifecycleService } from '../billing/lifecycle.service.js';
import { PasswordSecurityService } from '../auth/password-security.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { maintain } from './maintenance.js';
import { ClientSubscriptionsService } from '../operations/client-subscriptions.service.js';
import { ConfirmationsService } from '../bookings/confirmations.service.js';
import { WaitlistService } from '../bookings/waitlist.service.js';
import { OperationalAutomations } from '../operations/automations.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { GlobalPush } from './push.js';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { CommunicationEngine } from './engine.js';
import { qaCommunicationEnabled } from './qa-policy.js';
// One bounded invocation, intended for a supervised external timer. No HTTP listener or in-process interval.
const qaOnly = process.argv.includes('--qa-only');
const qaCheck = process.argv.includes('--qa-check');
const startedAt = Date.now();
const runtimeIdentity = runtimeProtocolIdentity('COMMUNICATION_WORKER');
if (process.argv.includes('--identity')) {
  console.log(JSON.stringify(runtimeIdentity));
} else if (
  (!qaCheck && process.env.COMMUNICATION_WORKER_ENABLED !== 'true') ||
  ((qaOnly || qaCheck) && !qaCommunicationEnabled())
) {
  console.error(
    qaOnly || qaCheck
      ? 'QA_COMMUNICATION_DISABLED'
      : 'COMMUNICATION_WORKER_DISABLED',
  );
  process.exitCode = 1;
} else {
  try {
    const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
      abortOnError: false,
    });
    try {
      const engine = app.get(CommunicationEngine);
      if (qaCheck) {
        console.log(
          JSON.stringify(
            await engine.qaPreflight(
              process.env.COMMUNICATION_WORKER_ENABLED === 'true',
            ),
          ),
        );
      } else if (qaOnly) {
        const notifications = app.get(NotificationsService);
        console.log(
          JSON.stringify(
            await engine.runQaWorker((options) =>
              notifications.ingest(options),
            ),
          ),
        );
      } else {
        const notifications = app.get(NotificationsService);
        const maintenance = await maintain(app.get(PrismaService));
        const inboxCleanup = await notifications.cleanup();
        await app.get(GlobalPush).cleanup();
        const commercial = await app.get(LifecycleService).reconcile();
        const recovery = await app.get(PasswordSecurityService).dispatch();
        const teamInvitations=await app.get(TeamInvitationsService).dispatch();
        const clientSubscriptions=await app.get(ClientSubscriptionsService).reconcile();
        const confirmations=await app.get(ConfirmationsService).due();
        const waitlist=await app.get(WaitlistService).match();
        const operational = await app.get(OperationalAutomations).due();
        const temporal = await engine.temporal();
        const inbox = await notifications.ingest();
        const batch = await engine.run();
        console.log(JSON.stringify({
          mode: 'COMMERCIAL',
          phase: 'batch-complete',
          revision: runtimeIdentity.revision,
          durationMs: Date.now() - startedAt,
          temporal, maintenance, commercial, recovery, teamInvitations,
          operational,waitlist,confirmations,clientSubscriptions,
          inbox, inboxCleanup, pushCleanup: 'completed',
          ...batch,
        }));
      }
    } finally {
      await app.close();
    }
  } catch {
    console.error(JSON.stringify({
      mode: qaOnly || qaCheck ? 'QA' : 'COMMERCIAL',
      phase: 'batch-failed',
      durationMs: Date.now() - startedAt,
      error: 'COMMUNICATION_WORKER_FAILED',
    }));
    process.exitCode = 1;
  }
}
