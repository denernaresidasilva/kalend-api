import {assertCompanySettingsAccess} from '../units/company-settings-access.js';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '@prisma/client';
import { hasControlCharacters } from '../common/control-text.js';
import { integer, object, string, uuid } from '../common/validation.js';
import { OperationsService, type Operator } from './operations.service.js';
const roles=['CLIENT','OWNER','ADMIN','RECEPTIONIST','PROFESSIONAL'];
@Injectable()
export class LoyaltyService{
 constructor(@Inject(PrismaService)private readonly db:PrismaService,@Inject(OperationsService)private readonly ops:OperationsService){}
 async settings(actor:Operator){await this.ops.assertRead(actor,['OWNER','ADMIN']);return{settings:await this.db.posLoyaltySettings.findUnique({where:{companyId:actor.companyId}}),cards:await this.db.posLoyaltyCard.count({where:{companyId:actor.companyId}}),rewards:await this.db.posLoyaltyReward.findMany({where:{companyId:actor.companyId},orderBy:[{active:'desc'},{name:'asc'},{id:'asc'}],take:100,include:{_count:{select:{redemptions:true}}}})};}
 async configure(actor:Operator,input:unknown){const b=object(input,['enabled','spendCents','points','minPaidCents','referralPoints']);if(typeof b.enabled!=='boolean')throw new BadRequestException('Status inválido.');integer(b.spendCents,'spendCents',100,100000000);integer(b.points,'points',1,100);integer(b.minPaidCents,'minPaidCents',1,100000000);integer(b.referralPoints,'referralPoints',0,10000);return this.ops.change(actor,['OWNER','ADMIN'],async tx=>{await assertCompanySettingsAccess(tx,actor.companyId,actor.userId);const data={enabled:b.enabled as boolean,spendCents:b.spendCents as number,points:b.points as number,minPaidCents:b.minPaidCents as number,referralPoints:b.referralPoints as number};const row=await tx.posLoyaltySettings.upsert({where:{companyId:actor.companyId},create:{companyId:actor.companyId,...data},update:data});await tx.posAudit.create({data:{companyId:actor.companyId,actorId:actor.userId,action:'LOYALTY_SETTINGS_SAVED',detail:data}});return row;});}
 async mine(actor:Operator,input?:unknown){return this.ops.change(actor,roles,async tx=>{const customer=await tx.customerProfile.findFirst({where:{companyId:actor.companyId,userId:actor.userId}});if(!customer)throw new NotFoundException('Perfil de cliente não encontrado.');const card=await tx.posLoyaltyCard.upsert({where:{customerId_companyId:{customerId:customer.id,companyId:actor.companyId}},create:{companyId:actor.companyId,customerId:customer.id},update:{}});
 if(input!==undefined){const b=object(input,['referralCode']),code=uuid(b.referralCode);if(card.referrerId)throw new ConflictException('Indicação já registrada.');if(await tx.posSale.findFirst({where:{companyId:actor.companyId,customerId:customer.id,finalizedAt:{not:null}}}))throw new ConflictException('Registre a indicação antes do primeiro atendimento finalizado.');const ref=await tx.posLoyaltyCard.findFirst({where:{companyId:actor.companyId,code,customer:{userId:{not:null},user:{isActive:true}}}});if(!ref||ref.id===card.id)throw new BadRequestException('Código de indicação inválido.');await tx.posLoyaltyCard.update({where:{id:card.id},data:{referrerId:ref.id}});}
 const entries=await tx.posLoyaltyEntry.findMany({where:{companyId:actor.companyId,cardId:card.id},orderBy:{createdAt:'desc'},take:100});
 const netPoints=await this.netPoints(tx,actor.companyId,card.id);
 const settings=await tx.posLoyaltySettings.findUnique({where:{companyId:actor.companyId}});
 const rewards=settings?.enabled?await tx.posLoyaltyReward.findMany({where:{companyId:actor.companyId,active:true},orderBy:[{name:'asc'},{id:'asc'}],take:100,include:{_count:{select:{redemptions:true}}}}):[];
 const redemptions=await tx.posLoyaltyRedemption.findMany({
   where:{companyId:actor.companyId,cardId:card.id},
   orderBy:[{createdAt:'desc'},{id:'desc'}],
   take:100,select:{id:true,rewardName:true,points:true,createdAt:true,delivery:{select:{createdAt:true}}},
 });
 return{card:{code:card.code,createdAt:card.createdAt,referralRegistered:Boolean(card.referrerId)||input!==undefined},points:Math.max(0,netPoints),pointsToOffset:Math.max(0,-netPoints),
  entries:entries.map(e=>({id:e.id,delta:e.delta,kind:e.kind,createdAt:e.createdAt})),settings,rewards,redemptions};});}

 private async netPoints(tx: Prisma.TransactionClient, companyId: string, cardId: string) {
   const where = { companyId, cardId };
   const earned = await tx.posLoyaltyEntry.aggregate({ where, _sum: { delta: true } });
   const spent = await tx.posLoyaltyRedemption.aggregate({ where, _sum: { points: true } });
   return (earned._sum.delta ?? 0) - (spent._sum.points ?? 0);
 }

