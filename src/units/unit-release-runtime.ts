import { Injectable } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import type { Prisma } from '@prisma/client';
@Injectable()
export class UnitReleaseRuntime {
  protected artifactRevision(): string | null {
    let revision: string;
    try {
      const data = JSON.parse(readFileSync(new URL('../release.json', import.meta.url), 'utf8')) as { revision?: unknown; unitScopeVersion?: unknown };
      if (data.unitScopeVersion !== 1 || typeof data.revision !== 'string' || !/^[a-f0-9]{40}$/.test(data.revision)) return null;
      revision = data.revision;
    } catch { return null; }
    return revision;
  }
  async confirmed(tx: Prisma.TransactionClient): Promise<string | null> {
    const revision = this.artifactRevision();
    if (!revision) return null;
    const proof = await tx.unitScopeRelease.findUnique({ where: { revision } });
    return proof?.protocol === 1 ? revision : null;
  }
}
