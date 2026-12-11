import { IntakePrivacyService } from '../src/intake/intake-privacy.service.js';
import { ReschedulingService } from '../src/bookings/rescheduling.service.js';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { IntakeService } from '../src/intake/intake.service.js';
import { BookingsService } from '../src/bookings/bookings.service.js';
import { SecretVault } from '../src/billing/secret-vault.js';
import { maintain } from '../src/communication/maintenance.js';

import { OperationsService } from '../src/operations/operations.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
const { connectionString, directory } = nativeTarget(),
  pool = new Pool({ connectionString, max: 6 }),
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: 6 }),
  }),
  ents = new EntitlementsService(db as never),
  ops = new OperationsService(db as never, ents),
  intake = new IntakeService(db as never, ops, ents, new SecretVault()),
  bookings = new BookingsService(db as never, ents);
let a: Awaited<ReturnType<typeof fixture>>,
  b: Awaited<ReturnType<typeof fixture>>;
async function fixture() {
  const company = await db.company.create({
      data: {
        name: 'Campaign QA',
        slug: randomUUID(),
        status: 'ACTIVE',
        timezone: 'America/Sao_Paulo',
      },
    }),
    plan = await db.plan.create({
      data: {
        name: 'Campaign QA',
        code: randomUUID(),
        monthlyPriceCents: 100,
        features: {
          create: [
            {
              code: 'advanced_intake',
              name: 'Campaign QA',
              enabled: true,
            },
            { code: 'gift_cards', name: 'Gift QA', enabled: true },
            { code: 'inventory', name: 'Inventory QA', enabled: true },
          ],
        },
      },
    });
  await db.subscription.create({
    data: {
      companyId: company.id,
      planId: plan.id,
      gateway: 'MANUAL',
      status: 'TRIALING',
      trialEndsAt: new Date(Date.now() + 30 * 86400000),
    },
  });
  const user = await db.user.create({
      data: {
        name: 'QA Owner',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'not-a-login',
      },
    }),
    member = await db.membership.create({
      data: { companyId: company.id, userId: user.id, role: 'OWNER' },
    }),
    actor = {
      companyId: company.id,
      userId: user.id,
      membershipId: member.id,
      role: 'OWNER',
    };
  const professional = await db.professionalProfile.create({
    data: {
      companyId: company.id,
      membershipId: member.id,
      displayName: 'QA Professional',
      availability: {
        create: Array.from({ length: 7 }, (_, weekday) => ({
          weekday,
          startMinute: 0,
          endMinute: 1440,
        })),
      },
    },
  });
  const service = await db.service.create({
    data: {
      companyId: company.id,
      name: 'QA Service',
      priceCents: 3000,
      durationMinutes: 30,
      professionalLinks: {
        create: { professionalId: professional.id },
      },
    },
  });
  return { company, plan, actor, professional, service };
}
beforeAll(async () => {
  if (
    (await pool.query('SHOW data_directory')).rows[0].data_directory !==
    directory
  )
    throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE;CREATE SCHEMA public');
  for (const name of (await readdir('prisma/migrations')).sort())
    if (name !== 'migration_lock.toml')
      await pool.query(
        await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'),
      );
  vi.stubEnv('BILLING_PUBLIC_WEB_URL', 'https://web.qa.invalid');
  vi.stubEnv('GATEWAY_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
}, 120000);
beforeEach(async () => {
  await pool.query(
    'TRUNCATE "Company","User","Plan","AdministrativeAudit","BookingAttribution","BusinessExpense" CASCADE',
  );
  a = await fixture();
  b = await fixture();
});
afterAll(async () => {
  await db.$disconnect();
  await pool.end();
  vi.unstubAllEnvs();
});

async function client(tenant = a) {
  const user = await db.user.create({
      data: {
        name: 'QA intake client',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'unused',
      },
    }),
    member = await db.membership.create({
      data: { companyId: tenant.company.id, userId: user.id, role: 'CLIENT' },
    }),
    customer = await db.customerProfile.create({
      data: {
        companyId: tenant.company.id,
        userId: user.id,
        name: user.name,
        email: user.email,
        phone:
          '+5511' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0'),
      },
    });
  return {
    customer,
    actor: {
      companyId: tenant.company.id,
      userId: user.id,
      membershipId: member.id,
      role: 'CLIENT',
    },
  };
}
async function appointment(
  c: Awaited<ReturnType<typeof client>>,
  professionalId = a.professional.id,
  offset = 0,
) {
  const startsAt = new Date(Date.now() + 2 * 86400000);
  startsAt.setUTCHours(15 + offset, 0, 0, 0);
  const request = await bookings.request(
    a.company.slug,
    {
      idempotencyKey: randomUUID(),
      termsAccepted: true,
      customer: {
        name: c.customer.name,
        email: c.customer.email,
        phone: c.customer.phone,
      },
      items: [
        {
          serviceId: a.service.id,
          professionalId,
          startsAt: startsAt.toISOString(),
        },
      ],
    },
    0,
    c.actor.userId,
  );
  await bookings.decide(a.company.id, request.id, 'CONFIRMED');
  return request;
}
const schema = (title = 'Formulário QA') => ({
  title,
  retentionDays: 30,
  consentText:
    'Consentimento fictício QA. Aceite eletrônico simples, sem certificação qualificada.',
  fields: [
    { id: 'note', label: 'Informação fictícia', type: 'TEXT', required: true },
  ],
});
async function form() {
  const body = { id: randomUUID(), definition: schema() },
    f = await intake.create(a.actor, body);
  await intake.state(a.actor, f.id, { active: true });
  return { f, body };
}
async function assigned(
  c: Awaited<ReturnType<typeof client>>,
  professionalId = a.professional.id,
  offset = 0,
) {
  const { f } = await form(),
    request = await appointment(c, professionalId, offset),
    task = await intake.assign(a.actor, {
      id: randomUUID(),
      requestId: request.id,
      formId: f.id,
    }),
    detail = await intake.detail(c.actor, task.id);
  return { f, request, task, detail };
}
const answer = (digest: string, share = false) => ({
  definitionDigest: digest,
  answers: { note: 'RESPOSTA FICTÍCIA PRIVADA QA' },
  consentAccepted: true,
  shareWithProfessional: share,
});
async function professional() {
  const u = await db.user.create({
      data: {
        name: 'QA professional',
        email: randomUUID() + '@qa.invalid',
        passwordHash: 'unused',
      },
    }),
    m = await db.membership.create({
      data: { companyId: a.company.id, userId: u.id, role: 'PROFESSIONAL' },
    }),
    p = await db.professionalProfile.create({
      data: {
        companyId: a.company.id,
        membershipId: m.id,
        displayName: 'QA professional',
        availability: {
          create: Array.from({ length: 7 }, (_, weekday) => ({
            weekday,
            startMinute: 0,
            endMinute: 1440,
          })),
        },
      },
    });
  await db.service.update({
    where: { id: a.service.id },
    data: { professionalLinks: { create: { professionalId: p.id } } },
  });
  return {
    p,
    actor: {
      companyId: a.company.id,
      userId: u.id,
      membershipId: m.id,
      role: 'PROFESSIONAL',
    },
  };
}

it('creates immutable revisions, preserves assigned versions and enforces deferred current-version and tenant foreign keys', async () => {
  const c = await client(),
    { f, body } = await form();
  expect((await intake.create(a.actor, body)).id).toBe(f.id);
  const request = await appointment(c),
    task = await intake.assign(a.actor, {
      id: randomUUID(),
      requestId: request.id,
      formId: f.id,
    });
  await intake.revise(a.actor, f.id, {
    expectedVersion: 1,
    definition: schema('QA revisão 2'),
  });
  expect((await intake.detail(c.actor, task.id)).version).toBe(1);
  const original = await intake.detail(c.actor, task.id);
  await intake.respond(c.actor, task.id, answer(original.definitionDigest));
  const personal = await new IntakePrivacyService(
    db as never,
    new SecretVault(),
  ).list(c.actor.userId);
  expect(personal.entries[0].assignment.revision.form.name).toBe(
    'Formulário QA',
  );
  expect((await intake.forms(a.actor)).forms[0].currentVersion).toBe(2);
  await expect(
    intake.revise(a.actor, f.id, { expectedVersion: 1, definition: schema() }),
  ).rejects.toThrow('alterado');
  await expect(
    db.intakeForm.update({ where: { id: f.id }, data: { currentVersion: 99 } }),
  ).rejects.toThrow();
  await expect(
    db.intakeRevision.updateMany({
      where: { formId: f.id },
      data: { definitionDigest: '0'.repeat(64) },
    }),
  ).rejects.toThrow('immutable');
  await expect(
    intake.assign(b.actor, {
      id: randomUUID(),
      requestId: request.id,
      formId: f.id,
    }),
  ).rejects.toThrow();
});
it('requires the correct informed consent and encrypts bounded answers with immutable metadata and replay checks', async () => {
  const c = await client(),
    { task, detail } = await assigned(c);
  await expect(
    intake.respond(c.actor, task.id, {
      ...answer(detail.definitionDigest),
      consentAccepted: false,
    }),
  ).rejects.toThrow();
  await expect(
    intake.respond(c.actor, task.id, answer('0'.repeat(64))),
  ).rejects.toThrow('versão');
  const attachment = {
      name: 'Exame QA.pdf',
      base64: Buffer.from('%PDF-1.4\n% QA synthetic\n%%EOF').toString('base64'),
    },
    input = { ...answer(detail.definitionDigest), attachment };
  await expect(intake.respond(c.actor, task.id, {
    ...input, attachment: { ...attachment, name: '../../exame.pdf' },
  })).rejects.toThrow('PDF');
  const [one, two] = await Promise.all([
      intake.respond(c.actor, task.id, input),
      intake.respond(c.actor, task.id, input),
    ]);
  expect(one.id).toBe(two.id);
  expect(await db.intakeResponse.count()).toBe(1);
  const payload = await db.intakeResponsePayload.findUniqueOrThrow({
    where: { responseId: one.id },
  });
  expect(payload.ciphertext).not.toContain(input.answers.note);
  expect(JSON.stringify(await db.administrativeAudit.findMany())).not.toContain(
    input.answers.note,
  );
  expect((await intake.view(c.actor, one.id)).answers).toEqual(input.answers);
  const viewed = await intake.view(c.actor, one.id);
  expect(viewed.signatureEvidence).toMatchObject({
    kind: 'KALEND_INTERNAL_E_SIGNATURE',
    version: 1,
    verified: true,
    formVersion: detail.version,
    definitionDigest: detail.definitionDigest,
    contentDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect((await intake.view(a.actor, one.id)).answers).toEqual(input.answers);
  expect((await intake.view(a.actor, one.id)).attachment).toEqual(attachment);
  await expect(intake.view(b.actor, one.id)).rejects.toThrow();
  const privacy = new IntakePrivacyService(db as never, new SecretVault());
  const exported = await privacy.exportOwn(c.actor.userId, one.id);
  expect(exported.attachment).toEqual(attachment);
  expect(exported.signatureEvidence).toEqual(viewed.signatureEvidence);
  const submissionAudit = await db.administrativeAudit.findFirstOrThrow({
    where: { entityType: 'INTAKE_RESPONSE', entityId: one.id, action: 'INTAKE_RESPONSE_SUBMITTED' },
  });
  expect(submissionAudit.detail).toMatchObject({
    signatureVersion: 1,
    assignmentId: task.id,
    actorId: c.actor.userId,
    formVersion: detail.version,
    definitionDigest: detail.definitionDigest,
    contentDigest: viewed.signatureEvidence!.contentDigest,
  });
  await expect(db.administrativeAudit.update({
    where: { id: submissionAudit.id }, data: { detail: { signatureVersion: 0 } },
  })).rejects.toThrow();
  await expect(privacy.exportOwn(b.actor.userId, one.id)).rejects.toThrow();
  const storedAttachment = await db.intakeResponseAttachment.findUniqueOrThrow({ where: { responseId: one.id } });
  expect(storedAttachment.ciphertext).not.toContain(attachment.base64);
  await expect(db.intakeResponseAttachment.deleteMany()).rejects.toThrow('retention');
  await expect(intake.respond(c.actor, task.id, answer(detail.definitionDigest))).rejects.toThrow('imutável');
  await expect(
    intake.respond(c.actor, task.id, {
      ...input,
      answers: { note: 'different' },
    }),
  ).rejects.toThrow('imutável');
  await expect(
    db.intakeResponse.updateMany({ data: { shareWithProfessional: true } }),
  ).rejects.toThrow('immutable');
  await expect(
    db.intakeResponsePayload.updateMany({ data: { ciphertext: 'bad' } }),
  ).rejects.toThrow('immutable');
  await expect(db.intakeResponsePayload.deleteMany()).rejects.toThrow(
    'retention',
  );
});
it('isolates customers and professionals and rechecks sensitive-data revocation instead of trusting a stale session', async () => {
  const c = await client(),
    other = await client(),
    p = await professional(),
    { task, detail } = await assigned(c, p.p.id),
    r = await intake.respond(c.actor, task.id, answer(detail.definitionDigest));
  await expect(intake.detail(other.actor, task.id)).rejects.toThrow();
  await expect(intake.view(other.actor, r.id)).rejects.toThrow();
  await expect(intake.view(b.actor, r.id)).rejects.toThrow();
  await expect(intake.view(p.actor, r.id)).rejects.toThrow('compartilhamento');
  await expect(
    intake.respond(a.actor, task.id, answer(detail.definitionDigest)),
  ).rejects.toThrow();
  const second = await assigned(c, p.p.id, 1),
    shared = await intake.respond(
      c.actor,
      second.task.id,
      answer(second.detail.definitionDigest, true),
    );
  expect((await intake.view(p.actor, shared.id)).answers.note).toContain(
    'FICTÍCIA',
  );
  await db.membership.update({
    where: { id: p.actor.membershipId },
    data: { restrictedCapabilities: ['sensitive_data'] },
  });
  await expect(intake.view(p.actor, shared.id)).rejects.toThrow('revogada');
});
it('expires private content without removing immutable response evidence or other nonexpired payloads', async () => {
  const c = await client(),
    one = await assigned(c),
    r = await intake.respond(
      c.actor,
      one.task.id,
      answer(one.detail.definitionDigest),
    ),
    two = await assigned(c, a.professional.id, 1),
    id = randomUUID(),
    now = Date.now();
  await db.intakeResponse.create({
    data: {
      id,
      companyId: a.company.id,
      assignmentId: two.task.id,
      actorId: c.actor.userId,
      contentDigest: '0'.repeat(64),
      consentMethod: 'AUTHENTICATED_CHECKBOX',
      shareWithProfessional: false,
      acceptedAt: new Date(now - 2 * 86400000),
      expiresAt: new Date(now - 86400000),
    },
  });
  await db.intakeResponsePayload.create({
    data: {
      responseId: id,
      companyId: a.company.id,
      ciphertext: 'QA expired fixture',
    },
  });
  await db.intakeResponseAttachment.create({
    data: {
      responseId: id, companyId: a.company.id,
      ciphertext: 'QA expired attachment fixture', contentDigest: '0'.repeat(64),
    },
  });
  await expect(intake.view(c.actor, id)).rejects.toThrow('retenção');
  const result = await maintain(db as never);
  expect(result.expiredIntakePayloads).toBe(1);
  expect(
    await db.intakeResponsePayload.findUnique({ where: { responseId: id } }),
  ).toBeNull();
  expect(await db.intakeResponseAttachment.findUnique({ where: { responseId: id } })).toBeNull();
  expect(await db.intakeResponse.count()).toBe(2);
  expect(
    await db.intakeResponsePayload.findUnique({ where: { responseId: r.id } }),
  ).not.toBeNull();
});

it('does not transfer sensitive-data consent silently on rescheduling and permits personal withdrawal/export without the paid feature', async () => {
  const privacy = new IntakePrivacyService(db as never, new SecretVault()),
    rescheduling = new ReschedulingService(db as never, ops),
    c = await client(),
    other = await client(),
    p = await professional(),
    next = await professional(),
    { task, detail, request } = await assigned(c, p.p.id),
    r = await intake.respond(
      c.actor,
      task.id,
      answer(detail.definitionDigest, true),
    );
  expect((await intake.view(p.actor, r.id)).answers.note).toContain('FICTÍCIA');
  const item = await db.bookingRequestItem.findFirstOrThrow({
    where: { requestId: request.id },
  });
  await rescheduling.move(a.actor, request.id, {
    idempotencyKey: randomUUID(),
    reason: 'QA clinician changed',
    items: [
      {
        itemId: item.id,
        professionalId: next.p.id,
        startsAt: new Date(item.startsAt.getTime() + 3600000).toISOString(),
      },
    ],
  });
  await expect(intake.view(p.actor, r.id)).rejects.toThrow();
  await expect(intake.view(next.actor, r.id)).rejects.toThrow(
    'compartilhamento',
  );
  await intake.sharing(c.actor, r.id, { professionalConsent: true });
  expect((await intake.view(next.actor, r.id)).answers.note).toContain(
    'FICTÍCIA',
  );
  await db.planFeature.updateMany({
    where: { planId: a.plan.id, code: 'advanced_intake' },
    data: { enabled: false },
  });
  expect((await privacy.list(c.actor.userId)).entries).toHaveLength(1);
  await expect(privacy.exportOwn(other.actor.userId, r.id)).rejects.toThrow();
  await privacy.revoke(c.actor.userId, r.id);
  await privacy.revoke(c.actor.userId, r.id);
  await expect(intake.view(next.actor, r.id)).rejects.toThrow(
    'compartilhamento',
  );
  expect(
    (await privacy.exportOwn(c.actor.userId, r.id)).answers.note,
  ).toContain('FICTÍCIA');
  expect(
    await db.administrativeAudit.count({
      where: {
        entityId: r.id,
        action: 'INTAKE_PROFESSIONAL_CONSENT_WITHDRAWN',
      },
    }),
  ).toBe(1);
});
it('does not leak private plaintext through malformed encrypted content errors or record a successful read when integrity fails', async () => {
  const c = await client(),
    { createHash } = await import('node:crypto'),
    vault = new SecretVault();
  for (const [index, mode] of ['DIGEST', 'JSON', 'AAD'].entries()) {
    const { task, detail } = await assigned(c, a.professional.id, index),
      id = randomUUID(),
      privateText = 'FICTÍCIO QA conteúdo que não pode aparecer no erro',
      canonical =
        mode === 'JSON'
          ? privateText
          : JSON.stringify({
              schemaVersion: 1,
              definitionDigest: detail.definitionDigest,
              answers: { note: privateText },
              shareWithProfessional: false,
            }),
      scope =
        mode === 'AAD'
          ? 'wrong-qa-scope'
          : `${a.company.id}:intake:${task.id}:${id}`,
      ciphertext = vault.encrypt(canonical, scope),
      now = new Date();
    await db.intakeResponse.create({
      data: {
        id,
        companyId: a.company.id,
        assignmentId: task.id,
        actorId: c.actor.userId,
        contentDigest:
          mode === 'DIGEST'
            ? '0'.repeat(64)
            : createHash('sha256').update(ciphertext).digest('hex'),
        consentMethod: 'AUTHENTICATED_CHECKBOX',
        shareWithProfessional: false,
        acceptedAt: now,
        expiresAt: new Date(now.getTime() + 86400000),
      },
    });
    await db.intakeResponsePayload.create({
      data: { responseId: id, companyId: a.company.id, ciphertext },
    });
    try {
      await intake.view(c.actor, id);
      throw Error('PRIVATE_CONTENT_WAS_RETURNED');
    } catch (error) {
      expect((error as { getStatus?: () => number }).getStatus?.()).toBe(503);
      expect(String(error)).not.toContain(privateText);
    }
    expect(
      await db.administrativeAudit.count({
        where: { entityId: id, action: 'INTAKE_RESPONSE_VIEWED' },
      }),
    ).toBe(0);
  }
});
