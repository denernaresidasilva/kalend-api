import { ForbiddenException } from '@nestjs/common';
export const CAPABILITIES = {
  sensitive_data: 'Consultar dados sensíveis autorizados',
  expenses: 'Registrar e reverter despesas',
  pos: 'Operar PDV e comandas',
  cash_manage: 'Abrir e fechar caixa',
  refunds: 'Executar estornos',
  reports: 'Relatórios financeiros e gestão de comissões',
  inventory: 'Consultar e operar estoque',
} as const;
export type Capability = keyof typeof CAPABILITIES;
export function requiredCapabilities(
  method: string,
  path: string = '',
): Capability[] {
  const p = path.toLowerCase().replace(/\/+$/, '');
  if(/^\/intake(?:\/|$)/.test(p))return ['sensitive_data'];
  if(/^\/business-intelligence(?:\/|$)/.test(p))return method==='GET'?['reports']:['reports','expenses'];
  if(/^\/campaigns(?:\/|$)/.test(p))return ['reports'];
  if (/^\/operations\/packages\/uses\/[^/]+\/restore$/.test(p)) return ['pos','refunds'];
  if (/^\/operations\/inventory(?:\/|$)/.test(p)) return ['inventory'];
  if (/^\/operations\/(financial-report|commissions)(?:\/|$)/.test(p))
    return ['reports'];
  if (/^\/operations\/cash(?:\/|$)/.test(p))
    return ['pos', ...(method === 'GET' ? [] : ['cash_manage' as const])];
  if (/^\/operations\/receipts\/[^/]+\/refund$/.test(p))
    return ['pos', 'refunds'];
  if (
    /^\/operations\/(packages|gift-cards|client-subscriptions)(?:\/|$)/.test(p)
  )
    return ['pos'];
  if (
    /^\/operations\/(board|catalog|sales|lines|products|coupons)(?:\/|$)/.test(
      p,
    )
  )
    return ['pos'];
  return [];
}
export function assertCapabilities(
  member: { role: string; restrictedCapabilities?: string[] },
  required: readonly Capability[],
) {
  // Owners cannot lock themselves out. Other roles never gain rights from this policy.
  if (['OWNER', 'CLIENT'].includes(member.role)) return;
  if (required.some((c) => member.restrictedCapabilities?.includes(c)))
    throw new ForbiddenException(
      'Permissão individual revogada pelo proprietário.',
    );
}
