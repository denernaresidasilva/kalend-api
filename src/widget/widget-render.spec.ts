import { describe, it, expect } from 'vitest';
import { publicWebOrigin } from '../common/public-origin.js';
import {
  widgetInput,
  widgetScript,
  publicOrigin,
  widgetSlug,
} from './widget-render.js';
describe('public widget boundaries', () => {
  it('uses the trusted Web DEV origin only for the matching API DEV without explicit configuration', () => {
    const env = {
      BILLING_PUBLIC_API_URL: 'https://api-dev.kalend.tech',
      AUTH_ALLOWED_ORIGINS: 'https://dev.kalend.tech',
    };
    expect(publicWebOrigin(env)).toBe('https://dev.kalend.tech');
    expect(publicWebOrigin({ ...env, BILLING_PUBLIC_WEB_URL: 'https://web.example.test' }))
      .toBe('https://web.example.test');
    expect(() => publicWebOrigin({ ...env, BILLING_PUBLIC_WEB_URL: '' })).toThrow();
    expect(() => publicWebOrigin({ ...env, BILLING_PUBLIC_API_URL: 'https://api.kalend.tech' })).toThrow();
    expect(() => publicWebOrigin({ ...env, AUTH_ALLOWED_ORIGINS: 'https://dev.kalend.tech.example.test' })).toThrow();
  });
  it('keeps public booking targets on an explicit HTTPS origin', () => {
    for (const value of [
      'http://localhost',
      'https://user:password@example.com',
      'https://example.com/path',
      'https://example.com/?token=x',
    ])
      expect(() => publicOrigin(value)).toThrow();
    expect(publicOrigin('https://dev.kalend.tech')).toBe(
      'https://dev.kalend.tech',
    );
    expect(() => widgetSlug('../another')).toThrow();
  });
  it('rejects CSS injection, unknown fields and unsupported positions', () => {
    const valid = {
      enabled: true,
      label: 'Agendar',
      color: '#2563eb',
      position: 'RIGHT',
    };
    expect(widgetInput(valid)).toEqual(valid);
    for (const changed of [
      { color: 'red;url(x)' },
      { position: 'TOP' },
      { companyId: 'foreign' },
      { enabled: 'true' },
    ])
      expect(() => widgetInput({ ...valid, ...changed })).toThrow();
  });
  it('uses a text node and a fixed trusted destination rather than interpreting customer HTML', () => {
    const script = widgetScript({
      slug: 'qa-company',
      label: '</script><img src=x onerror=alert(1)>',
      color: '#2563eb',
      position: 'LEFT',
      url: 'https://dev.kalend.tech/agendar/qa-company',
    });
    expect(script).not.toContain('</script>');
    expect(script).toContain('a.textContent=c.label');
    expect(script).not.toContain('innerHTML');
    expect(script).toContain('noopener noreferrer');
    expect(script).not.toContain('localStorage');
  });
});
