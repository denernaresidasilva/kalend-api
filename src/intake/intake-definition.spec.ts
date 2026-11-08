import {
  intakeDefinition,
  intakeDefinitionDigest,
  intakeAnswers,
} from './intake-definition.js';
const definition = () =>
  intakeDefinition({
    title: 'Formulário fictício QA',
    consentText:
      'Finalidade fictícia de teste.\nRetenção informada pelo estabelecimento.',
    retentionDays: 30,
    fields: [
      {
        id: 'observations',
        label: 'Observações fictícias',
        type: 'TEXT',
        required: false,
      },
      {
        id: 'accepted',
        label: 'Resposta booleana',
        type: 'BOOLEAN',
        required: true,
      },
      {
        id: 'choice',
        label: 'Escolha fictícia',
        type: 'CHOICE',
        required: true,
        options: ['QA A', 'QA B'],
      },
      { id: 'date', label: 'Data', type: 'DATE', required: false },
    ],
  });
it('normalizes a bounded versioned definition with an explicit retention policy and stable digest', () => {
  const d = definition();
  expect(d.schemaVersion).toBe(1);
  expect(intakeDefinitionDigest(d)).toMatch(/^[a-f0-9]{64}$/);
  expect(intakeDefinitionDigest(d)).toBe(intakeDefinitionDigest(definition()));
  expect(() =>
    intakeDefinition({
      title: d.title,
      fields: d.fields,
      consentText: d.consentText,
      retentionDays: 0,
    }),
  ).toThrow();
});
it('accepts false as a required answer, preserves multiline text and does not accept unknown fields', () => {
  const d = definition(),
    a = intakeAnswers(d, {
      accepted: false,
      choice: 'QA A',
      observations: 'QA\nTexto',
    });
  expect(a.accepted).toBe(false);
  expect(a.observations).toBe('QA\nTexto');
  expect(() =>
    intakeAnswers(d, { accepted: true, choice: 'QA A', companyId: 'foreign' }),
  ).toThrow();
  expect(() =>
    intakeAnswers(d, { accepted: 'false', choice: 'QA A' }),
  ).toThrow();
  expect(() => intakeAnswers(d, { accepted: true, choice: 'QA C' })).toThrow();
});
it('rejects invalid dates, unbounded content, duplicated identifiers and prototype-shaped fields', () => {
  expect(() =>
    intakeAnswers(definition(), {
      accepted: true,
      choice: 'QA B',
      date: '2026-02-30',
    }),
  ).toThrow();
  expect(() =>
    intakeAnswers(definition(), {
      accepted: true,
      choice: 'QA B',
      observations: 'x'.repeat(2001),
    }),
  ).toThrow();
  const d = definition();
  expect(() =>
    intakeDefinition({
      title: d.title,
      consentText: d.consentText,
      retentionDays: 30,
      fields: [d.fields[0], d.fields[0]],
    }),
  ).toThrow();
  expect(() =>
    intakeDefinition({
      title: d.title,
      consentText: d.consentText,
      retentionDays: 30,
      fields: [
        { id: 'constructor', label: 'QA', type: 'TEXT', required: false },
      ],
    }),
  ).toThrow();
});

it('accepts a real leap day, normalizes CRLF and rejects control bytes', () => {
  const d = definition(),
    newline = String.fromCharCode(10),
    crlf = String.fromCharCode(13, 10),
    a = intakeAnswers(d, {
      accepted: true,
      choice: 'QA A',
      date: '2024-02-29',
      observations: 'QA' + crlf + 'Linha',
    });
  expect(a.date).toBe('2024-02-29');
  expect(a.observations).toBe('QA' + newline + 'Linha');
  expect(() =>
    intakeAnswers(d, {
      accepted: true,
      choice: 'QA A',
      observations: 'QA' + String.fromCharCode(0),
    }),
  ).toThrow();
});

it('limits the total UTF-8 size before encryption even when individual Unicode fields are valid', () => {
  const fields = Array.from({ length: 30 }, (_, i) => ({
      id: 'f' + i,
      label: 'QA ' + i,
      type: 'TEXT',
      required: true,
    })),
    d = intakeDefinition({
      title: 'QA bounded',
      consentText: 'QA purpose',
      retentionDays: 30,
      fields,
    }),
    answers = Object.fromEntries(fields.map((f) => [f.id, '界'.repeat(2000)]));
  expect(() => intakeAnswers(d, answers)).toThrow('tamanho');
});
