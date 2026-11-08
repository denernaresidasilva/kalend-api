import { BadRequestException, ConflictException } from '@nestjs/common';
import { localMinuteToUtc } from '../bookings/booking-domain.js';
/** A browser datetime-local has no offset. Reject ambiguous times instead of guessing one. */
export function companyLocalInstant(value: unknown, zone: string) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
  )
    throw new BadRequestException('Data e horário local inválidos.');
  const [date, time] = value.split('T'),
    [h, m] = time.split(':').map(Number),
    d = new Date(date + 'T12:00:00Z');
  if (
    !Number.isFinite(d.getTime()) ||
    d.toISOString().slice(0, 10) !== date ||
    h > 23 ||
    m > 59
  )
    throw new BadRequestException('Data e horário local inválidos.');
  const instant = localMinuteToUtc(date, h * 60 + m, zone),
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
    rendered = format.format(instant);
  for (let offset = 1; offset <= 180; offset++)
    for (const sign of [-1, 1])
      if (
        format.format(new Date(instant.getTime() + sign * offset * 60000)) ===
        rendered
      )
        throw new ConflictException(
          'Horário local ambíguo pela mudança de fuso. Use outro horário ou informe um instante UTC explícito.',
        );
  return instant;
}
