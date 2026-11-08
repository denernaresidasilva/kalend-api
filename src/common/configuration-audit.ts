import type { Prisma } from '@prisma/client';
import { assertGrantActor } from '../billing/admin-grant.js';
import { administrativeAudit } from './administrative-audit.js';
// Stable IDs for singleton settings that use string primary keys. No provider credentials.
const identities: Record<string, string> = {
  'communication:SMTP': 'c5c49a04-fcff-53e8-b7bd-00ed535095f8',
  'communication:GMAIL': '5169e093-f6f7-57e2-871e-4e6fd7fa714f',
  'communication:META': 'bb7047f4-69eb-56e1-b31c-7c41bfcb3d1d',
  'communication:PUSH_PENDING': '9b35ba6c-ed12-5b3f-b03d-e345731cd3af',
  'communication:EVOLUTION': 'a239867a-2422-5b45-af73-2dd993797b4f',
  'gateway:PAGBANK': '949df947-08e6-5932-aacc-2577ec7daf88',
  'gateway:MERCADO_PAGO': '0313159b-fb17-5da3-b5ff-d5423c7626cf',
  'gateway:STRIPE': '46c42b75-ea9a-5f7e-ab54-4ab90d3a1579',
  'gateway:ASAAS': 'a113f70d-6697-5e60-b52e-6d893b6423cf',
};
export async function configurationAudit(
  tx: Prisma.TransactionClient,
  actorId: string,
  section: 'communication' | 'gateway',
  code: string,
  detail: Prisma.InputJsonObject,
) {
  const id = identities[section + ':' + code];
  if (!id) throw Error('UNKNOWN_CONFIGURATION_AUDIT_ID');
  await assertGrantActor(tx, actorId);
  return administrativeAudit(
    tx,
    actorId,
    section === 'communication' ? 'COMMUNICATION_PROVIDER' : 'PAYMENT_GATEWAY',
    id,
    'GLOBAL_CONFIGURATION_CHANGED',
    { provider: code, ...detail },
  );
}
