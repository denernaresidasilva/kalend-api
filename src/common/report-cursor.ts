import { BadRequestException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AuthConfig } from '../auth/auth.config.js';
export type ReportCursor = {
  companyId: string;
  unitId?: string | null;
  from: string;
  to: string;
  asOf: string;
  at: string;
  kind: string;
  id: string;
};
function mac(value: string) {
  return createHmac('sha256', new AuthConfig().key())
    .update('financial-report:' + value)
    .digest('hex');
}
export function encodeReportCursor(state: ReportCursor) {
  const value = Buffer.from(JSON.stringify(state)).toString('base64url');
  return value + '.' + mac(value);
}
export function decodeReportCursor(
  input: string,
  scope: {
    companyId: string;
    unitId?: string | null;
    from: string;
    to: string;
  },
): ReportCursor {
  try {
    if (input.length > 2048) throw Error();
    const [value, signature, extra] = input.split('.');
    if (
      extra ||
      !value ||
      !/^[A-Za-z0-9_-]+$/.test(value) ||
      !/^[a-f0-9]{64}$/.test(signature ?? '') ||
      !timingSafeEqual(
        Buffer.from(signature, 'hex'),
        Buffer.from(mac(value), 'hex'),
      )
    )
      throw Error();
    const state = JSON.parse(
      Buffer.from(value, 'base64url').toString(),
    ) as ReportCursor;
    if (
      state.companyId !== scope.companyId ||
      (state.unitId ?? null) !== (scope.unitId ?? null) ||
      state.from !== scope.from ||
      state.to !== scope.to ||
      !Number.isFinite(Date.parse(state.asOf)) ||
      !Number.isFinite(Date.parse(state.at)) ||
      !/^[a-f0-9-]{36}$/i.test(state.id) ||
      ![
        'recebimento',
        'estorno',
        'comissao_paga',
        'despesa_paga',
        'despesa_devolvida',
        'resgate_cartao_presente',
        'saldo_cartao_restaurado',
      ].includes(state.kind)
    )
      throw Error();
    return state;
  } catch {
    throw new BadRequestException('Cursor inválido para esta empresa/período.');
  }
}
