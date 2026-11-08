import { BadRequestException } from '@nestjs/common';
import { boolean, object, string } from '../common/validation.js';
export const WIDGET_FEATURE = 'booking_widget';
export const widgetDefaults = {
  enabled: false,
  label: 'Agendar horário',
  color: '#2563eb',
  position: 'RIGHT',
};
export function widgetSlug(value: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(value))
    throw new BadRequestException('Endereço de empresa inválido.');
  return value;
}
export { publicOrigin } from '../common/public-origin.js';
export function widgetInput(input: unknown) {
  const d = object(input, ['enabled', 'label', 'color', 'position']);
  boolean(d.enabled, 'enabled');
  if (typeof d.enabled !== 'boolean')
    throw new BadRequestException('Ativação obrigatória.');
  const label = string(d.label, 'label', 60),
    color = string(d.color, 'color', 7),
    position = string(d.position, 'position', 5);
  if (!/^#[0-9a-f]{6}$/i.test(color) || !['LEFT', 'RIGHT'].includes(position))
    throw new BadRequestException('Aparência inválida.');
  return { enabled: d.enabled, label, color: color.toLowerCase(), position };
}
export function widgetScript(data: {
  slug: string;
  label: string;
  color: string;
  position: string;
  url: string;
}) {
  // No HTML interpolation, evaluation, tracking, storage, iframe or host-page credential access.
  const payload = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `(()=>{"use strict";const c=${payload};function mount(){if(document.querySelector('[data-kalend-widget="'+c.slug+'"]'))return;const host=document.createElement('div');host.dataset.kalendWidget=c.slug;const root=host.attachShadow({mode:'open'}),style=document.createElement('style'),a=document.createElement('a');style.textContent=':host{position:fixed;bottom:20px;z-index:1000;max-width:calc(100vw - 32px)}a{display:block;padding:14px 20px;border:2px solid #111827;border-radius:28px;background:#fff;color:#111827;font:600 16px/1.4 system-ui,sans-serif;overflow-wrap:anywhere;text-decoration:none;box-shadow:0 3px 16px #0003}a:focus-visible{outline:3px solid #111827;outline-offset:4px}';host.style[c.position==='LEFT'?'left':'right']='16px';a.href=c.url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=c.label;a.style.borderColor=c.color;a.setAttribute('aria-label',c.label+' — abre o agendamento em nova aba');root.append(style,a);document.body.append(host);}if(document.body)mount();else document.addEventListener('DOMContentLoaded',mount,{once:true});})();`;
}
