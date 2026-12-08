import {prisma} from '../config/prisma';
import {canonicalProductCategory} from '../services/product-category.service';
const apply=process.argv.includes('--apply');
async function main(){
 const [products,catalogue,captures]=await Promise.all([
  prisma.product.findMany({where:{category:{not:null}},select:{category:true},distinct:['category']}),
  prisma.barcodeProduct.findMany({select:{category:true},distinct:['category']}),
  prisma.$queryRaw<{category:string}[]>`SELECT DISTINCT draft->>'category' AS category FROM "ProductCapture" WHERE jsonb_typeof(draft->'category')='string'`,
 ]);
 const changes:{table:string;from:string;to:string;count:number}[]=[];
 for(const [table,rows] of [['Product',products],['BarcodeProduct',catalogue],['ProductCapture',captures]] as const){
  for(const row of rows){
   if(row.category===null)continue;
   const from=row.category,to=canonicalProductCategory(from);if(from===to)continue;
   let count:number;
   if(table==='Product')count=apply?(await prisma.product.updateMany({where:{category:from},data:{category:to,syncedAt:new Date()}})).count:await prisma.product.count({where:{category:from}});
   else if(table==='BarcodeProduct')count=apply?(await prisma.barcodeProduct.updateMany({where:{category:from},data:{category:to}})).count:await prisma.barcodeProduct.count({where:{category:from}});
   else count=apply?await prisma.$executeRaw`UPDATE "ProductCapture" SET draft=jsonb_set(draft,'{category}',to_jsonb(${to}::text)),"updatedAt"=now() WHERE draft->>'category'=${from}`:Number((await prisma.$queryRaw<{count:bigint}[]>`SELECT COUNT(*) AS count FROM "ProductCapture" WHERE draft->>'category'=${from}`)[0].count);
   changes.push({table,from,to,count});
  }
 }
 console.log(JSON.stringify({mode:apply?'apply':'dry-run',changes,total:changes.reduce((total,c)=>total+c.count,0)}));
}
main().catch(error=>{console.error('Category standardisation failed',{name:error.name,code:error.code});process.exitCode=1}).finally(()=>prisma.$disconnect());
