import { releaseRevision } from './release-identity.js';
// Read once by each executable before any work. This is artifact metadata,
// not evidence of message delivery, provider approval or business homologation.
export function runtimeProtocolIdentity(role: 'COMMUNICATION_WORKER' | 'DOMAIN_SCHEDULER') {
  return { role, revision: releaseRevision(), unitScopeVersion: 1, pid: process.pid };
}
