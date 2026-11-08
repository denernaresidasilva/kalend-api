import { afterEach, describe, expect, it } from 'vitest';
import {
  protectConfirmationLink,
  revealConfirmationLink,
  removeConfirmationLink,
} from './outbox-capability.js';
const original = process.env.GATEWAY_ENCRYPTION_KEY;
afterEach(() => {
  if (original === undefined) delete process.env.GATEWAY_ENCRYPTION_KEY;
  else process.env.GATEWAY_ENCRYPTION_KEY = original;
});
const event = {
  businessKey: 'POS:confirmation:invitation:user',
  companyId: 'company-a',
  userId: 'user-a',
};
const value = {
  url_confirmacao:
    'https://dev.kalend.tech/confirmar-agendamento?token=' + 'A'.repeat(43),
  __customerId: 'customer-a',
  __channels: ['PUSH'],
  servico: 'QA',
};
describe('confirmation capability at rest', () => {
  it('preserves routing metadata but keeps the URL only inside an authenticated envelope', () => {
    process.env.GATEWAY_ENCRYPTION_KEY = 'ab'.repeat(32);
    const encrypted = protectConfirmationLink(value, event);
    expect(JSON.stringify(encrypted)).not.toContain(value.url_confirmacao);
    expect(encrypted.url_confirmacao).toBeUndefined();
    expect(encrypted.__customerId).toBe('customer-a');
    expect(revealConfirmationLink(encrypted, event)).toEqual(value);
    expect(protectConfirmationLink(value, event)).not.toEqual(encrypted);
  });
  it('refuses replay across company, recipient or business event and rejects tampering', () => {
    process.env.GATEWAY_ENCRYPTION_KEY = 'ab'.repeat(32);
    const encrypted = protectConfirmationLink(value, event);
    for (const changed of [
      { ...event, companyId: 'company-b' },
      { ...event, userId: 'user-b' },
      { ...event, businessKey: 'another' },
    ])
      expect(() => revealConfirmationLink(encrypted, changed)).toThrow();
    expect(() =>
      revealConfirmationLink(
        {
          ...encrypted,
          __confirmationLinkEncrypted:
            (encrypted.__confirmationLinkEncrypted as string).slice(0, -4) + 'AAAA',
        },
        event,
      ),
    ).toThrow();
  });
  it('removes both legacy clear and encrypted capabilities without erasing audit metadata', () => {
    process.env.GATEWAY_ENCRYPTION_KEY = 'ab'.repeat(32);
    expect(
      removeConfirmationLink({
        ...protectConfirmationLink(value, event),
        url_confirmacao: value.url_confirmacao,
      }),
    ).toEqual({
      __customerId: 'customer-a',
      __channels: ['PUSH'],
      servico: 'QA',
    });
  });
  it('fails closed without a configured key while unrelated events need no key', () => {
    delete process.env.GATEWAY_ENCRYPTION_KEY;
    expect(() => protectConfirmationLink(value, event)).toThrow();
    expect(protectConfirmationLink({ servico: 'QA' }, event)).toEqual({
      servico: 'QA',
    });
  });
  it('can read a legacy row for a safe rolling upgrade without mutating it', () => {
    expect(revealConfirmationLink(value, event)).toEqual(value);
    expect(value.url_confirmacao).toContain('token=');
  });
});
