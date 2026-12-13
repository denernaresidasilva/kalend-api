import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAiProvider } from './openai-provider.js';

const input = {
  instructions: 'Use as ferramentas permitidas.',
  untrustedMessage: 'O que vocês oferecem?',
  maxInputTokens: 4000,
  maxOutputTokens: 300,
  timeoutMs: 1000,
  allowedTools: ['catalog'] as const,
};

function configure() {
  vi.stubEnv('KALEND_AI_OPENAI_API_KEY', 'fake-test-key');
  vi.stubEnv('KALEND_AI_OPENAI_ENABLED', 'true');
  vi.stubEnv('KALEND_AI_USD_BRL_CENTS', '700');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('OpenAI assistant provider', () => {
  it('requires explicit enablement and a configured cost ceiling', async () => {
    vi.stubEnv('KALEND_AI_OPENAI_ENABLED', 'false');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const provider = new OpenAiProvider();
    expect(provider.available()).toBe(false);
    await expect(provider.decide(input)).rejects.toThrow(
      'AI_PROVIDER_NOT_CONFIGURED',
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses bounded tool calls and verified usage at the fixed origin', async () => {
    configure();
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    type: 'function',
                    function: { name: 'catalog', arguments: '{}' },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 80,
            prompt_tokens_details: { cached_tokens: 20 },
          },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    const provider = new OpenAiProvider();
    expect(provider.upperBoundCostCents()).toBe(8);
    await expect(provider.decide(input)).resolves.toEqual({
      tool: 'catalog',
      arguments: {},
      usage: {
        inputTokens: 120,
        outputTokens: 80,
        cachedInputTokens: 20,
        pricingVersion: '2026-12-13',
        estimatedCostCents: 1,
      },
    });
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(options.redirect).toBe('error');
    expect(JSON.parse(options.body)).toMatchObject({
      store: false,
      tool_choice: 'required',
      parallel_tool_calls: false,
    });
  });

  it('does not retry ambiguous costs and blocks tools outside the channel allowlist', async () => {
    configure();
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  tool_calls: [
                    {
                      type: 'function',
                      function: { name: 'own_requests', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
          }),
        ),
      );
    vi.stubGlobal('fetch', fetcher);
    const provider = new OpenAiProvider();
    await expect(provider.decide(input)).rejects.toThrow('timeout');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(provider.decide(input)).rejects.toThrow(
      'AI_PROVIDER_INVALID_TOOL',
    );
  });
});

it('transcribes through a separate fixed endpoint with a controlled provider and duration-based cost', async () => {
  configure();
  vi.stubEnv('KALEND_AI_WHATSAPP_AUDIO_ENABLED', 'true');
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    text: 'Quero um horário.', usage: { type: 'duration', seconds: 12 },
  })));
  vi.stubGlobal('fetch', fetcher);
  const provider = new OpenAiProvider();
  await expect(provider.transcribe(Buffer.from('mock media'))).resolves.toEqual({ text: 'Quero um horário.', duration: 12 });
  expect(fetcher.mock.calls[0][0]).toBe('https://api.openai.com/v1/audio/transcriptions');
  expect(fetcher.mock.calls[0][1].body.get('model')).toBe('whisper-1');
  expect(provider.transcriptionCost(12)).toBe(1);
});
