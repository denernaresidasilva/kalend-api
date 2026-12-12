import type {Prisma} from '@prisma/client';
import {waitlistLink} from '../bookings/waitlist-link.js';
export type OperationalUnitDb=Pick<Prisma.TransactionClient,'businessUnit'|'bookingRequest'|'posSale'|'waitlistOpportunity'|'bookingConfirmationInvitation'|'posPackageWallet'|'posPackageUse'|'posClientSubscriptionCycle'|'posGiftCard'>;
export type OperationalBinding={unitId:string|null;unitBound:boolean};
export const operationalUuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const saleEvents=new Set(['OP_ATTENDANCE_STARTED','OP_SERVICE_COMPLETED','OP_RECEIPT_RECORDED','OP_SALE_PAID','OP_SALE_CANCELLED','OP_REFUND_RECORDED','OP_FOLLOW_UP','OP_LOYALTY_CONFIRMED']);
/** Derive context from a persisted owned fact, never from caller-supplied unit metadata. */
export async function operationalBinding(db:OperationalUnitDb,event:string,companyId:string,customerId:string,v:Prisma.InputJsonObject):Promise<OperationalBinding|null>{
 let unitId:string|null|undefined;
 if(event==='OP_CLIENT_SUBSCRIPTION_DUE'||event==='OP_CLIENT_SUBSCRIPTION_DECLINED'){
  if(!operationalUuid(v.__clientCycleId)||!await db.posClientSubscriptionCycle.findFirst({where:{id:v.__clientCycleId,companyId,subscription:{customerId}},select:{id:true}}))return null;
  // Renewal notices concern a company-wide customer benefit, not a new charge at a branch.
  return {unitId:null,unitBound:false};
 }
 if(event.startsWith('OP_BOOKING_')){
  if(!operationalUuid(v.__bookingId))return null;
  unitId=(await db.bookingRequest.findFirst({where:{id:v.__bookingId,companyId,customerId},select:{unitId:true}}))?.unitId;
 }else if(saleEvents.has(event)){
  if(!operationalUuid(v.__saleId))return null;
  unitId=(await db.posSale.findFirst({where:{id:v.__saleId,companyId,customerId},select:{unitId:true}}))?.unitId;
 }else if(event==='OP_WAITLIST_AVAILABLE'){
  if(!operationalUuid(v.__opportunityId))return null;
  unitId=(await db.waitlistOpportunity.findFirst({where:{id:v.__opportunityId,companyId,entry:{customerId}},select:{entry:{select:{unitId:true}}}}))?.entry.unitId;
 }else if(event==='OP_APPOINTMENT_CONFIRMATION'){
  if(!operationalUuid(v.__confirmationInvitationId))return null;
  unitId=(await db.bookingConfirmationInvitation.findFirst({where:{id:v.__confirmationInvitationId,companyId,confirmation:{request:{customerId}}},select:{confirmation:{select:{request:{select:{unitId:true}}}}}}))?.confirmation.request.unitId;
 }else if(event==='OP_GIFT_CARD_READY'){
  if(!operationalUuid(v.__giftCardId))return null;
  unitId=(await db.posGiftCard.findFirst({where:{id:v.__giftCardId,companyId,recipientId:customerId},select:{sourceSale:{select:{unitId:true}}}}))?.sourceSale?.unitId;
 }else if(event==='OP_PACKAGE_CREDITED'){
  if(!operationalUuid(v.__walletId))return null;
  unitId=(await db.posPackageWallet.findFirst({where:{id:v.__walletId,companyId,customerId},select:{sourceSale:{select:{unitId:true}}}}))?.sourceSale?.unitId;
 }else if(event==='OP_PACKAGE_USED'||event==='OP_PACKAGE_RESTORED'){
  if(!operationalUuid(v.__packageUseId))return null;
  unitId=(await db.posPackageUse.findFirst({where:{id:v.__packageUseId,companyId,session:{wallet:{customerId}}},select:{line:{select:{sale:{select:{unitId:true}}}}}}))?.line.sale.unitId;
 }else if(event==='OP_CLIENT_SUBSCRIPTION_PAID'){
  if(!operationalUuid(v.__clientCycleId))return null;
  const cycle = await db.posClientSubscriptionCycle.findFirst({
    where: { id: v.__clientCycleId, companyId, subscription: { customerId } },
    select: { sourceWallet: { select: { sourceSale: { select: { unitId: true } }, paymentId: true } } },
  });
  if (cycle?.sourceWallet?.paymentId) return { unitId: null, unitBound: false };
  unitId = cycle?.sourceWallet?.sourceSale?.unitId;
 }else return null; // No customer source is invented for an unimplemented staff-only event.
 if(unitId===undefined)return null;
 const unit=await db.businessUnit.findFirst({where:{companyId,archivedAt:null,activatedAt:{not:null},...(unitId?{id:unitId}:{isDefault:true}),...(event==='OP_WAITLIST_AVAILABLE'?{active:true}:{})},select:{slug:true,company:{select:{slug:true}}}});
 if(!unit)return null;
 if(event==='OP_WAITLIST_AVAILABLE'){
  const expectedSlug=unitId||v.__unitSlug!==undefined?unit.slug:undefined;
  const path=waitlistLink(v as Prisma.JsonObject);
  if(v.__unitSlug!==expectedSlug||!path?.startsWith('/agendar/'+encodeURIComponent(unit.company.slug)+'?'))return null;
 }
 return {unitId,unitBound:true};
}
export function sameOperationalBinding(event:{unitId?:string|null;unitBound?:boolean},source:OperationalBinding){
 if(event.unitBound)return source.unitBound&&(event.unitId??null)===source.unitId;
 if(event.unitId!==undefined&&event.unitId!==null)return false;
 // Before this rollout additional operations are blocked. A legacy unbound fact
 // can belong only to main, while company-wide renewal notices remain unbound.
 return source.unitId===null;
}
