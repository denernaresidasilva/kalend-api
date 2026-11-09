import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { nativeTarget } from './support/native-postgres.js';
import { transferInventory } from '../src/operations/inventory-transfer-domain.js';
import { InventoryTransfersService } from '../src/operations/inventory-transfers.service.js';
import { InventoryService } from '../src/operations/inventory.service.js';
import { OperationsService } from '../src/operations/operations.service.js';
import { EntitlementsService } from '../src/billing/entitlements.service.js';
const { connectionString, directory } = nativeTarget();
const pool = new Pool({ connectionString });
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const rights = new EntitlementsService(db as never), ops = new OperationsService(db as never, rights);
const transfers = new InventoryTransfersService(db as never, ops, rights), inventory = new InventoryService(db as never, ops, rights);
async function fixture() {
  const company = await db.company.create({ data: { name: 'Transferência fictícia QA', slug: randomUUID() } });
  const user = await db.user.create({ data: { name: 'QA', email: randomUUID() + '@qa.invalid', passwordHash: 'unused' } });
  const member = await db.membership.create({ data: { companyId: company.id, userId: user.id, role: 'OWNER' } });
  const plan = await db.plan.create({ data: { name: 'QA', code: randomUUID(), monthlyPriceCents: 100,
    features: { create: ['inventory', 'multi_units'].map(code => ({ code, name: code, enabled: true })) } } });
  await db.subscription.create({ data: { companyId: company.id, planId: plan.id, gateway: 'MANUAL', status: 'TRIALING', trialEndsAt: new Date(Date.now() + 86400000) } });
  // Storage-only destination. No activation bypass: public service must reject it.
  const draft = await db.businessUnit.create({ data: { companyId: company.id, name: 'Preparação QA', slug: randomUUID() } });
  const product = await db.posProduct.create({ data: { companyId: company.id, name: 'Material QA', priceCents: 200, stockManaged: true, stockMilli: 4000 } });
  const supplier = await db.posInventorySupplier.create({ data: { companyId: company.id, name: 'Fornecedor fictício' } });
  const lots = [];
  for (const [i, qty, cost] of [[0, 1000, 123], [1, 3000, 237]]) {
    lots.push(await db.posInventoryLot.create({ data: { companyId: company.id, productId: product.id,
      code: 'QA-' + i, supplierId: supplier.id, quantityMilli: qty, unitCostCents: cost,
      expiresAt: new Date(Date.now() + (i ? 86400000 : -86400000)) } }));
  }
  return { company, draft, product, lots, actor: { companyId: company.id, userId: user.id, membershipId: member.id, role: 'OWNER' },
    input: { companyId: company.id, sourceUnitId: null, targetUnitId: draft.id, productId: product.id,
      quantityMilli: 1500, actorId: user.id, reason: 'Movimentação física fictícia QA', idempotencyKey: randomUUID(), requestHash: 'a'.repeat(64) } };
}
let f: Awaited<ReturnType<typeof fixture>>;
const execute = () => db.$transaction(tx => transferInventory(tx, f.input));
beforeAll(async () => {
  if ((await pool.query('SHOW data_directory')).rows[0].data_directory !== directory) throw Error('WRONG_CLUSTER');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  for (const name of (await readdir('prisma/migrations')).sort()) if (name !== 'migration_lock.toml')
    await pool.query(await readFile(`prisma/migrations/${name}/migration.sql`, 'utf8'));
}, 120000);
beforeEach(async () => { f = await fixture(); });
afterAll(async () => { await db.$disconnect(); await pool.end(); });
it('balances two lots including expired provenance without changing aggregate stock or revenue', async () => {
  const row = await execute();
  expect(row).toMatchObject({ sealed: true, quantityMilli: 1500, costMilliCents: 241500n });
  const lines = await db.posInventoryTransferLine.findMany({ where: { transferId: row.id }, include: {
    outMovement: { include: { lot: true } }, inMovement: { include: { lot: true } } } });
  expect(lines).toHaveLength(2);
  for (const line of lines) {
    expect(line.outMovement.costMilliCents + line.inMovement.costMilliCents).toBe(0n);
    const src = line.outMovement.lot, dst = line.inMovement.lot;
    expect(dst).toMatchObject({ code: src.code, expiresAt: src.expiresAt, supplierId: src.supplierId, unitCostCents: src.unitCostCents, unitId: f.draft.id });
  }
  expect((await db.posProduct.findUniqueOrThrow({ where: { id: f.product.id } })).stockMilli).toBe(4000);
  expect((await db.posInventoryLot.aggregate({ where: { productId: f.product.id }, _sum: { quantityMilli: true } }))._sum.quantityMilli).toBe(4000);
  expect(await db.posSale.count({ where: { companyId: f.company.id } })).toBe(0);
  expect(await db.posReceipt.count({ where: { companyId: f.company.id } })).toBe(0);
});
it('replays exactly once and refuses changed quantity or direction with same key', async () => {
  const row = await execute();
  expect((await execute()).id).toBe(row.id);
  await expect(db.$transaction(tx => transferInventory(tx, { ...f.input, quantityMilli: 500 }))).rejects.toThrow('Chave');
  await expect(db.$transaction(tx => transferInventory(tx, { ...f.input, sourceUnitId: f.draft.id, targetUnitId: null }))).rejects.toThrow('Chave');
  expect(await db.posInventoryOperation.count({ where: { companyId: f.company.id } })).toBe(2);
});
it('rolls back stock and operations when source is insufficient', async () => {
  await expect(db.$transaction(tx => transferInventory(tx, { ...f.input, quantityMilli: 5000 }))).rejects.toThrow('Estoque insuficiente');
  expect(await db.posInventoryOperation.count({ where: { companyId: f.company.id } })).toBe(0);
  expect((await db.posInventoryLot.findUniqueOrThrow({ where: { id: f.lots[0].id } })).quantityMilli).toBe(1000);
});
it('rolls back completed transfer and quantities if later transaction work fails', async () => {
  await expect(db.$transaction(async tx => { await transferInventory(tx, f.input); throw Error('AUDIT_UNAVAILABLE'); })).rejects.toThrow('AUDIT_UNAVAILABLE');
  expect(await db.posInventoryTransfer.count({ where: { companyId: f.company.id } })).toBe(0);
  expect((await db.posProduct.findUniqueOrThrow({ where: { id: f.product.id } })).stockMilli).toBe(4000);
});
it('forbids unilateral restore in service and suppresses restore control in dashboard', async () => {
  const row = await execute();
  const movement = await db.posInventoryMovement.findFirstOrThrow({ where: { operationId: row.sourceOperationId } });
  await expect(inventory.restore(f.actor, movement.id, { quantityMilli: 500, reason: 'QA', idempotencyKey: randomUUID() })).rejects.toThrow('Transfira de volta');
  const board = await inventory.dashboard(f.actor);
  expect(board.movements.filter(m => m.operation.type === 'TRANSFER_OUT').every(m => m.restorableMilli === 0)).toBe(true);
});
it('SQL forbids unilateral restoration and post-seal appended movements', async () => {
  const row = await execute();
  const movement = await db.posInventoryMovement.findFirstOrThrow({ where: { operationId: row.sourceOperationId } });
  await expect(db.$transaction(async tx => {
    const op = await tx.posInventoryOperation.create({ data: { companyId: f.company.id, actorId: f.actor.userId, sourceKey: randomUUID(), requestHash: 'a', type: 'RETURN', reason: 'QA' } });
    await tx.posInventoryMovement.create({ data: { companyId: f.company.id, operationId: op.id, lotId: movement.lotId, restoreOfId: movement.id, quantityMilli: 500, costMilliCents: 61500n } });
  })).rejects.toThrow('balanced reverse transfer');
  await expect(db.posInventoryMovement.create({ data: { companyId: f.company.id, operationId: row.sourceOperationId,
    lotId: movement.lotId, quantityMilli: -500, costMilliCents: -61500n } })).rejects.toThrow('closed');
  await expect(db.posInventoryTransfer.update({ where: { id: row.id }, data: { reason: 'changed' } })).rejects.toThrow('immutable');
});
it('SQL refuses orphan transfer operations at commit', async () => {
  await expect(db.$transaction(tx => tx.posInventoryOperation.create({ data: { companyId: f.company.id,
    actorId: f.actor.userId, sourceKey: randomUUID(), requestHash: 'a'.repeat(64), type: 'TRANSFER_OUT', reason: 'QA' } }))).rejects.toThrow('Orphan');
});
it('API refuses DRAFT target, self-target, foreign target, missing confirmation and injected source', async () => {
  const body = { targetUnitId: f.draft.id, productId: f.product.id, quantityMilli: 500, reason: 'QA', idempotencyKey: randomUUID(), confirmed: true };
  await expect(transfers.create(f.actor, body)).rejects.toThrow('Unidade não autorizada');
  const main = await db.businessUnit.findFirstOrThrow({ where: { companyId: f.company.id, isDefault: true } });
  await expect(transfers.create(f.actor, { ...body, targetUnitId: main.id })).rejects.toThrow('diferente');
  await expect(transfers.create(f.actor, { ...body, targetUnitId: randomUUID() })).rejects.toThrow('não encontrada');
  await expect(transfers.create(f.actor, { ...body, confirmed: false })).rejects.toThrow('Confirme');
  await expect(transfers.create(f.actor, { ...body, sourceUnitId: main.id })).rejects.toThrow();
  expect((await transfers.targets(f.actor)).units).toEqual([]);
  expect(await db.posInventoryTransfer.count({ where: { companyId: f.company.id } })).toBe(0);
});
it('history is scoped and foreign cursors are refused', async () => {
  const row = await execute();
  expect((await transfers.history(f.actor, {})).items.map(item => item.id)).toEqual([row.id]);
  const other = await fixture();
  expect((await transfers.history(other.actor, {})).items).toEqual([]);
  await expect(transfers.history(other.actor, { cursor: row.id })).rejects.toThrow('Página não encontrada');
});
it('serializes simultaneous identical requests and preserves one ledger', async () => {
  const results = await Promise.all(Array.from({ length: 3 }, () => ops.change(f.actor, ['OWNER'], tx => transferInventory(tx, f.input))));
  expect(new Set(results.map(row => row.id)).size).toBe(1);
  expect(await db.posInventoryOperation.count({ where: { companyId: f.company.id } })).toBe(2);
});
it('allows only a balanced reverse transfer to restore physical quantity', async () => {
  await execute();
  await db.$transaction(tx => transferInventory(tx, { ...f.input, sourceUnitId: f.draft.id, targetUnitId: null,
    quantityMilli: 1500, idempotencyKey: randomUUID(), requestHash: 'b'.repeat(64), reason: 'Devolução física QA' }));
  expect((await db.posInventoryLot.aggregate({ where: { productId: f.product.id, unitId: null }, _sum: { quantityMilli: true } }))._sum.quantityMilli).toBe(4000);
  expect((await db.posProduct.findUniqueOrThrow({ where: { id: f.product.id } })).stockMilli).toBe(4000);
});
it('SQL prevents deleting line history or sealing a parent without its pairs', async () => {
  const row = await execute();
  await expect(db.posInventoryTransferLine.deleteMany({ where: { transferId: row.id } })).rejects.toThrow('immutable');
  await expect(db.$transaction(async tx => {
    const common = { companyId: f.company.id, actorId: f.actor.userId, requestHash: 'c'.repeat(64), reason: 'QA' };
    const out = await tx.posInventoryOperation.create({ data: { ...common, type: 'TRANSFER_OUT', sourceKey: randomUUID() } });
    const incoming = await tx.posInventoryOperation.create({ data: { ...common, unitId: f.draft.id, type: 'TRANSFER_IN', sourceKey: randomUUID() } });
    const parent = await tx.posInventoryTransfer.create({ data: { ...f.input, requestHash: common.requestHash,
      sourceOperationId: out.id, targetOperationId: incoming.id, costMilliCents: 0n, idempotencyKey: randomUUID() } });
    await tx.posInventoryTransfer.update({ where: { id: parent.id }, data: { sealed: true } });
  })).rejects.toThrow('incomplete or unbalanced');
});
it('rechecks live inventory capability even on direct internal service calls', async () => {
  await db.membership.update({ where: { id: f.actor.membershipId }, data: { role: 'ADMIN', restrictedCapabilities: ['inventory'] } });
  const actor = { ...f.actor, role: 'ADMIN' };
  await expect(transfers.create(actor, { targetUnitId: f.draft.id, productId: f.product.id,
    quantityMilli: 500, reason: 'QA', idempotencyKey: randomUUID(), confirmed: true })).rejects.toThrow();
  await expect(inventory.move(actor, { productId: f.product.id, type: 'ENTRY', quantityMilli: 500,
    unitCostCents: 123, reason: 'QA', idempotencyKey: randomUUID() })).rejects.toThrow();
  expect(await db.posInventoryOperation.count({ where: { companyId: f.company.id } })).toBe(0);
});
