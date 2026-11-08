import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { object, string, integer } from '../common/validation.js';
export type IntakeField = {
  id: string;
  label: string;
  type: 'TEXT' | 'BOOLEAN' | 'CHOICE' | 'DATE';
  required: boolean;
  options?: string[];
};
export type IntakeDefinition = {
  schemaVersion: 1;
  title: string;
  fields: IntakeField[];
  consentText: string;
  retentionDays: number;
};
function text(value: unknown, name: string, max: number, multiline = false) {
  const v = string(value, name, max).replace(/\r\n/g, '\n');
  for (let i = 0; i < v.length; i++) {
    const n = v.charCodeAt(i);
    if ((n < 32 && !(multiline && n === 10)) || n === 127)
      throw new BadRequestException('Texto contém caracteres de controle.');
  }
  return v;
}
export function intakeDefinition(input: unknown): IntakeDefinition {
  const d = object(input, ['title', 'fields', 'consentText', 'retentionDays']);
  integer(d.retentionDays, 'retentionDays', 1, 3650);
  if (!Array.isArray(d.fields) || !d.fields.length || d.fields.length > 30)
    throw new BadRequestException('Informe de 1 a 30 campos.');
  const fields = d.fields.map((raw) => {
    const f = object(raw, ['id', 'label', 'type', 'required', 'options']),
      id = text(f.id, 'id', 40),
      label = text(f.label, 'label', 120);
    if (
      !/^[a-z][a-z0-9_]{0,39}$/.test(id) ||
      ['constructor', 'prototype', '__proto__'].includes(id)
    )
      throw new BadRequestException('Identificador de campo inválido.');
    if (
      typeof f.required !== 'boolean' ||
      !['TEXT', 'BOOLEAN', 'CHOICE', 'DATE'].includes(
        typeof f.type === 'string' ? f.type : '',
      )
    )
      throw new BadRequestException('Tipo de campo inválido.');
    const base = {
      id,
      label,
      type: f.type as IntakeField['type'],
      required: f.required,
    };
    if (f.type !== 'CHOICE') {
      if (f.options !== undefined)
        throw new BadRequestException(
          'Opções permitidas apenas em campos de escolha.',
        );
      return base;
    }
    if (
      !Array.isArray(f.options) ||
      f.options.length < 2 ||
      f.options.length > 20
    )
      throw new BadRequestException('Informe de 2 a 20 opções.');
    const options = f.options.map((v) => text(v, 'option', 120));
    if (new Set(options).size !== options.length)
      throw new BadRequestException('Opções repetidas.');
    return { ...base, options };
  });
  if (new Set(fields.map((f) => f.id)).size !== fields.length)
    throw new BadRequestException('Campos repetidos.');
  return {
    schemaVersion: 1,
    title: text(d.title, 'title', 120),
    fields,
    consentText: text(d.consentText, 'consentText', 5000, true),
    retentionDays: d.retentionDays as number,
  };
}
export function intakeDefinitionDigest(definition: IntakeDefinition) {
  return createHash('sha256').update(JSON.stringify(definition)).digest('hex');
}
export function intakeAnswers(definition: IntakeDefinition, input: unknown) {
  const data = object(
      input,
      definition.fields.map((f) => f.id),
    ),
    answers: Record<string, string | boolean> = Object.create(null);
  for (const field of definition.fields) {
    const value = data[field.id];
    if (value === undefined || value === null || value === '') {
      if (field.required)
        throw new BadRequestException(`Preencha o campo ${field.id}.`);
      continue;
    }
    if (field.type === 'BOOLEAN') {
      if (typeof value !== 'boolean')
        throw new BadRequestException(`Resposta inválida: ${field.id}.`);
      answers[field.id] = value;
      continue;
    }
    const result = text(
      value,
      field.id,
      field.type === 'TEXT' ? 2000 : 120,
      field.type === 'TEXT',
    );
    if (field.type === 'CHOICE' && !field.options?.includes(result))
      throw new BadRequestException(`Opção inválida: ${field.id}.`);
    if (field.type === 'DATE') {
      const day = new Date(result + 'T12:00:00Z');
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
        !Number.isFinite(day.getTime()) ||
        day.toISOString().slice(0, 10) !== result
      )
        throw new BadRequestException(`Data inválida: ${field.id}.`);
    }
    answers[field.id] = result;
  }
  if (Buffer.byteLength(JSON.stringify(answers), 'utf8') > 90000)
    throw new BadRequestException('Respostas excedem o limite de tamanho.');
  return answers;
}

export function storedIntakeDefinition(
  value: unknown,
  digest: string,
): IntakeDefinition {
  try {
    const { schemaVersion, ...raw } = object(value, [
      'schemaVersion',
      'title',
      'fields',
      'consentText',
      'retentionDays',
    ]);
    if (schemaVersion !== 1) throw Error();
    const d = intakeDefinition(raw);
    if (intakeDefinitionDigest(d) !== digest) throw Error();
    return d;
  } catch {
    throw new ServiceUnavailableException(
      'Definição do formulário indisponível.',
    );
  }
}
