import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import { integer, object } from '../common/validation.js';
import type { AiDecision, AiProvider, AiToolName } from './provider.js';

import { OPENAI_PRICING as price } from './platform-budget.js';

const descriptions: Record<AiToolName, string> = {
  greeting:
    'Cumprimente ou pergunte como ajudar quando a pessoa ainda não formulou um pedido.',
  knowledge:
    'Consulte informações do serviço ou produto citado e perguntas frequentes.',

  catalog:
    'Liste serviços e valores reais ou responda a uma saudação com opções.',
  availability: 'Consulte horários quando o cliente informar serviço e data.',
  business_info: 'Consulte informações públicas do estabelecimento.',
  prepare_request:
    'Prepare um rascunho, somente para serviço e horário explícitos.',
  own_requests: 'Consulte pedidos da própria conta autenticada.',
  handoff:
    'Encaminhe quando solicitado ou quando a intenção estiver fora do escopo.',
};

function parameters(name: AiToolName, whatsapp: boolean) {
  const fields =
    name === 'knowledge'
      ? ['itemName', 'question']
      : name === 'availability'
        ? whatsapp
          ? ['serviceName', 'date']
          : ['serviceId', 'date', 'professionalId']
        : name === 'prepare_request'
          ? ['serviceId', 'professionalId', 'date', 'startsAt']
          : [];
  return {
    type: 'object',
    properties: Object.fromEntries(
      fields.map((field) => [
        field,
        {
          type:
            field === 'professionalId' && name === 'availability'
              ? ['string', 'null']
              : 'string',
        },
      ]),
    ),
    required: fields,
    additionalProperties: false,
  };
}

@Injectable()
export class OpenAiProvider implements AiProvider {
  readonly id = 'OPENAI:' + price.model;

  private configuration() {
    const key = process.env.KALEND_AI_OPENAI_API_KEY?.trim();
    const exchange = Number(process.env.KALEND_AI_USD_BRL_CENTS);
    return process.env.KALEND_AI_OPENAI_ENABLED === 'true' &&
      key &&
      Number.isSafeInteger(exchange) &&
      exchange > 0 &&
      exchange <= 10000
      ? { key, exchange }
      : null;
  }

  available() {
    return !!this.configuration();
  }

  upperBoundCostCents() {
    const config = this.configuration();
    return config ? this.cost(8000, 0, 1000, config.exchange) : null;
  }

  private cost(
    input: number,
    cached: number,
    output: number,
    exchange: number,
  ) {
    return Math.ceil(
      (((input - cached) * price.inputMicroUsd +
        cached * price.cachedMicroUsd +
        output * price.outputMicroUsd) *
        exchange) /
        1_000_000,
    );
  }

  transcriptionCost(seconds: number) {
    const config = this.configuration();
    if (!config || process.env.KALEND_AI_WHATSAPP_AUDIO_ENABLED !== 'true')
      throw new ServiceUnavailableException('AI_AUDIO_PROVIDER_DISABLED');
    return Math.ceil(
      (Math.max(seconds, 1) * price.transcriptionUsdMinute * config.exchange) /
        60,
    );
  }

