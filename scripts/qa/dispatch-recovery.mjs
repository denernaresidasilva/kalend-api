import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../dist/app.module.js';
import { PasswordSecurityService } from '../../dist/auth/password-security.service.js';
import { isolatedQa } from '../../dist/common/qa-isolation.js';
if (!isolatedQa()) throw Error('EPHEMERAL_QA_REQUIRED');
const app=await NestFactory.createApplicationContext(AppModule,{logger:false});
try { console.log(JSON.stringify(await app.get(PasswordSecurityService).dispatch())); }
finally { await app.close(); }
