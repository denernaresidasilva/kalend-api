import { availableOffer } from '../system-pages/trial-offers.js';
import { assertGrantActor } from '../billing/admin-grant.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { withBillingConflictRetry } from '../billing/transaction-conflict.js';
import { Inject } from '@nestjs/common';
import { validatePlan } from './plan.validation.js';
import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

interface PlanFeatureInput {
  code: string;
  name: string;
  enabled?: boolean;
}

interface CreatePlanInput {
  name: string;
  code: string;
  description?: string;

  monthlyPriceCents: number;
  yearlyPriceCents?: number | null;

  trialEnabled?: boolean;
  trialDays?: number;

  badge?: string;
  isFeatured?: boolean;
  displayOrder?: number;

  maxProfessionals?: number | null;
  maxClients?: number | null;
  maxUnits?: number | null;

  isActive?: boolean;
  isPublic?: boolean;
  maxMessages?: number | null;

  features?: PlanFeatureInput[];
}

interface UpdatePlanInput extends Partial<CreatePlanInput> {}

@Injectable()
export class PlansService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async findAll() {
    return this.prisma.plan.findMany({
      include: {
        features: {
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
      orderBy: [
        {
          displayOrder: 'asc',
        },
        {
          monthlyPriceCents: 'asc',
        },
      ],
    });
  }

  async findPublic() {
    const rows = await this.prisma.plan.findMany({
      where: { isActive: true, isPublic: true },
      select: {
        id: true,
        name: true,
        code: true,
        description: true,
        monthlyPriceCents: true,
        yearlyPriceCents: true,
        trialEnabled: true,
        trialDays: true,
        badge: true,
        isFeatured: true,
        displayOrder: true,
        maxProfessionals: true,
        maxClients: true,
        maxUnits: true,
        maxMessages: true,
        isActive: true,
        isPublic: true,
        addonOffers: {
          where: { enabled: true },
          select: { id: true, name: true, billingInterval: true, unitPriceCents: true, maxQuantity: true },
          orderBy: [{ name: 'asc' }, { billingInterval: 'asc' }],
        },
        trialOffers: {
          select: { id: true, name: true, days: true, enabled: true, startsAt: true, endsAt: true, activations: true, maxActivations: true },
          orderBy: [{ startsAt: 'desc' }, { id: 'asc' }],
        },
        features: {
          where: { enabled: true },
          select: { id: true, code: true, name: true, enabled: true },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: [{ displayOrder: 'asc' }, { monthlyPriceCents: 'asc' }],
    });
    const now = new Date();
    return rows.map(({ trialOffers, ...plan }) => {
      const offer = plan.trialEnabled ? trialOffers.find(row => availableOffer(row, now)) : undefined;
      return {
        ...plan,
        trialEnabled: trialOffers.length ? Boolean(offer) : plan.trialEnabled,
        trialDays: offer?.days ?? (trialOffers.length ? 0 : plan.trialDays),
        trialOffer: offer ? { id: offer.id, name: offer.name } : null,
      };
    });
  }

  async findOne(id: string) {
    const plan = await this.prisma.plan.findUnique({
      where: {
        id,
      },
      include: {
        features: true,
      },
    });

    if (!plan) {
      throw new NotFoundException('Plano não encontrado');
    }

    return plan;
  }

  async create(data: CreatePlanInput, actorId: string) {
    validatePlan(data);
    return withBillingConflictRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          await assertGrantActor(tx, actorId);
          const row = await tx.plan.create({
            data: {
              name: data.name,
              code: data.code.trim().toLowerCase(),
              description: data.description,

              monthlyPriceCents: data.monthlyPriceCents,
              yearlyPriceCents: data.yearlyPriceCents,

              trialEnabled: data.trialEnabled ?? true,
              trialDays: data.trialDays ?? 7,

              badge: data.badge,
              isFeatured: data.isFeatured ?? false,
              displayOrder: data.displayOrder ?? 0,

              maxProfessionals: data.maxProfessionals,
              maxClients: data.maxClients,
              maxUnits: data.maxUnits === undefined ? 1 : data.maxUnits,

              isActive: data.isActive ?? true,
              isPublic: data.isPublic ?? true,
              maxMessages: data.maxMessages,

              features: data.features?.length
                ? {
                    create: data.features.map((feature) => ({
                      code: feature.code.trim().toLowerCase(),
                      name: feature.name,
                      enabled: feature.enabled ?? true,
                    })),
                  }
                : undefined,
            },
            include: {
              features: true,
            },
          });
          await administrativeAudit(
            tx,
            actorId,
            'PLAN',
            row.id,
            'PLAN_CREATED',
            {
              monthlyPriceCents: row.monthlyPriceCents,
              yearlyPriceCents: row.yearlyPriceCents,
              featureCodes: row.features.map((f) => ({
                code: f.code,
                enabled: f.enabled,
              })),
            },
          );
          return row;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }

  async update(id: string, data: UpdatePlanInput, actorId: string) {
    validatePlan(data, true);
    return withBillingConflictRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          await assertGrantActor(tx, actorId);
          const before = await tx.plan.findUnique({
            where: { id },
            include: { features: true },
          });
          if (!before) throw new NotFoundException('Plano não encontrado.');
          if (data.features !== undefined) {
            await tx.planFeature.deleteMany({
              where: {
                planId: id,
              },
            });
          }

          const row = await tx.plan.update({
            where: {
              id,
            },
            data: {
              name: data.name,
              code:
                data.code !== undefined
                  ? data.code.trim().toLowerCase()
                  : undefined,
              description: data.description,

              monthlyPriceCents: data.monthlyPriceCents,
              yearlyPriceCents: data.yearlyPriceCents,

              trialEnabled: data.trialEnabled,
              trialDays: data.trialDays,

              badge: data.badge,
              isFeatured: data.isFeatured,
              displayOrder: data.displayOrder,

              maxProfessionals: data.maxProfessionals,
              maxClients: data.maxClients,
              maxUnits: data.maxUnits,

              isActive: data.isActive,
              isPublic: data.isPublic,
              maxMessages: data.maxMessages,

              features:
                data.features !== undefined
                  ? {
                      create: data.features.map((feature) => ({
                        code: feature.code.trim().toLowerCase(),
                        name: feature.name,
                        enabled: feature.enabled ?? true,
                      })),
                    }
                  : undefined,
            },
            include: {
              features: true,
            },
          });
          await administrativeAudit(tx, actorId, 'PLAN', id, 'PLAN_UPDATED', {
            changedFields: Object.keys(data),
            before: {
              monthlyPriceCents: before.monthlyPriceCents,
              yearlyPriceCents: before.yearlyPriceCents,
              isActive: before.isActive,
              isPublic: before.isPublic,
              features: before.features.map((f) => ({
                code: f.code,
                enabled: f.enabled,
              })),
            },
            after: {
              monthlyPriceCents: row.monthlyPriceCents,
              yearlyPriceCents: row.yearlyPriceCents,
              isActive: row.isActive,
              isPublic: row.isPublic,
              features: row.features.map((f) => ({
                code: f.code,
                enabled: f.enabled,
              })),
            },
          });
          return row;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  }

  async deactivate(id: string, actorId: string) {
    return this.update(id, { isActive: false }, actorId);
  }
}
