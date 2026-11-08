import { describe, it, expect } from 'vitest';
import { parseAttribution } from './attribution.js';
import { exactInteger } from '../common/exact-integer.js';
import { dayStart, reportPeriod } from '../common/report-period.js';
describe('consented booking attribution and exact report boundaries', () => {
  it('does not capture without explicit consent and rejects arbitrary identity fields', () => {
    expect(parseAttribution(undefined)).toBeNull();
    expect(parseAttribution({ consent: false, code: 'discarded' })).toBeNull();
    expect(() =>
      parseAttribution({
        consent: true,
        code: 'a'.repeat(32),
        companyId: 'foreign',
      }),
    ).toThrow();
    expect(() =>
      parseAttribution({ consent: true, code: 'not-a-code' }),
    ).toThrow();
    expect(() =>
      parseAttribution({
        consent: true,
        code: 'a'.repeat(32),
        utmSource: 'x'.repeat(101),
      }),
    ).toThrow();
    expect(
      parseAttribution({
        consent: true,
        code: 'a'.repeat(32),
        utmSource: ' google ',
      }),
    ).toMatchObject({ utmSource: 'google' });
  });
  it('uses the first real minute on shortened and repeated-midnight business days', () => {
    expect(dayStart('2018-11-04', 'America/Sao_Paulo').toISOString()).toBe(
      '2018-11-04T03:00:00.000Z',
    );
    expect(dayStart('2021-10-29', 'Asia/Amman').toISOString()).toBe(
      '2021-10-28T21:00:00.000Z',
    );
  });
  it('rejects invalid dates and preserves a 23-hour company business period', async () => {
    const db = {
      company: {
        findUniqueOrThrow: async () => ({ timezone: 'America/Sao_Paulo' }),
      },
    };
    const period = await reportPeriod(db as never, 'qa', {
      from: '2018-11-04',
      to: '2018-11-04',
    });
    expect(period.end.getTime() - period.start.getTime()).toBe(23 * 3600000);
    await expect(
      reportPeriod(db as never, 'qa', { from: '2026-02-30' }),
    ).rejects.toThrow('Data');
  });
  it('does not round money above 32-bit totals and refuses values outside safe integer precision', () => {
    expect(exactInteger('3000000000')).toBe(3000000000);
    expect(exactInteger('-3000000000')).toBe(-3000000000);
    expect(() => exactInteger('9007199254740992')).toThrow('precisão');
  });
});
