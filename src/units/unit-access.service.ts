import {BadRequestException,ConflictException,ForbiddenException,Inject,Injectable,NotFoundException} from '@nestjs/common';
import type {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service.js';
import {object,uuid} from '../common/validation.js';
import type {Operator} from '../operations/operations.service.js';
import {withBillingConflictRetry} from '../billing/transaction-conflict.js';
type Policy={mode:'ALL'|'SELECTED';unitIds:string[]};
function policy(input:unknown):Policy{
 const b=object(input,['mode','unitIds']);
 if(!['ALL','SELECTED'].includes(String(b.mode))||!Array.isArray(b.unitIds)||b.unitIds.length>200)throw new BadRequestException('Política de unidades inválida.');
 const ids=b.unitIds.map(uuid).sort();
 if(new Set(ids).size!==ids.length||(b.mode==='ALL'&&ids.length))throw new BadRequestException('Unidades duplicadas ou incompatíveis com acesso total.');
 return {mode:b.mode as Policy['mode'],unitIds:ids};
}
const same=(a:Policy,b:Policy)=>a.mode===b.mode&&a.unitIds.join(',')===b.unitIds.join(',');
@Injectable()
export class UnitAccessService{
 constructor(@Inject(PrismaService)private readonly db:PrismaService){}
 private async owner(tx:Prisma.TransactionClient,actor:Operator){
  if(actor.role!=='OWNER'||!await tx.membership.findFirst({where:{id:actor.membershipId,companyId:actor.companyId,userId:actor.userId,role:'OWNER',isActive:true,user:{isActive:true,isSuperAdmin:false},company:{isActive:true,administrativeStatus:'ACTIVE'}}}))throw new ForbiddenException();
 }
 private async target(tx:Prisma.TransactionClient,actor:Operator,id:string){
  const member=await tx.membership.findFirst({where:{id,companyId:actor.companyId,user:{isSuperAdmin:false}},select:{id:true,role:true,unitAccessMode:true,unitAccess:{select:{unitId:true}}}});
  if(!member)throw new NotFoundException('Vínculo não encontrado.');
  if(['OWNER','CLIENT'].includes(member.role))throw new ForbiddenException('Este vínculo mantém acesso próprio da empresa.');
  return member;
 }
 private current(member:{unitAccessMode:string;unitAccess:{unitId:string}[]}):Policy{
  return {mode:member.unitAccessMode as Policy['mode'],unitIds:member.unitAccessMode==='ALL'?[]:member.unitAccess.map(x=>x.unitId).sort()};
 }
 async get(actor:Operator,id:string){uuid(id);await this.owner(this.db,actor);return this.current(await this.target(this.db,actor,id));}
 async save(actor:Operator,id:string,input:unknown){
  uuid(id);const b=object(input,['expected','policy','reason']),expected=policy(b.expected),desired=policy(b.policy);
  if(!['ACCESS_REVIEW','STAFF_RESPONSIBILITY_CHANGE','SECURITY_INCIDENT','CORRECTION'].includes(String(b.reason)))throw new BadRequestException('Motivo inválido.');
  return withBillingConflictRetry(()=>this.db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId+':operations'},0))::text`;
   await this.owner(tx,actor);const member=await this.target(tx,actor,id),before=this.current(member);
   if(same(before,desired))return before;
   if(!same(before,expected))throw new ConflictException({code:'UNIT_ACCESS_CHANGED',message:'A política mudou. Recarregue antes de salvar.'});
   const chosen=await tx.businessUnit.findMany({where:{companyId:actor.companyId,id:{in:desired.unitIds},archivedAt:null},select:{id:true,isDefault:true}});
   if(chosen.length!==desired.unitIds.length)throw new NotFoundException('Unidade não encontrada ou arquivada.');
   if(desired.mode==='SELECTED'){
    const profile=await tx.professionalProfile.findFirst({where:{companyId:actor.companyId,membershipId:id},select:{id:true}});
    if(profile){
     const removed={OR:[...(chosen.some(u=>u.isDefault)?[]:[{unitId:null}]),{unitId:{not:null,notIn:chosen.filter(u=>!u.isDefault).map(u=>u.id)}}]};
     const upcoming=await tx.bookingRequestItem.count({where:{companyId:actor.companyId,professionalId:profile.id,endsAt:{gt:new Date()},request:{AND:[removed,{OR:[{status:'CONFIRMED'},{status:'REQUESTED',holdExpiresAt:{gt:new Date()}}]}]}}});
     const open=await tx.posSaleLine.count({where:{companyId:actor.companyId,professionalId:profile.id,voidedAt:null,sale:{AND:[removed,{status:{in:['OPEN','IN_PROGRESS','AWAITING_PAYMENT']}}]}}});
     if(upcoming||open)throw new ConflictException({code:'UNIT_ACCESS_PENDING_WORK',message:'Resolva os compromissos nas unidades removidas antes de limitar o profissional.',upcomingItems:upcoming,openItems:open});
    }
   }
   await tx.membershipUnitAccess.deleteMany({where:{companyId:actor.companyId,membershipId:id}});
   if(desired.unitIds.length)await tx.membershipUnitAccess.createMany({data:desired.unitIds.map(unitId=>({companyId:actor.companyId,membershipId:id,unitId}))});
   await tx.membership.update({where:{id},data:{unitAccessMode:desired.mode}});
   await tx.administrativeAudit.create({data:{companyId:actor.companyId,actorId:actor.userId,entityType:'MEMBERSHIP',entityId:id,action:'TEAM_UNIT_ACCESS_CHANGED',detail:{before,after:desired,reasonCode:String(b.reason)}}});
   return desired;
  },{isolationLevel:'Serializable'}));
 }
}
