import {prisma} from '@config/prisma';
import {normalizeGtin} from './barcode-catalogue.service';
import {canonicalProductCategory} from './product-category.service';

/** The shared catalogue has no merchant prices or quantities. Never overwrite them. */
export async function syncShopCatalogue(shopId:string){
 return prisma.$transaction(async tx=>{
  // Serialize repeat taps and concurrent devices for this shop.
  await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${shopId} FOR UPDATE`;
  await tx.shop.findUniqueOrThrow({where:{id:shopId},select:{id:true}});
  const [catalogue,inventory]=await Promise.all([
   tx.barcodeProduct.findMany({orderBy:{gtin:'asc'}}),
   tx.product.findMany({where:{shopId},select:{barcode:true}}),
  ]);
  // UPC, EAN, GTIN and ISBN representations of one identity are the same product.
  const known=new Set(inventory.map(p=>normalizeGtin(p.barcode||'')).filter(Boolean));
  const missing=catalogue.filter(p=>!known.has(p.gtin));
  let added=0;
  for(let offset=0;offset<missing.length;offset+=500){
   const batch=missing.slice(offset,offset+500);
   const result=await tx.product.createMany({data:batch.map(p=>({
    shopId,barcode:p.barcode,name:p.name,category:canonicalProductCategory(p.category),
    imageUrl:p.imageUrl||null,attributes:{brand:p.brand,packLabel:p.packLabel,catalogueGtin:p.gtin},
    costPrice:0,sellPrice:0,quantity:0,reorderAt:10,unit:'each',trackStock:true,isActive:true,syncedAt:new Date(),
   })),skipDuplicates:true});
   added+=result.count;
  }
  return {added,existing:catalogue.length-added,total:catalogue.length,syncedAt:new Date().toISOString()};
 },{timeout:30000});
}
