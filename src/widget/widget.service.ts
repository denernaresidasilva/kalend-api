import {assertCompanySettingsAccess} from '../units/company-settings-access.js';
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import QRCode from 'qrcode';
import { PrismaService } from '../prisma/prisma.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import type { Operator } from '../operations/operations.service.js';
import { administrativeAudit } from '../common/administrative-audit.js';
import { publicWebOrigin } from '../common/public-origin.js';
import {
  publicOrigin,
  widgetDefaults,
  widgetInput,
  widgetScript,
  widgetSlug,
  WIDGET_FEATURE,
} from './widget-render.js';
@Injectable()
export class WidgetService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EntitlementsService)
    private readonly entitlements: EntitlementsService,
  ) {}
  private urls(slug: string) {
    const web = publicWebOrigin(),
      api = publicOrigin(process.env.BILLING_PUBLIC_API_URL);
    return {
      bookingUrl: web + '/agendar/' + widgetSlug(slug),
      scriptUrl: api + '/public/widgets/' + slug + '/script.js',
      qrUrl: api + '/public/widgets/' + slug + '/qr.svg',
    };
  }
  async settings(actor: Operator) {
    if (!['OWNER', 'ADMIN'].includes(actor.role))
      throw new ForbiddenException();
    const member = await this.db.membership.findFirst({
      where: {
        id: actor.membershipId,
        companyId: actor.companyId,
        userId: actor.userId,
        role: { in: ['OWNER', 'ADMIN'] },
        isActive: true,
        user: { isActive: true },
      },
    });
    if (!member) throw new ForbiddenException();
    let entitled = true;
    try {
      await this.entitlements.assertFeature(actor.companyId, WIDGET_FEATURE);
    } catch (e) {
      if (e instanceof ForbiddenException) entitled = false;
      else throw e;
    }
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: actor.companyId },
      select: { slug: true },
    });
    return {
      entitled,
      settings:
        (await this.db.bookingWidgetSettings.findUnique({
          where: { companyId: actor.companyId },
        })) ?? widgetDefaults,
      ...this.urls(company.slug),
    };
  }
  async save(actor: Operator, input: unknown) {
    const data = widgetInput(input);
    return this.db.$transaction(
      async (tx) => {
        await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);
        const member = await tx.membership.findFirst({
          where: {
            id: actor.membershipId,
            companyId: actor.companyId,
            userId: actor.userId,
            role: { in: ['OWNER', 'ADMIN'] },
            isActive: true,
            user: { isActive: true },
          },
        });
        if (!member || !['OWNER', 'ADMIN'].includes(actor.role))
          throw new ForbiddenException();
        await this.entitlements.assertFeature(
          actor.companyId,
          WIDGET_FEATURE,
          tx,
        );
        const settings = await tx.bookingWidgetSettings.upsert({
          where: { companyId: actor.companyId },
          create: { companyId: actor.companyId, ...data },
          update: data,
        });
        await administrativeAudit(
          tx,
          actor.userId,
          'COMPANY',
          actor.companyId,
          'WIDGET_SETTINGS_CHANGED',
          {
            enabled: data.enabled,
            color: data.color,
            position: data.position,
            labelChanged: true,
          },
          actor.companyId,
        );
        return settings;
      },
      { isolationLevel: 'Serializable' },
    );
  }
  private async publicSettings(slug: string) {
    widgetSlug(slug);
    const company = await this.db.company.findFirst({
      where: {
        slug,
        isActive: true,
        status: { in: ['ACTIVE', 'TRIAL'] },
        administrativeStatus: 'ACTIVE',
      },
      select: { id: true, slug: true, bookingWidgetSettings: true },
    });
    if (!company?.bookingWidgetSettings?.enabled)
      throw new NotFoundException('Widget indisponível.');
    try {
      await this.entitlements.assertFeature(company.id, WIDGET_FEATURE);
    } catch (e) {
      if (e instanceof ForbiddenException)
        throw new NotFoundException('Widget indisponível.');
      throw e;
    }
    return {
      ...company.bookingWidgetSettings,
      slug: company.slug,
      url: this.urls(company.slug).bookingUrl,
    };
  }
  async script(slug: string) {
    return widgetScript(await this.publicSettings(slug));
  }
  async qr(slug: string) {
    const c = await this.publicSettings(slug);
    return QRCode.toString(c.url, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 4,
      width: 256,
    });
  }
}
