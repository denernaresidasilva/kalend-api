import { AuthConfig } from './auth/auth.config.js';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { PrismaService } from './prisma/prisma.service.js';
import { reconcileLegacyClubSettlements } from './operations/legacy-club-settlements.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });

  const server = app.getHttpAdapter().getInstance();
  server.disable('x-powered-by');
  server.use((_request: unknown, response: { setHeader: (name: string, value: string) => void }, next: () => void) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  const authConfig = app.get(AuthConfig);
  const proxies = authConfig.trustedProxies();
  app
    .getHttpAdapter()
    .getInstance()
    .set('trust proxy', proxies.length ? proxies : false);
  app.enableCors({
    origin: authConfig.origins(),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Kalend-Unit'],
    credentials: true,
  });

  await app.init();
  await reconcileLegacyClubSettlements(app.get(PrismaService));
  await app.listen(process.env.PORT ?? 3001, process.env.HOST ?? '127.0.0.1');
}

await bootstrap();
