import { BadRequestException } from '@nestjs/common';
import { object, string } from '../common/validation.js';

export const salesActions = [
  '#planos',
  '#faq',
  '#funcionalidades',
  '/planos',
  '/',
] as const;
export const checkoutTargets = ['/conta/planos', '/conta/regularizar'] as const;
export const salesSections = [
  'benefits',
  'features',
  'testimonials',
  'faq',
  'pricing',
  'communication',
  'devices',
  'audience',
  'steps',
] as const;

export const systemRoutes = [
  {
    key: 'sales',
    name: 'Página de vendas',
    type: 'Comercial',
    url: '/lp',
    editable: true,
  },
  {
    key: 'plans',
    name: 'Planos e preços',
    type: 'Comercial',
    url: '/planos',
    editable: false,
  },
  {
    key: 'signup',
    name: 'Cadastro de empresa e teste gratuito',
    type: 'Comercial',
    url: '/lp#planos',
    editable: false,
  },
  {
    key: 'checkout',
    name: 'Contratação e confirmação',
    type: 'Conta',
    url: '/conta/planos',
    editable: false,
  },
  {
    key: 'recovery',
    name: 'Regularização do pagamento',
    type: 'Conta',
    url: '/conta/regularizar',
    editable: false,
  },
  {
    key: 'login',
    name: 'Início e login',
    type: 'Acesso',
    url: '/',
    editable: false,
  },
  {
    key: 'onboarding',
    name: 'Primeiro acesso',
    type: 'Acesso',
    url: '/onboarding',
    editable: false,
  },
  {
    key: 'password',
    name: 'Recuperação de senha',
    type: 'Acesso',
    url: '/recuperar-senha',
    editable: false,
  },
  {
    key: 'terms',
    name: 'Termos de uso',
    type: 'Institucional',
    url: '/termos',
    editable: false,
  },
  {
    key: 'privacy',
    name: 'Privacidade',
    type: 'Institucional',
    url: '/privacidade',
    editable: false,
  },
] as const;

function text(value: unknown, label: string, max: number) {
  const result = string(value, label, max);
  if (/[<>\p{Cc}]/u.test(result.replace(/[\r\n\t]/g, '')))
    throw new BadRequestException('PAGE_PLAIN_TEXT_REQUIRED');
  return result;
}

function entries(value: unknown, max: number) {
  if (!Array.isArray(value) || value.length > max)
    throw new BadRequestException('PAGE_SECTION_LIMIT');
  return value as unknown[];
}

export function choice<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T))
    throw new BadRequestException('PAGE_INVALID_DESTINATION_OR_OPTION');
  return value as T;
}

function asset(value: unknown, extensions: string) {
  const path = string(value, 'arquivo', 200);
  // Public site assets only. No arbitrary hosts, proxy fetches, HTML embeds or SVG.
  if (
    !new RegExp(`^/commercial/[a-zA-Z0-9_-]+\\.(?:${extensions})$`, 'i').test(
      path,
    )
  )
    throw new BadRequestException('PAGE_ASSET_INVALID');
  return path;
}

export function salesContent(input: unknown) {
  const row = object(input, [
    'title',
    'subtitle',
    'description',
    'seoTitle',
    'seoDescription',
    'ctaLabel',
    'ctaTarget',
    'image',
    'video',
    'benefits',
    'features',
    'testimonials',
    'faq',
    'hiddenSections',
  ]);
  const cards = (list: unknown) =>
    entries(list, 12).map((item) => {
      const card = object(item, ['title', 'body']);
      return {
        title: text(card.title, 'título', 100),
        body: text(card.body, 'texto', 600),
      };
    });
  return {
    title: text(row.title, 'título', 140),
    subtitle: text(row.subtitle, 'subtítulo', 180),
    description: text(row.description, 'descrição', 600),
    seoTitle: text(row.seoTitle, 'título SEO', 70),
    seoDescription: text(row.seoDescription, 'descrição SEO', 180),
    ctaLabel: text(row.ctaLabel, 'botão', 64),
    ctaTarget: choice(row.ctaTarget, salesActions),
    image: row.image ? asset(row.image, 'avif|webp|png|jpg|jpeg') : null,
    video: row.video ? asset(row.video, 'mp4|webm') : null,
    benefits: cards(row.benefits),
    features: cards(row.features),
    testimonials: cards(row.testimonials),
    faq: cards(row.faq),
    hiddenSections: [
      ...new Set(
        entries(row.hiddenSections, salesSections.length).map((section) =>
          choice(section, salesSections),
        ),
      ),
    ],
  };
}

export type SalesContent = ReturnType<typeof salesContent>;

export function validateSalesMedia(
  content: SalesContent,
  configured = process.env.SYSTEM_PAGE_MEDIA_PATHS ?? '',
) {
  const publishedAssets = new Set(
    configured.split(',').map((path) => path.trim()),
  );
  if (
    [content.image, content.video].some(
      (path) => path && !publishedAssets.has(path),
    )
  )
    throw new BadRequestException('PAGE_ASSET_NOT_PUBLISHED');
}
