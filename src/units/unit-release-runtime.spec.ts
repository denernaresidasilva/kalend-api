import { readFileSync } from 'node:fs';
import { UnitReleaseRuntime } from './unit-release-runtime.js';
vi.mock('node:fs', () => ({ readFileSync: vi.fn() }));
const revision = 'a'.repeat(40);
afterEach(() => vi.resetAllMocks());
it('requires an identified compatible artifact, regardless of an environment flag', async () => {
  const findUnique = vi.fn(), runtime = new UnitReleaseRuntime();
  vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ revision, unitScopeVersion: 0 }));
  expect(await runtime.confirmed({ unitScopeRelease: { findUnique } } as never)).toBeNull();
  expect(findUnique).not.toHaveBeenCalled();
});
it('does not treat an artifact identity as a release attestation', async () => {
  vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ revision, unitScopeVersion: 1 }));
  const findUnique = vi.fn().mockResolvedValue(null);
  expect(await new UnitReleaseRuntime().confirmed({ unitScopeRelease: { findUnique } } as never)).toBeNull();
  expect(findUnique).toHaveBeenCalledWith({ where: { revision } });
});
it('requires the matching protocol in the persisted attestation', async () => {
  vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ revision, unitScopeVersion: 1 }));
  const findUnique = vi.fn().mockResolvedValue({ protocol: 0 });
  const runtime = new UnitReleaseRuntime(), tx = { unitScopeRelease: { findUnique } } as never;
  expect(await runtime.confirmed(tx)).toBeNull();
  findUnique.mockResolvedValue({ protocol: 1 });
  expect(await runtime.confirmed(tx)).toBe(revision);
});
it('fails closed when the artifact identity is missing or malformed', async () => {
  const tx = { unitScopeRelease: { findUnique: vi.fn() } } as never;
  vi.mocked(readFileSync).mockImplementation(() => { throw Error('MISSING'); });
  expect(await new UnitReleaseRuntime().confirmed(tx)).toBeNull();
  vi.mocked(readFileSync).mockReturnValue('{');
  expect(await new UnitReleaseRuntime().confirmed(tx)).toBeNull();
});
