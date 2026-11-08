import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { localMinuteToUtc } from '../bookings/booking-domain.js';
export function dayStart(date: string, zone: string) {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  for (let minute = 0; minute <= 180; minute++) {
    try {
      let start = localMinuteToUtc(date, minute, zone);
      // A midnight may occur twice when an offset falls back; include its first occurrence.
      for (let back = 0; back < 180; back++) {
        const previous = new Date(start.getTime() - 60000);
        if (format.format(previous) !== date) break;
        start = previous;
      }
      return start;
    } catch (e) {
      if (!(e instanceof ConflictException)) throw e;
    }
  }
  throw new BadRequestException('O dia não existe no fuso da empresa.');
}
export async function reportPeriod(
  db: Pick<Prisma.TransactionClient, 'company'>,
  companyId: string,
  query: Record<string, string>,
) {
  if (Object.keys(query).some((k) => !['from', 'to'].includes(k)))
    throw new BadRequestException('Filtro inválido.');
  const company = await db.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { timezone: true },
    }),
    today = new Intl.DateTimeFormat('en-CA', {
      timeZone: company.timezone,
    }).format(new Date());
  const from = query.from ?? today.slice(0, 8) + '01',
    to = query.to ?? today;
  for (const date of [from, to]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
      throw new BadRequestException('Data inválida.');
    const d = new Date(date + 'T12:00:00Z');
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== date)
      throw new BadRequestException('Data inválida.');
  }
  const next = new Date(to + 'T12:00:00Z');
  next.setUTCDate(next.getUTCDate() + 1);
  const start = dayStart(from, company.timezone),
    end = dayStart(next.toISOString().slice(0, 10), company.timezone);
  if (start >= end || end.getTime() - start.getTime() > 367 * 86400000)
    throw new BadRequestException('Escolha um período de até um ano.');
  return { company, from, to, start, end };
}
