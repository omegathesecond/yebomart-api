import {beforeEach,afterEach,it,expect} from 'vitest';
import {randomUUID} from 'crypto';
import {prisma} from '../src/config/prisma';
import {syncShopCatalogue} from '../src/services/shop-catalogue-sync.service';
import {normalizeGtin} from '../src/services/barcode-catalogue.service';
let shopId:string,otherShop:string;
const codes=['036000291452','96385074','9780131103627'];
beforeEach(async()=>{
 for(const barcode of codes)await prisma.barcodeProduct.deleteMany({where:{gtin:normalizeGtin(barcode)!}});
 const shop=()=>prisma.shop.create({data:{name:'Disposable sync QA',ownerName:'QA',ownerPhone:randomUUID(),ownerYeboidSub:randomUUID()}});
 shopId=(await shop()).id;otherShop=(await shop()).id;
 for(const barcode of codes.slice(0,2))await prisma.barcodeProduct.create({data:{gtin:normalizeGtin(barcode)!,barcode,name:'Approved '+barcode,brand:'Brand',packLabel:'500 g',category:'Spices and seasonings',imageUrl:'https://example.test/product.png',source:'Disposable sync QA',updatedBy:'qa'}});
});
afterEach(async()=>{
 await prisma.shop.deleteMany({where:{id:{in:[shopId,otherShop].filter(Boolean)}}});
 await prisma.barcodeProduct.deleteMany({where:{gtin:{in:codes.map(c=>normalizeGtin(c)!)}}});
});
it('adds approved products with photos and categories, but no invented stock or prices',async()=>{
 const total=await prisma.barcodeProduct.count();
 const result=await syncShopCatalogue(shopId);expect(result).toMatchObject({added:total,existing:0,total});
 const p=await prisma.product.findFirstOrThrow({where:{shopId,barcode:codes[0]}});
 expect(p).toMatchObject({name:'Approved '+codes[0],quantity:0,costPrice:0,sellPrice:0,trackStock:true,category:'Spices & Seasonings',imageUrl:'https://example.test/product.png',attributes:{brand:'Brand',packLabel:'500 g',catalogueGtin:normalizeGtin(codes[0])}});
 expect(await prisma.stockLog.count({where:{shopId}})).toBe(0);expect(await prisma.product.count({where:{shopId:otherShop}})).toBe(0);
});
it('keeps equivalent barcodes, custom photos, pricing, quantity and inactive products unchanged',async()=>{
 const p=await prisma.product.create({data:{shopId,barcode:'0036000291452',name:'My private name',quantity:7,costPrice:8,sellPrice:13,isActive:false,imageUrl:'https://example.test/private.png'}});
 const result=await syncShopCatalogue(shopId);expect(result.existing).toBe(1);
 expect(await prisma.product.findUniqueOrThrow({where:{id:p.id}})).toEqual(p);
 expect(await prisma.product.count({where:{shopId,barcode:codes[0]}})).toBe(0);
 expect((await syncShopCatalogue(shopId)).added).toBe(0);
});
it('serializes concurrent syncs and imports only newly approved identities on later runs',async()=>{
 const [a,b]=await Promise.all([syncShopCatalogue(shopId),syncShopCatalogue(shopId)]);
 expect([a.added,b.added].filter(n=>n===0)).toHaveLength(1);
 expect(a.added+b.added).toBe(await prisma.barcodeProduct.count());
 const count=await prisma.product.count({where:{shopId}});expect(count).toBe(a.total);
 await prisma.productCapture.create({data:{id:randomUUID(),shopId,actorId:'disposable-qa',status:'READY',imageKey:'private-original.jpg',imageHash:randomUUID(),barcode:'private-draft',shared:false}});
 expect((await syncShopCatalogue(shopId)).added).toBe(0);expect(await prisma.product.count({where:{shopId,barcode:'private-draft'}})).toBe(0);
 await prisma.barcodeProduct.create({data:{gtin:normalizeGtin(codes[2])!,barcode:codes[2],name:'New approved book',source:'Disposable sync QA',updatedBy:'qa'}});
 expect((await syncShopCatalogue(shopId)).added).toBe(1);expect((await syncShopCatalogue(shopId)).added).toBe(0);
});
