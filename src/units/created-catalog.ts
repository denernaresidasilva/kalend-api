import type {Prisma} from '@prisma/client';
type Unit={id:string;isDefault:boolean};
/** Only use removal for a newly created identity inside its creating transaction. */
export async function bindCreatedService(tx:Prisma.TransactionClient,companyId:string,unit:Unit,serviceId:string){
 if(!unit.isDefault)await tx.unitService.deleteMany({where:{companyId,serviceId,unit:{isDefault:true}}});
 await tx.unitService.upsert({where:{unitId_serviceId:{unitId:unit.id,serviceId}},create:{companyId,unitId:unit.id,serviceId},update:{}});
}
export async function bindCreatedProfessional(tx:Prisma.TransactionClient,companyId:string,unit:Unit,professionalId:string,newIdentity:boolean){
 if(newIdentity&&!unit.isDefault)await tx.unitProfessional.deleteMany({where:{companyId,professionalId,unit:{isDefault:true}}});
 await tx.unitProfessional.upsert({where:{unitId_professionalId:{unitId:unit.id,professionalId}},create:{companyId,unitId:unit.id,professionalId},update:{}});
}
