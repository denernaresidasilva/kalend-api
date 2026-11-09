import 'reflect-metadata';
import {GUARDS_METADATA} from '@nestjs/common/constants.js';
import type {ExecutionContext} from '@nestjs/common';
import {CompanySettingsGuard} from './company-settings.guard.js';
import {TenantBookingsController} from '../bookings/bookings.controller.js';
import {TenantGuard} from '../auth/tenant.guard.js';
import {CompanyEmailController,SystemEmailController} from '../communication/email.controller.js';
import {CompanyEvolutionController,GlobalEvolutionController} from '../communication/evolution.controller.js';

const context=(req:unknown)=>({switchToHttp:()=>({getRequest:()=>req})}) as ExecutionContext;
describe('company provider settings guard',()=>{
 it('requires a trusted authenticated tenant before querying membership',async()=>{
  const findFirst=vi.fn();const guard=new CompanySettingsGuard({membership:{findFirst}} as never);
  await expect(guard.canActivate(context({}))).rejects.toThrow('Contexto');
  expect(findFirst).not.toHaveBeenCalled();
 });
 it('rechecks current rights rather than trusting the role from a session',async()=>{
  const findFirst=vi.fn().mockResolvedValue({role:'ADMIN',unitAccessMode:'SELECTED'});
  const guard=new CompanySettingsGuard({membership:{findFirst}} as never);
  const req={auth:{user:{id:'user'}},tenant:{companyId:'company',role:'OWNER'}};
  await expect(guard.canActivate(context(req))).rejects.toMatchObject({response:{code:'COMPANY_SETTINGS_ACCESS_REQUIRED'}});
  findFirst.mockResolvedValueOnce({role:'ADMIN',unitAccessMode:'ALL'});
  await expect(guard.canActivate(context(req))).resolves.toBe(true);
  findFirst.mockResolvedValueOnce(null);
  await expect(guard.canActivate(context(req))).rejects.toThrow();
 });
 it('protects company SMTP and all inherited Evolution routes after TenantGuard',()=>{
  for(const controller of [CompanyEmailController,CompanyEvolutionController]){
   expect(Reflect.getMetadata(GUARDS_METADATA,controller)).toEqual([TenantGuard,CompanySettingsGuard]);
  }
  for(const controller of [SystemEmailController,GlobalEvolutionController]){
   expect(Reflect.getMetadata(GUARDS_METADATA,controller)).not.toContain(CompanySettingsGuard);
  }
 });
 it('requires company-wide authority for shared booking catalog writes while availability remains unit scoped',()=>{
  for(const method of ['createService','setupFirstService','createProfessional','linkProfessionals','updateService','updateProfessional']){
   expect(Reflect.getMetadata(GUARDS_METADATA,Object.getOwnPropertyDescriptor(TenantBookingsController.prototype,method)?.value)).toContain(CompanySettingsGuard);
  }
  expect(Reflect.getMetadata(GUARDS_METADATA,Object.getOwnPropertyDescriptor(TenantBookingsController.prototype,'availability')?.value)??[]).not.toContain(CompanySettingsGuard);
 });

});