  async transcribe(audio: Buffer) {
    const config = this.configuration();
    if (!config || process.env.KALEND_AI_WHATSAPP_AUDIO_ENABLED !== 'true')
      throw new ServiceUnavailableException('AI_AUDIO_PROVIDER_DISABLED');
    const body = new FormData();
    body.set(
      'file',
      new Blob([new Uint8Array(audio)], { type: 'audio/ogg' }),
      'message.ogg',
    );
    body.set('model', price.transcriptionModel);
    body.set('language', 'pt');
    body.set('response_format', 'verbose_json');
    const response = await fetch(
      'https://api.openai.com/v1/audio/transcriptions',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + config.key },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new ServiceUnavailableException('AI_AUDIO_PROVIDER_HTTP_FAILURE');
    }
    const result = (await response.json()) as {
      text?: unknown;
      usage?: { type?: string; seconds?: unknown };
    };
    if (
      typeof result.text !== 'string' ||
      !result.text.trim() ||
      result.text.length > 2000
    )
      throw new ServiceUnavailableException('AI_AUDIO_TRANSCRIPT_INVALID');
    const duration =
      result.usage?.type === 'duration' ? result.usage.seconds : undefined;
    return {
      text: result.text.trim(),
      duration:
        typeof duration === 'number' &&
        Number.isFinite(duration) &&
        duration > 0
          ? duration
          : undefined,
    };
  }

  async decide(
    input: Parameters<AiProvider['decide']>[0],
  ): Promise<AiDecision> {
    const config = this.configuration();
    if (!config)
      throw new ServiceUnavailableException('AI_PROVIDER_NOT_CONFIGURED');
    const tools = input.allowedTools.map((name) => ({
      type: 'function',
      function: {
        name,
        description: descriptions[name],
        strict: true,
        parameters: parameters(name, input.channel === 'WHATSAPP'),
      },
    }));
    const messages = [
      { role: 'system', content: input.instructions },
      {
        role: 'user',
        content: input.untrustedContext
          ? JSON.stringify({
              preferences: input.untrustedContext,
              message: input.untrustedMessage,
            })
          : input.untrustedMessage,
      },
    ];
    // A byte-based ceiling leaves room for framing and tool-schema tokens.
    if (
      Buffer.byteLength(JSON.stringify({ messages, tools })) + 128 >
      input.maxInputTokens
    )
      throw new ServiceUnavailableException('AI_INPUT_LIMIT');
    const signal = AbortSignal.timeout(Math.min(input.timeoutMs, 11000));
    const request = () =>
      fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + config.key,
          'Content-Type': 'application/json',
        },
        redirect: 'error',
        signal,
        body: JSON.stringify({
          model: price.model,
          store: false,
          service_tier: 'default',
          reasoning_effort: 'none',
          messages,
          tools,
          tool_choice: 'required',
          parallel_tool_calls: false,
          max_completion_tokens: input.maxOutputTokens,
        }),
      });
    let response = await request();
    const retryAfter = response.headers.get('retry-after');
    if (
      response.status === 429 &&
      retryAfter !== null &&
      /^(0|1)$/.test(retryAfter)
    ) {
      await response.body?.cancel();
      await delay(Number(retryAfter) * 1000, undefined, { signal });
      response = await request();
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ServiceUnavailableException('AI_PROVIDER_HTTP_FAILURE');
    }
    const result = (await response.json()) as {
      choices?: Array<{
        message?: {
          tool_calls?: Array<{
            type: string;
            function?: { name: AiToolName; arguments: string };
          }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };
    const calls = result.choices?.[0]?.message?.tool_calls;
    const call = calls?.[0]?.function;
    if (
      calls?.length !== 1 ||
      calls[0].type !== 'function' ||
      !call ||
      !input.allowedTools.includes(call.name) ||
      typeof call.arguments !== 'string'
    )
      throw new ServiceUnavailableException('AI_PROVIDER_INVALID_TOOL');
    integer(
      result.usage?.prompt_tokens,
      'inputTokens',
      0,
      input.maxInputTokens,
    );
    integer(
      result.usage?.completion_tokens,
      'outputTokens',
      0,
      input.maxOutputTokens,
    );
    const inputTokens = result.usage!.prompt_tokens!;
    const outputTokens = result.usage!.completion_tokens!;
    const cached = result.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    integer(cached, 'cachedTokens', 0, inputTokens);
    const args = Object.fromEntries(
      Object.entries(
        object(
          JSON.parse(call.arguments),
          parameters(call.name, input.channel === 'WHATSAPP').required,
        ),
      ).filter(([, value]) => value !== null),
    );
    return {
      tool: call.name,
      arguments: args,
      usage: {
        inputTokens,
        outputTokens,
        cachedInputTokens: cached,
        pricingVersion: price.version,
        estimatedCostCents: this.cost(
          inputTokens,
          cached,
          outputTokens,
          config.exchange,
        ),
      },
    };
  }
}
