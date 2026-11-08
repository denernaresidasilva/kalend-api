// Outer queries must always supply companyId. Composite FKs keep links in that company.
export function catalogUnit(unitId: string | null = null) {
  return unitId ? { id: unitId } : { isDefault: true };
}
export function catalogScope(unitId: string | null = null) {
  return { unitLinks: { some: { unit: catalogUnit(unitId) } } };
}
export function professionalUnitScope(unitId: string | null = null) {
  return {
    ...catalogScope(unitId),
    membership: {
      isActive: true,
      user: { isActive: true },
      role: {
        in: ['OWNER', 'ADMIN', 'PROFESSIONAL'] as (
          'OWNER' | 'ADMIN' | 'PROFESSIONAL'
        )[],
      },
      OR: [
        { role: 'OWNER' as const },
        { unitAccessMode: 'ALL' },
        { unitAccess: { some: { unit: catalogUnit(unitId) } } },
      ],
    },
  };
}
