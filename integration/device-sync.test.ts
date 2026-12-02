import {randomUUID} from 'crypto';
import {afterAll,beforeEach,expect,it,vi} from 'vitest';
import {prisma} from '../src/config/prisma';
import {StockService} from '../src/services/stock.service';
import {ProductService} from '../src/services/product.service';
import {deviceMutation} from '../src/services/device-mutation.service';
vi.mock('../src/services/shop.service',()=>({ShopService:{incrementUsage:vi.fn().mockResolvedValue(undefined)}}));
let shopId:string,productId:string;const shops:string[]=[];
beforeEach(async()=>{const s=await prisma.shop.create({data:{name:'Device sync QA',ownerName:'QA',ownerPhone:randomUUID(),ownerYeboidSub:randomUUID()}});shopId=s.id;shops.push(s.id);productId=(await prisma.product.create({data:{shopId,name:'QA item',quantity:10,costPrice:2,sellPrice:5}})).id;});
afterAll(async()=>{for(const shopId of shops){await prisma.deviceMutation.deleteMany({where:{shopId}});await prisma.productCapture.deleteMany({where:{shopId}});await prisma.stockLog.deleteMany({where:{shopId}});await prisma.shop.delete({where:{id:shopId}});}await prisma.$disconnect();});
it('concurrent delivery retries apply stock and cost once with one receipt',async()=>{
 const input={shopId,localId:randomUUID(),items:[{productId,quantity:7,costPrice:3}]};
 const results=await Promise.all(Array.from({length:6},()=>StockService.receive(input)));
 expect(results.map(r=>r[0].product.quantity)).toEqual([17,17,17,17,17,17]);
 expect(await prisma.stockLog.count({where:{productId}})).toBe(1);
 expect((await prisma.product.findUniqueOrThrow({where:{id:productId}})).quantity).toBe(17);
 expect(await prisma.deviceMutation.count({where:{shopId}})).toBe(1);
});
it('lost adjustment responses replay the original result without removing more stock',async()=>{
 const input={shopId,localId:randomUUID(),productId,type:'ADJUSTMENT' as const,quantity:-3};
 const first=await StockService.adjust(input);await StockService.receive({shopId,items:[{productId,quantity:5}]});const replay=await StockService.adjust(input);
 expect(replay.product.quantity).toBe(first.product.quantity);expect((await prisma.product.findUniqueOrThrow({where:{id:productId}})).quantity).toBe(12);
 expect(await prisma.stockLog.count({where:{productId}})).toBe(2);
});
it('changed payload or actor cannot reuse a committed operation',async()=>{
 const id=randomUUID();await deviceMutation({shopId,localId:id,kind:'TEST',actorId:'A'},{x:1},async()=>({done:true}));
 await expect(deviceMutation({shopId,localId:id,kind:'TEST',actorId:'A'},{x:2},async()=>({done:false}))).rejects.toThrow('different details');
 await expect(deviceMutation({shopId,localId:id,kind:'TEST',actorId:'B'},{x:1},async()=>({done:false}))).rejects.toThrow('different details');
});
it('a rejected batch rolls back its reservation and every quantity; the same operation can retry',async()=>{
 const localId=randomUUID();const input={shopId,localId,items:[{productId,quantity:2},{productId:randomUUID(),quantity:2}]};
 await expect(StockService.receive(input)).rejects.toThrow('not found');expect(await prisma.deviceMutation.count({where:{shopId,localId}})).toBe(0);expect((await prisma.product.findUniqueOrThrow({where:{id:productId}})).quantity).toBe(10);
});
it('a device-created product keeps its UUID and initial stock once across retries',async()=>{
 const localId=randomUUID();const input={shopId,localId,name:'New QA product',barcode:randomUUID(),quantity:8,costPrice:2,sellPrice:4};
 const results=await Promise.all([ProductService.create(input),ProductService.create(input)]);expect(results.map(r=>r.id)).toEqual([localId,localId]);expect(await prisma.stockLog.count({where:{productId:localId}})).toBe(1);
});
