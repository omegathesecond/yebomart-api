import {randomUUID} from 'crypto';
import {beforeAll,afterAll,expect,it,vi} from 'vitest';
const transport=vi.hoisted(()=>({upload:vi.fn(async()=>undefined),download:vi.fn(async()=>[Buffer.from('original')]),worker:vi.fn(async()=>({data:{key:'cutout'}})),ai:vi.fn()}));
vi.mock('@google-cloud/storage',()=>({Storage:class{bucket(){return {file:()=>({save:transport.upload,copy:transport.upload,download:transport.download})};}}}));
vi.mock('google-auth-library',()=>({GoogleAuth:class{async getIdTokenClient(){return {request:transport.worker};}}}));
vi.mock('../src/services/yeboai.client',()=>({yeboAI:transport.ai}));
import {prisma} from '../src/config/prisma';
import {reserveCapture,setCaptureBarcode,captureProductImage,ownCapture,processCapture,runCaptureQueue,approveCapture} from '../src/services/product-capture.service';
let shopId:string;const ids:string[]=[];const published:string[]=[];
const reserve=async(shared=false)=>{const id=randomUUID();ids.push(id);return reserveCapture({id,shopId,actorId:'QA',shared,imageHash:'a'.repeat(64),mimeType:'image/jpeg'});};
beforeAll(async()=>{Object.assign(process.env,{CAPTURE_PHOTO_BUCKET:'private-qa',PUBLIC_PHOTO_BUCKET:'public-qa',YEBOMART_PUBLIC_API_URL:'https://api.example.com',PHOTO_WORKER_URL:'https://worker.example.com',INTERNAL_NOTIFICATIONS_SECRET:'test-only'});shopId=(await prisma.shop.create({data:{name:'Capture QA',ownerName:'QA',ownerPhone:randomUUID(),ownerYeboidSub:randomUUID()}})).id;});
afterAll(async()=>{if(published.length)await prisma.barcodeProduct.deleteMany({where:{gtin:{in:published}}});await prisma.productCapture.deleteMany({where:{id:{in:ids}}});await prisma.shop.delete({where:{id:shopId}});await prisma.$disconnect();});
it('reserves a private capture once and rejects identity/hash changes',async()=>{const a=await reserve();const again=await reserveCapture({id:a.id,shopId,actorId:'QA',shared:false,imageHash:'a'.repeat(64),mimeType:'image/jpeg'});expect(again.id).toBe(a.id);await expect(reserveCapture({id:a.id,shopId,actorId:'QA',shared:true,imageHash:'a'.repeat(64),mimeType:'image/jpeg'})).rejects.toThrow('different photo');await expect(ownCapture(a.id,'foreign')).rejects.toThrow('not found');expect(a).not.toHaveProperty('imageKey');});
it('requires shared GTIN check digits but accepts private internal barcodes',async()=>{const a=await reserve(true);await expect(setCaptureBarcode(a.id,shopId,'ABC')).rejects.toThrow('EAN/UPC');const b=await reserve();await setCaptureBarcode(b.id,shopId,'ABC');await expect(setCaptureBarcode(b.id,shopId,'XYZ')).rejects.toThrow('different barcode');await expect(captureProductImage(prisma,shopId,b.id,'XYZ')).rejects.toThrow('different barcodes');await expect(captureProductImage(prisma,'foreign',b.id,'ABC')).rejects.toThrow('before linking');});
it('does not publish private captures or incomplete photos',async()=>{const a=await reserve();await expect(approveCapture(a.id,{},'admin')).rejects.toThrow('Shared capture not found');const b=await reserve(true);await expect(approveCapture(b.id,{},'admin')).rejects.toThrow('cleaned photo');});
it('retains a cleaned image and original when label reading fails, then retries only the missing work',async()=>{const a=await reserve();await prisma.productCapture.update({where:{id:a.id},data:{status:'QUEUED'}});transport.ai.mockRejectedValueOnce(new Error('Provider unavailable'));await expect(processCapture(a.id)).rejects.toThrow('original is saved');const failed=await ownCapture(a.id,shopId);expect(failed.status).toBe('FAILED');expect(failed.processedKey).toContain('cutout.png');expect(failed.imageKey).toContain('original.jpg');expect(failed.error).toMatch(/could not finish/);transport.ai.mockResolvedValueOnce({draft:{name:'QA product',brand:'QA',packLabel:'1 L',barcode:'',category:'Drinks',evidence:'QA label',warnings:[]}});await prisma.productCapture.update({where:{id:a.id},data:{nextAttemptAt:new Date()}});await processCapture(a.id);expect((await ownCapture(a.id,shopId)).status).toBe('READY');expect(transport.worker).toHaveBeenCalledTimes(1);});
it('a processing lease prevents simultaneous duplicate image jobs',async()=>{
 const a=await reserve();await prisma.productCapture.update({where:{id:a.id},data:{status:'QUEUED'}});
 transport.ai.mockResolvedValue({draft:{name:'QA',brand:'',packLabel:'',barcode:'',category:'',evidence:'QA label',warnings:[]}});
 let release!:()=>void,started!:()=>void;const began=new Promise<void>(resolve=>{started=resolve;});
 transport.worker.mockImplementationOnce(async()=>{started();await new Promise<void>(resolve=>{release=resolve;});return {data:{key:'cutout'}};});
 const before=transport.worker.mock.calls.length;const first=processCapture(a.id);await began;
 try{await expect(processCapture(a.id)).rejects.toThrow('next attempt');}finally{release();}
 await first;expect(transport.worker.mock.calls.length-before).toBe(1);expect((await ownCapture(a.id,shopId)).status).toBe('READY');
});

