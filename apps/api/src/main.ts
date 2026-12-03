import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json } from 'express';
import { AppModule } from './app.module';
import { loadRuntimeEnvironment } from './config/environment';

async function bootstrap(): Promise<void> {
  const environment = loadRuntimeEnvironment(process.env);
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  app.use(json({ limit: '300kb' }));

  app.getHttpAdapter().getInstance().set('trust proxy', environment.trustedProxyCidrs);
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
  app.enableCors({ origin: environment.corsOrigins, credentials: true });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );

  await app.listen(environment.apiPort, '0.0.0.0');
}

void bootstrap();
