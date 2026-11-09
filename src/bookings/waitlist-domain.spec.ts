import { waitPreferences, waitlistSlot } from './waitlist-domain.js';
const base = () => ({
  serviceId: 'a32393b7-597c-4e0b-a1bf-e0f0e01c21b1',
  fromDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  toDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
  weekdays: [1, 2],
  startMinute: 540,
  endMinute: 720,
});
it('validates date ranges, real calendar dates, weekdays, integer boundaries and full service duration', () => {
  const p = waitPreferences(base());
  expect(waitlistSlot(p, p.fromDate, 1, 690, 30)).toBe(true);
  expect(waitlistSlot(p, p.fromDate, 1, 691, 30)).toBe(false);
  expect(waitlistSlot(p, p.fromDate, 3, 600, 30)).toBe(false);
  for (const patch of [
    { fromDate: '2026-02-30' },
    { weekdays: [7] },
    { weekdays: [] },
    { startMinute: 700, endMinute: 600 },
    { endMinute: 1441 },
    { unknown: true },
  ])
    expect(() => waitPreferences({ ...base(), ...patch })).toThrow();
});

import { waitlistLink, safeWaitlistPath } from './waitlist-link.js';
it('builds only internal authenticated opportunity links and rejects injected paths, schemes and mismatched IDs', () => {
  const id = 'a32393b7-597c-4e0b-a1bf-e0f0e01c21b1';
  expect(
    waitlistLink({
      __opportunityId: id,
      url_agenda: `https://dev.kalend.tech/agendar/qa-studio?opportunity=${id}`,
    }),
  ).toBe(`/agendar/qa-studio?opportunity=${id}`);
  for (const url of [
    `javascript:alert(1)`,
    `https://example.test//evil?opportunity=${id}`,
    `https://dev.kalend.tech/agendar/qa?opportunity=${id}&redirect=https://evil.test`,
    `https://dev.kalend.tech/agendar/qa?opportunity=${id}#unsafe`,
  ])
    expect(waitlistLink({ __opportunityId: id, url_agenda: url })).toBeNull();
});

it('preserves the unit of an opportunity and rejects conflicting or duplicated context', () => {
  const id = 'a32393b7-597c-4e0b-a1bf-e0f0e01c21b1',
    path = `/agendar/qa-studio?opportunity=${id}&unit=centro`;
  expect(
    waitlistLink({
      __opportunityId: id,
      __unitSlug: 'centro',
      url_agenda: 'https://web.qa.invalid' + path,
    }),
  ).toBe(path);
  expect(safeWaitlistPath(path)).toBe(path);
  for (const suffix of [
    '&unit=outra',
    '&opportunity=' + id,
    '&redirect=https://evil.test',
    '#unsafe',
  ])
    expect(safeWaitlistPath(path + suffix)).toBeNull();
  expect(
    waitlistLink({
      __opportunityId: id,
      url_agenda: 'https://web.qa.invalid' + path,
    }),
  ).toBeNull();
  expect(
    waitlistLink({
      __opportunityId: id,
      __unitSlug: 'outra',
      url_agenda: 'https://web.qa.invalid' + path,
    }),
  ).toBeNull();
  expect(
    waitlistLink({
      __opportunityId: id,
      __unitSlug: 'centro',
      url_agenda: `https://web.qa.invalid/agendar/qa-studio?opportunity=${id}`,
    }),
  ).toBeNull();
  for (const value of [
    path.replace('centro', ''),
    path.replace('centro', '../admin'),
    'https://evil.test' + path,
    '//evil.test' + path,
    path.replace('/qa-studio?', '/studio/../qa-studio?'),
  ])
    expect(safeWaitlistPath(value)).toBeNull();
});
