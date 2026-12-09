export function readUnitScopeRequirement(client: {query(sql: string): Promise<{rows: Array<Record<string, unknown>>}>}): Promise<boolean>;
export function assertUnitArtifactCompatibility(target: string, kind: 'api'|'web', required: boolean): void;
