import { describe, expect, it } from 'vitest';
import { assistantWhatsAppQa, evolutionInboundText } from './whatsapp-inbox.js';

const now = new Date('2026-12-13T12:00:00Z');
const inbound = {
  key: {
    id: 'QA-Test',
    fromMe: false,
    remoteJid: '5511999990001@s.whatsapp.net',
  },
  messageType: 'conversation',
  message: { conversation: ' Olá! ' },
  messageTimestamp: now.getTime() / 1000,
};
const company = '0c4d7650-42a2-4ba2-84df-ba488f0149f1';

describe('Evolution WhatsApp inbox admission', () => {
  it('accepts direct conversation text and extended text', () => {
    expect(evolutionInboundText(inbound, now)).toEqual({
      phone: '+5511999990001',
      text: 'Olá!',
      messageId: 'QA-Test',
    });
    expect(
      evolutionInboundText(
        {
          ...inbound,
          messageType: 'extendedTextMessage',
          message: { extendedTextMessage: { text: 'Horários?' } },
        },
        now,
      )?.text,
    ).toBe('Horários?');
  });

  it('ignores self, groups, statuses, unmapped LIDs, audio, stale messages and implicit sender identity', () => {
    for (const key of [
      { ...inbound.key, fromMe: true },
      { ...inbound.key, fromMe: undefined },
      { ...inbound.key, remoteJid: '132333@g.us' },
      { ...inbound.key, remoteJid: 'status@broadcast' },
      { ...inbound.key, remoteJid: '5511999990001@lid' },
    ])
      expect(evolutionInboundText({ ...inbound, key }, now)).toBeNull();
    expect(
      evolutionInboundText({ ...inbound, messageType: 'audioMessage' }, now),
    ).toBeNull();
    expect(
      evolutionInboundText(
        { ...inbound, messageTimestamp: inbound.messageTimestamp - 601 },
        now,
      ),
    ).toBeNull();
  });

  it('permits quarantined company and allowlisted destination only in isolated DEV', () => {
    const env = {
      KALEND_AI_WHATSAPP_QA_ENABLED: 'true',
      QA_COMMUNICATION_ENABLED: 'true',
      EVOLUTION_WEBHOOK_BASE_URL: 'https://api-dev.kalend.tech',
      DATABASE_URL: 'postgresql://test@localhost/kalend_dev',
      QA_COMMUNICATION_COMPANY_IDS: company,
      QA_COMMUNICATION_QUARANTINED_COMPANY_IDS: company,
      QA_COMMUNICATION_PHONE_ALLOWLIST: '+5511999990001',
    };
    expect(assistantWhatsAppQa(company, '+5511999990001', env)).toBe(true);
    expect(assistantWhatsAppQa(company, '+5511999990002', env)).toBe(false);
    expect(
      assistantWhatsAppQa(company, '+5511999990001', {
        ...env,
        DATABASE_URL: 'postgresql://test@localhost/kalend',
      }),
    ).toBe(false);
  });
});
