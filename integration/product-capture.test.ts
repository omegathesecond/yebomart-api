import {randomUUID} from 'crypto';
import {beforeAll,afterAll,expect,it,vi} from 'vitest';
const transport=vi.hoisted(()=>({upload:vi.fn(async()=>undefined),download:vi.fn(async()=>[Buffer.from('original')]),worker:vi.fn(async()=>({data:{key:'cutout'}})),ai:vi.fn(),queue:vi.fn(async()=>[{}])}));
vi.mock('@google-cloud/storage',()=>({Storage:class{bucket(){return {file:()=>({save:transport.upload,download:transport.download})};}}}));
vi.mock('google-auth-library',()=>({GoogleAuth:class{async getIdTokenClient(){return {request:transport.worker};}}}));
vi.mock('../src/services/yeboai.client',()=>({yeboAI:transport.ai}));
import {prisma} from '../src/config/prisma';
import {reserveCapture,createCapture,setCaptureBarcode,captureProductImage,ownCapture,processCapture,approveCapture} from '../src/services/product-capture.service';
let shopId:string;const ids:string[]=[];
const reserve=async(shared=false)=>{const id=randomUUID();ids.push(id);return reserveCapture({id,shopId,actorId:'QA',shared,imageHash:'a'.repeat(64),mimeType:'image/jpeg'});};
beforeAll(async()=>{Object.assign(process.env,{CAPTURE_PHOTO_BUCKET:'private-qa',YEBOMART_PUBLIC_API_URL:'https://api.example.com',PHOTO_WORKER_URL:'https://worker.example.com',CAPTURE_TASK_QUEUE:'queue',INTERNAL_NOTIFICATIONS_SECRET:'test-only'});shopId=(await prisma.shop.create({data:{name:'Capture QA',ownerName:'QA',ownerPhone:randomUUID(),ownerYeboidSub:randomUUID()}})).id;});
afterAll(async()=>{await prisma.productCapture.deleteMany({where:{id:{in:ids}}});await prisma.shop.delete({where:{id:shopId}});await prisma.$disconnect();});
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
