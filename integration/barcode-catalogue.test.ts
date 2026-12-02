import { beforeAll, afterAll, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { prisma } from '../src/config/prisma';
import { BarcodeCatalogueService, normalizeGtin, type BarcodeProductInput } from '../src/services/barcode-catalogue.service';
function code(prefix:string) { const n=[...prefix].reverse().reduce((sum,c,i)=>sum+Number(c)*(i%2?1:3),0); return prefix+((10-n%10)%10); }
const codes=['9912345678001','9912345678002','9912345678003'].map(code);
let shopId:string;
const input=(barcode:string):BarcodeProductInput=>({barcode,name:'Local catalogue QA',brand:'Local QA',packLabel:'1 L',category:'Dairy',imageUrl:'',markets:['SZ','ZA'],source:'Disposable local fixture',sourceUrl:''});
beforeAll(async()=> {
 await prisma.barcodeProduct.deleteMany({where:{gtin:{in:codes.map(c=>normalizeGtin(c)!)}}});
 shopId=(await prisma.shop.create({data:{name:'Local catalogue QA',businessType:'general',ownerName:'Local QA',ownerPhone:randomUUID(),ownerYeboidSub:randomUUID()}})).id;
 await prisma.product.create({data:{shopId,barcode:codes[0],name:'Private shop product',costPrice:7,sellPrice:12,quantity:4}});
});
afterAll(async()=> {
 await prisma.barcodeProduct.deleteMany({where:{gtin:{in:codes.map(c=>normalizeGtin(c)!)}}});
 if(shopId) await prisma.shop.delete({where:{id:shopId}}); await prisma.$disconnect();
});
it('stores shared identity without touching private shop stock or prices',async()=> {
 await BarcodeCatalogueService.createMany([input(codes[0])],'local-admin');
 const result=await BarcodeCatalogueService.lookup(codes[0]);expect(result.product?.name).toBe('Local catalogue QA');
 expect(result.product).not.toHaveProperty('updatedBy');expect(result.product).not.toHaveProperty('costPrice');
 await BarcodeCatalogueService.update(normalizeGtin(codes[0])!,{...input(codes[0]),name:'Corrected public name'},'local-admin');
 expect(await prisma.product.findFirst({where:{shopId}})).toMatchObject({name:'Private shop product',costPrice:7,sellPrice:12,quantity:4});
});
it('rolls back the entire supplier import on an existing barcode',async()=> {
 await expect(BarcodeCatalogueService.createMany([input(codes[1]),input(codes[0])],'local-admin')).rejects.toThrow('Nothing was imported');
 expect((await BarcodeCatalogueService.lookup(codes[1])).product).toBeNull();
});
it('concurrent duplicate submissions create only one identity',async()=> {
 const results=await Promise.allSettled([BarcodeCatalogueService.createMany([input(codes[2])],'local-admin'),BarcodeCatalogueService.createMany([input(codes[2])],'local-admin')]);
 expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
 expect(await prisma.barcodeProduct.count({where:{gtin:normalizeGtin(codes[2])!}})).toBe(1);
});
it('filters known SADC markets and searches across the full catalogue',async()=> {
 expect((await BarcodeCatalogueService.list({search:'Corrected public name',market:'SZ',page:1,limit:30})).total).toBe(1);
 expect((await BarcodeCatalogueService.list({search:'Corrected public name',market:'BW',page:1,limit:30})).total).toBe(0);
});
