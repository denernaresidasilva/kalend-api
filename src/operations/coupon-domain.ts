import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { proportionFloor } from './pos-domain.js';
import { string } from '../common/validation.js';

export function couponCode(value: unknown) {
  const code = string(value, 'cupom', 40).toUpperCase();
  if (!/^[A-Z0-9_-]{3,40}$/.test(code)) throw new BadRequestException('Código de cupom inválido.');
  return code;
}

export function couponDiscount(coupon: { fixedCents: number | null; percentBps: number | null }, subtotal: number) {
  return Math.min(subtotal, coupon.fixedCents ?? proportionFloor(subtotal, coupon.percentBps ?? 0, 10_000));
}

export async function assertCouponUses(
  tx: Prisma.TransactionClient,
  companyId: string,
  coupon: { id: string; maxUses: number | null },
  excluded: { saleId?: string; bookingId?: string } = {},
) {
  if (coupon.maxUses === null) return;
  const sales = await tx.posSale.count({
    where: { companyId, couponId: coupon.id, ...(excluded.saleId ? { id: { not: excluded.saleId } } : {}), status: { not: 'CANCELLED' } },
  });
  const bookings = await tx.bookingRequest.count({
    where: {
      companyId, couponId: coupon.id, ...(excluded.bookingId ? { id: { not: excluded.bookingId } } : {}),
      OR: [{ status: 'CONFIRMED' }, { status: 'REQUESTED', holdExpiresAt: { gt: new Date() } }],
    },
  });
  if (sales + bookings >= coupon.maxUses) throw new ConflictException('Limite de uso do cupom atingido.');
}

export async function lockCoupon(tx: Prisma.TransactionClient, companyId: string, code: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId + ':coupon:' + code}, 0))::text`;
}
