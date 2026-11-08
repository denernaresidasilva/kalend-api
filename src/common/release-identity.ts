import { readFileSync } from 'node:fs';
export function releaseRevision(): string | null {
  try {
    const value=JSON.parse(readFileSync(new URL('../release.json',import.meta.url),'utf8')) as {revision?:unknown};
    return typeof value.revision==='string'&&/^[a-f0-9]{40}$/.test(value.revision)?value.revision:null;
  } catch { return null; }
}
