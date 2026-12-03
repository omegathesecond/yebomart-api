import { createHash } from 'crypto';
import { Storage } from '@google-cloud/storage';
import { GoogleAuth } from 'google-auth-library';
import Joi from 'joi';
import { prisma } from '@config/prisma';
import { validateProductPhoto, storeProductImage, PhotoFile } from './image-storage.service';
import { yeboAI } from './yeboai.client';
import { normalizeGtin, barcodeProductSchema } from './barcode-catalogue.service';

export class CaptureError extends Error { constructor(message:string,public status=400){super(message);} }
const storage = new Storage({ retryOptions:{totalTimeout:20,maxRetries:1} });
function bucket() { const name=process.env.CAPTURE_PHOTO_BUCKET;if(!name)throw new Error('Private capture storage is not configured');return storage.bucket(name); }
function origin(){const value=process.env.YEBOMART_PUBLIC_API_URL;if(!value)throw new Error('Product photo URLs are not configured');return value.replace(/\/$/,'');}
const imageUrl=(id:string,original=false)=>origin()+'/api/captures/'+id+'/image'+(original?'?original=true':'');
export function captureView(c:any){return {id:c.id,barcode:c.barcode,shared:c.shared,status:c.status,draft:c.draft,error:c.error,approvedAt:c.approvedAt,createdAt:c.createdAt,updatedAt:c.updatedAt,imageUrl:c.processedKey?imageUrl(c.id):null,originalUrl:imageUrl(c.id,true)};}
export async function ownCapture(id:string,shopId:string){const c=await prisma.productCapture.findFirst({where:{id,shopId}});if(!c)throw new CaptureError('Capture not found',404);return c;}
export async function reserveCapture(input:{id:string;shopId:string;actorId:string;shared:boolean;imageHash:string;mimeType:string}) {
  const ext=({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'} as Record<string,string>)[input.mimeType];
  if(!ext || !/^[a-f0-9]{64}$/.test(input.imageHash))throw new CaptureError('Use a supported photo and its exact file hash.');
  const existing=await prisma.productCapture.findUnique({where:{id:input.id}});
  if(existing){if(existing.shopId!==input.shopId||existing.imageHash!==input.imageHash||existing.shared!==input.shared)throw new CaptureError('This capture ID has different photo details.',409);return captureView(existing);}
  if(await prisma.productCapture.count({where:{shopId:input.shopId,status:{in:['UPLOADING','QUEUED','PROCESSING']}}})>=2000)throw new CaptureError('Let your waiting photos finish before adding more.',429);
  try{return captureView(await prisma.productCapture.create({data:{id:input.id,shopId:input.shopId,actorId:input.actorId,shared:input.shared,imageHash:input.imageHash,imageKey:`captures/${input.shopId}/${input.id}/original.${ext}`}}));}
  catch(error:any){if(error.code!=='P2002')throw error;return reserveCapture(input);}
}
export async function captureProductImage(tx:any,shopId:string,captureId:string,barcode?:string) {
  const c=await tx.productCapture.findFirst({where:{id:captureId,shopId}});
  if(!c)throw new CaptureError('Save the photo capture before linking it to a product.',409);
  if(c.barcode && barcode && c.barcode!==barcode && (!normalizeGtin(c.barcode)||normalizeGtin(c.barcode)!==normalizeGtin(barcode)))throw new CaptureError('The photo and product have different barcodes.',409);
  return c.processedKey ? imageUrl(c.id) : null;
}
export async function createCapture(input:{id:string;shopId:string;actorId:string;shared:boolean;file:PhotoFile}){
  const ext=validateProductPhoto(input.file), imageHash=createHash('sha256').update(input.file.buffer).digest('hex');
  let record=await prisma.productCapture.findUnique({where:{id:input.id}});
  if(record && (record.shopId!==input.shopId || record.imageHash!==imageHash || record.shared!==input.shared))throw new CaptureError('This capture ID already has a different photo or sharing choice.',409);
  const imageKey=`captures/${input.shopId}/${input.id}/original.${ext}`;
  if(!record){
    const pending=await prisma.productCapture.count({where:{shopId:input.shopId,status:{in:['UPLOADING','QUEUED','PROCESSING']}}});
    if(pending>=2000)throw new CaptureError('This shop has many photos waiting to process. Let them finish before uploading more.',429);
    try{record=await prisma.productCapture.create({data:{id:input.id,shopId:input.shopId,actorId:input.actorId,shared:input.shared,imageHash,imageKey}});}
    catch(e:any){if(e.code!=='P2002')throw e;record=await prisma.productCapture.findUniqueOrThrow({where:{id:input.id}});if(record.shopId!==input.shopId || record.imageHash!==imageHash || record.shared!==input.shared)throw new CaptureError('Capture ID conflict. Keep the original capture and retry.',409);}
  }
  if(record.status==='UPLOADING'){
    try{await bucket().file(imageKey).save(input.file.buffer,{resumable:false,validation:'crc32c',metadata:{contentType:input.file.mimetype,metadata:{sha256:imageHash}},preconditionOpts:{ifGenerationMatch:0}});}
    catch(error:any){if(Number(error.code)!==412)throw error;const [metadata]=await bucket().file(imageKey).getMetadata();if(metadata.metadata?.sha256!==imageHash)throw new CaptureError('Stored photo does not match this capture. Retry with a new capture.',409);}
    record=await prisma.productCapture.update({where:{id:record.id},data:{status:'QUEUED',error:null}});
  }
  return captureView(record);
}
export async function setCaptureBarcode(id:string,shopId:string,barcode:string){
  const c=await ownCapture(id,shopId);const gtin=normalizeGtin(barcode);
  if(c.shared && !gtin)throw new CaptureError('Scan a valid EAN/UPC barcode for the shared product catalogue.');
  if(!barcode.trim() || barcode.length>128)throw new CaptureError('Enter a barcode shorter than 129 characters.');
  if(c.approvedAt && c.barcode!==barcode)throw new CaptureError('An approved capture’s barcode cannot change.',409);
  if(c.barcode && c.barcode!==barcode)throw new CaptureError('This photo is already paired with a different barcode. Take a new photo for another product.',409);
  return captureView(await prisma.productCapture.update({where:{id},data:{barcode,gtin}}));
}
const draftSchema=Joi.object({name:Joi.string().max(200).allow('').required(),brand:Joi.string().max(120).allow('').required(),packLabel:Joi.string().max(120).allow('').required(),barcode:Joi.string().max(14).allow('').required(),category:Joi.string().max(100).allow('').required(),evidence:Joi.string().max(1000).required(),warnings:Joi.array().items(Joi.string().max(500)).max(10).required()}).unknown(false);
export async function processCapture(id:string){
  const now=new Date();
  const c=await prisma.$transaction(async tx=>{
    const claimed=await tx.productCapture.updateMany({where:{id,status:{in:['QUEUED','FAILED']},nextAttemptAt:{lte:now},attempts:{lt:5}},data:{status:'PROCESSING',leaseUntil:new Date(Date.now()+300000),attempts:{increment:1},error:null}});
    return claimed.count ? tx.productCapture.findUniqueOrThrow({where:{id}}) : null;
  });
  if(!c){const c=await prisma.productCapture.findUnique({where:{id}});if(!c || c.status==='READY' || c.approvedAt)return {done:true};throw new CaptureError('Photo processing is waiting for its next attempt.',503);}
  const attemptCaptureId=`${c.id}_${c.attempts}`;
  const attemptInputKey=`captures/${c.shopId}/${attemptCaptureId}/${c.imageKey.split('/').pop()}`;
  const outputKey=c.processedKey || `captures/${c.shopId}/${attemptCaptureId}/cutout.png`;
  const activeAttempt={id,status:'PROCESSING' as const,attempts:c.attempts};
  try{
    const [original]=await bucket().file(c.imageKey).download();
    const [image,label]=await Promise.allSettled([
      (async()=>{if(!c.processedKey){const url=process.env.PHOTO_WORKER_URL;if(!url)throw new Error('Photo worker is not configured');await bucket().file(c.imageKey).copy(bucket().file(attemptInputKey));const client=await new GoogleAuth().getIdTokenClient(url);await client.request({url:url.replace(/\/$/,'')+'/cutout',method:'POST',data:{input_key:attemptInputKey,output_key:outputKey},timeout:180000});}
        await prisma.$transaction(async tx=>{
          const updated=await tx.productCapture.updateMany({where:activeAttempt,data:{processedKey:outputKey}});
          if(!updated.count)throw new Error('Photo processing attempt expired');
          await tx.product.updateMany({where:{shopId:c.shopId,captureId:c.id},data:{imageUrl:imageUrl(c.id)}});
        });
      })(),
      (async()=>{if(c.draft)return c.draft;const result=await yeboAI('yebomart/product-photo',{image:original.toString('base64'),mime_type:c.imageKey.endsWith('.png')?'image/png':c.imageKey.endsWith('.webp')?'image/webp':'image/jpeg'});const checked=draftSchema.validate(result.draft,{convert:false});if(checked.error)throw new Error('The product label was unreadable');return checked.value;})(),
    ]);
    if(label.status==='fulfilled'){const updated=await prisma.productCapture.updateMany({where:activeAttempt,data:{draft:label.value}});if(!updated.count)throw new Error('Photo processing attempt expired');}
    if(image.status==='rejected'||label.status==='rejected')throw new Error(image.status==='rejected'?'Product cutout failed':'Product label reading failed');
    const completed=await prisma.productCapture.updateMany({where:activeAttempt,data:{status:'READY',error:null,leaseUntil:null}});
    if(!completed.count)throw new Error('Photo processing attempt expired');
    return {done:true};
  }catch(error){
    console.error('Product capture processing failed',id,error instanceof Error?error.message:'Unknown error');
    await prisma.productCapture.updateMany({where:activeAttempt,data:{status:'FAILED',error:'Photo cleanup or label reading could not finish. Retry processing, or review the available photo and enter the name.',leaseUntil:null,nextAttemptAt:new Date(Date.now()+Math.min(300000,15000*2**c.attempts))}});
    throw new CaptureError('Product photo processing failed. The original is saved for retry.',502);
  }
}
export async function runCaptureQueue(){
  await prisma.productCapture.updateMany({where:{status:'PROCESSING',leaseUntil:{lt:new Date()}},data:{status:'QUEUED',leaseUntil:null}});
  const jobs=await prisma.productCapture.findMany({where:{status:{in:['QUEUED','FAILED']},attempts:{lt:5},nextAttemptAt:{lte:new Date()}},orderBy:{createdAt:'asc'},take:3,select:{id:true}});
  const results=await Promise.allSettled(jobs.map(c=>processCapture(c.id)));
  const failed=results.filter(r=>r.status==='rejected').length;
  if(failed)throw new CaptureError(`${failed} photo jobs could not finish. They remain saved for retry.`,502);
  return {processed:jobs.length};
}
export async function readCaptureImage(c:any,original=false){const key=original?c.imageKey:c.processedKey;if(!key)throw new CaptureError('The product image is still processing.',409);const [bytes]=await bucket().file(key).download();return {bytes,type:key.endsWith('.png')?'image/png':key.endsWith('.webp')?'image/webp':'image/jpeg'};}
export async function approveCapture(id:string,input:unknown,adminId:string){
  const c=await prisma.productCapture.findFirst({where:{id,shared:true}});if(!c)throw new CaptureError('Shared capture not found',404);
  if(c.approvedAt)throw new CaptureError('This capture was already approved.',409);
  if(!c.processedKey || !c.barcode)throw new CaptureError('A cleaned photo and a scanned barcode are needed before approval.',409);
  const checked=barcodeProductSchema.validate(input,{stripUnknown:false});if(checked.error)throw new CaptureError(checked.error.message);
  if(normalizeGtin(checked.value.barcode)!==c.gtin)throw new CaptureError('The reviewed barcode must match the scanned capture.');
  const {bytes}=await readCaptureImage(c);
  const stored=await storeProductImage({buffer:bytes,mimetype:'image/png'},'catalogue');
  // Both identity publication and approval are one transaction; duplicate
  // approvals/imports cannot silently overwrite an existing global identity.
  const row=await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "ProductCapture" WHERE id=${id} FOR UPDATE`;
    const current=await tx.productCapture.findUniqueOrThrow({where:{id}});if(current.approvedAt)throw new CaptureError('This capture was already approved.',409);
    const product=await tx.barcodeProduct.create({data:{...checked.value,imageUrl:stored.url,gtin:c.gtin!,updatedBy:adminId}});
    await tx.productCapture.update({where:{id},data:{approvedAt:new Date(),approvedBy:adminId}});return product;
  });return row;
}