 async createReward(actor: Operator, input: unknown) {
   const body = object(input, ['id', 'name', 'description', 'points', 'maxRedemptions']);
   const id = uuid(body.id);
   const name = string(body.name, 'nome', 120);
   const description = string(body.description, 'descrição', 500);
   integer(body.points, 'pontos', 1, 1_000_000);
   integer(body.maxRedemptions, 'limite de resgates', 1, 1_000_000);
   if (hasControlCharacters(name) || hasControlCharacters(description)) throw new BadRequestException('Dados da recompensa inválidos.');
   const { points, maxRedemptions } = body as { points: number; maxRedemptions: number };
   return this.ops.change(actor, ['OWNER', 'ADMIN'], async tx => {
     await assertCompanySettingsAccess(tx, actor.companyId, actor.userId);
     const found = await tx.posLoyaltyReward.findFirst({ where: { id, companyId: actor.companyId } });
     if (found) {
       if (found.name !== name || found.description !== description || found.points !== points || found.maxRedemptions !== maxRedemptions)
         throw new ConflictException('Identificador já usado em outra recompensa.');
       return found;
     }
     if (await tx.posLoyaltyReward.count({ where: { companyId: actor.companyId } }) >= 100)
       throw new ConflictException('Limite de 100 recompensas cadastradas.');
     const reward = await tx.posLoyaltyReward.create({data:{id,companyId:actor.companyId,name,description,points,maxRedemptions}});
     await tx.posAudit.create({data:{companyId:actor.companyId,actorId:actor.userId,action:'LOYALTY_REWARD_CREATED',detail:{rewardId:id,points,maxRedemptions}}});
     return reward;
   });
 }

 async rewardState(actor: Operator, id: string, input: unknown) {
   const body = object(input, ['active']);
   if (typeof body.active !== 'boolean') throw new BadRequestException('Informe se a recompensa está ativa.');
   const active = body.active;
   return this.ops.change(actor, ['OWNER','ADMIN'], async tx => {
     await assertCompanySettingsAccess(tx, actor.companyId, actor.userId);
     const reward = await tx.posLoyaltyReward.findFirst({where:{id,companyId:actor.companyId}});
     if (!reward) throw new NotFoundException('Recompensa não encontrada.');
     if (reward.active === active) return reward;
     const updated = await tx.posLoyaltyReward.update({where:{id},data:{active}});
     await tx.posAudit.create({data:{companyId:actor.companyId,actorId:actor.userId,action:'LOYALTY_REWARD_STATE_CHANGED',detail:{rewardId:id,active}}});
     return updated;
   });
 }

 async redeem(actor: Operator, input: unknown) {
   const body = object(input, ['rewardId','expectedPoints','idempotencyKey']);
   const rewardId = uuid(body.rewardId);
   const idempotencyKey = uuid(body.idempotencyKey);
   integer(body.expectedPoints, 'pontos', 1, 1_000_000);
   const { companyId } = actor;
   return this.ops.change(actor, roles, async tx => {
     const card = await tx.posLoyaltyCard.findFirst({where:{companyId,customer:{userId:actor.userId}},select:{id:true}});
     if (!card) throw new NotFoundException('Cartão de fidelidade não encontrado.');
     const old = await tx.posLoyaltyRedemption.findUnique({where:{companyId_idempotencyKey:{companyId,idempotencyKey}}});
     if (old) {
       if (old.cardId !== card.id || old.rewardId !== rewardId || old.points !== body.expectedPoints)
         throw new ConflictException('Chave já usada para outro resgate.');
       return old;
     }
     const rules=await tx.posLoyaltySettings.findUnique({where:{companyId},select:{enabled:true}});
     const reward=await tx.posLoyaltyReward.findFirst({where:{id:rewardId,companyId,active:true}});
     if (!rules?.enabled || !reward) throw new ConflictException('Recompensa indisponível.');
     if (reward.points !== body.expectedPoints) throw new ConflictException('Pontuação da recompensa mudou.');
     if (await tx.posLoyaltyRedemption.count({where:{companyId,rewardId}}) >= reward.maxRedemptions)
       throw new ConflictException('Limite de resgates atingido.');
     if (await this.netPoints(tx,companyId,card.id) < reward.points) throw new ConflictException('Saldo de pontos insuficiente.');
     return tx.posLoyaltyRedemption.create({data:{
       companyId,cardId:card.id,rewardId,rewardName:reward.name,points:reward.points,idempotencyKey,
     }});
   });
 }

 async fulfill(actor: Operator, input: unknown) {
   const body = object(input, ['code']);
   const id = uuid(body.code);
   const { companyId, unitId = null } = actor;
   return this.ops.change({ ...actor, requiredCapabilities: [...(actor.requiredCapabilities ?? []), 'pos'] }, ['OWNER','ADMIN','RECEPTIONIST'], async tx => {
     const redemption=await tx.posLoyaltyRedemption.findFirst({
       where:{id,companyId},select:{id:true,rewardName:true,delivery:{select:{unitId:true,createdAt:true}}},
     });
     if (!redemption) throw new NotFoundException('Resgate não encontrado.');
     if (redemption.delivery) {
       if (redemption.delivery.unitId !== unitId) throw new ConflictException('Recompensa já entregue.');
       return { rewardName:redemption.rewardName, deliveredAt:redemption.delivery.createdAt };
     }
     if (!await tx.businessUnit.findFirst({where:{
       companyId,active:true,archivedAt:null,activatedAt:{not:null},...(unitId?{id:unitId}:{isDefault:true}),
     },select:{id:true}})) throw new ConflictException('Unidade indisponível para registrar a entrega.');
     const delivery=await tx.posLoyaltyRewardDelivery.create({data:{companyId,unitId,redemptionId:id,actorId:actor.userId}});
     await tx.posAudit.create({data:{companyId,actorId:actor.userId,action:'LOYALTY_REWARD_DELIVERED',detail:{redemptionId:id,unitId}}});
     return { rewardName:redemption.rewardName, deliveredAt:delivery.createdAt };
   });
 }
}