it('fences an expired attempt and gives each worker a distinct output key',async()=>{
 const a=await reserve();await prisma.productCapture.update({where:{id:a.id},data:{status:'QUEUED'}});
 transport.ai.mockResolvedValue({draft:{name:'QA',brand:'',packLabel:'',barcode:'',category:'',evidence:'QA',warnings:[]}});
 let release!:()=>void,started!:()=>void;const began=new Promise<void>(resolve=>{started=resolve;});
 transport.worker.mockImplementationOnce(async()=>{started();await new Promise<void>(resolve=>{release=resolve;});return {data:{key:'old'}};});
 const before=transport.worker.mock.calls.length;const first=processCapture(a.id);await began;
 await prisma.productCapture.update({where:{id:a.id},data:{leaseUntil:new Date(Date.now()-1000)}});
 await runCaptureQueue();const newer=await ownCapture(a.id,shopId);
 release();await expect(first).rejects.toThrow('original is saved');
 const final=await ownCapture(a.id,shopId);expect(final.status).toBe('READY');expect(final.processedKey).toBe(newer.processedKey);
 const calls=transport.worker.mock.calls.slice(before) as any[];
 expect(calls[0][0].timeout).toBe(180000);expect(calls[0][0].data.output_key).not.toBe(calls[1][0].data.output_key);
 expect(final.processedKey).toBe(calls[1][0].data.output_key);
});

it('scheduler recovery retries an expired lease and leaves an active worker alone',async()=>{
 const expired=await reserve(),active=await reserve();
 await prisma.productCapture.update({where:{id:expired.id},data:{status:'PROCESSING',attempts:1,leaseUntil:new Date(Date.now()-60000)}});
 await prisma.productCapture.update({where:{id:active.id},data:{status:'PROCESSING',attempts:1,leaseUntil:new Date(Date.now()+60000)}});
 transport.ai.mockResolvedValue({draft:{name:'Isolated recovery QA',brand:'',packLabel:'',barcode:'',category:'',evidence:'Mock provider boundary',warnings:[]}});
 const before=transport.worker.mock.calls.length;
 expect(await runCaptureQueue()).toEqual({processed:1});
 expect((await ownCapture(expired.id,shopId)).status).toBe('READY');expect((await ownCapture(expired.id,shopId)).attempts).toBe(2);
 expect((await ownCapture(active.id,shopId)).status).toBe('PROCESSING');expect(transport.worker.mock.calls.length-before).toBe(1);
});

it('publishes only the reviewed identity and cleaned photo without changing shop inventory',async()=>{
 const prefix='99'+Date.now().toString().slice(-11);const sum=[...prefix].reverse().reduce((n,d,i)=>n+Number(d)*(i%2?1:3),0);const barcode=prefix+((10-sum%10)%10);
 const a=await reserve(true);await setCaptureBarcode(a.id,shopId,barcode);await prisma.productCapture.update({where:{id:a.id},data:{status:'READY',processedKey:`captures/${shopId}/${a.id}/cutout.png`}});
 transport.download.mockResolvedValue([Buffer.from('89504e470d0a1a0a00000000','hex')]);
 const before=await prisma.product.count({where:{shopId}});const row=await approveCapture(a.id,{barcode,name:'Isolated reviewed QA product',brand:'QA',packLabel:'1 L',category:'Drinks',imageUrl:'',markets:['SZ'],source:'Synthetic QA package review',sourceUrl:''},'isolated-admin');published.push(row.gtin);
 expect(row.name).toBe('Isolated reviewed QA product');expect(row.imageUrl).toMatch(/^https:\/\/storage.googleapis.com\/public-qa\/products\/catalogue\//);expect((await ownCapture(a.id,shopId)).approvedAt).not.toBeNull();expect(await prisma.product.count({where:{shopId}})).toBe(before);
 await expect(approveCapture(a.id,{barcode},'isolated-admin')).rejects.toThrow('already approved');
});
it('a duplicate reviewed barcode cannot overwrite an existing catalogue identity',async()=>{
 const existing=await prisma.barcodeProduct.findUniqueOrThrow({where:{gtin:published[0]}});const a=await reserve(true);await setCaptureBarcode(a.id,shopId,existing.barcode);await prisma.productCapture.update({where:{id:a.id},data:{status:'READY',processedKey:`captures/${shopId}/${a.id}/cutout.png`}});
 await expect(approveCapture(a.id,{barcode:existing.barcode,name:'Wrong duplicate identity',brand:'',packLabel:'',category:'',imageUrl:'',markets:[],source:'Synthetic duplicate QA',sourceUrl:''},'isolated-admin')).rejects.toMatchObject({code:'P2002'});
 expect((await prisma.barcodeProduct.findUniqueOrThrow({where:{gtin:existing.gtin}})).name).toBe(existing.name);expect((await ownCapture(a.id,shopId)).approvedAt).toBeNull();
});
