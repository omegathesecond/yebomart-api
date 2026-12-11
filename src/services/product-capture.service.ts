import {validateEditedProductPhoto} from './product-photo-edit.service';
import { createHash,randomUUID } from 'crypto';
import { Storage } from '@google-cloud/storage';
import { GoogleAuth } from 'google-auth-library';
import Joi from 'joi';
import {canonicalProductCategory} from './product-category.service';
import { prisma } from '@config/prisma';
import { validateProductPhoto, storeProductImage, PhotoFile } from './image-storage.service';
import { readProductPhoto, mergeProductPhotos } from './product-photo.service';
import { normalizeGtin, barcodeProductSchema, BarcodeCatalogueService } from './barcode-catalogue.service';

export const RETAKE_PHOTO_ERROR='No clear product was found. Take a new, closer photo of one item.';
export const isRetakePhotoError=(error:unknown)=>error===RETAKE_PHOTO_ERROR;
class PhotoRetakeRequired extends Error {}
export class CaptureError extends Error { constructor(message:string,public status=400){super(message);} }
const storage = new Storage({ retryOptions:{totalTimeout:20,maxRetries:1} });
function bucket() { const name=process.env.CAPTURE_PHOTO_BUCKET;if(!name)throw new Error('Private capture storage is not configured');return storage.bucket(name); }
function origin(){const value=process.env.YEBOMART_PUBLIC_API_URL;if(!value)throw new Error('Product photo URLs are not configured');return value.replace(/\/$/,'');}
const imageUrl=(id:string,original=false)=>origin()+'/api/captures/'+id+'/image'+(original?'?original=true':'');
export function captureView(c:any){return {teamMemberId:c.teamMemberId,hasBarcodePhoto:!!c.barcodeImageKey,submittedAt:c.submittedAt,reviewNote:c.reviewNote,id:c.id,barcode:c.barcode,shared:c.shared,status:c.status,draft:c.draft,error:c.error,retakeRequired:isRetakePhotoError(c.error),approvedAt:c.approvedAt,createdAt:c.createdAt,updatedAt:c.updatedAt,imageUrl:c.processedKey?imageUrl(c.id):null,photoEditedAt:(c.draft as any)?.photoEdit?.at||null,originalUrl:imageUrl(c.id,true)};}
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
    await saveCapturePhoto(imageKey,input.file,imageHash);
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
export async function processCapture(id:string){
  const now=new Date();
  const c=await prisma.$transaction(async tx=>{
    const claimed=await tx.productCapture.updateMany({where:{id,status:{in:['QUEUED','FAILED']},nextAttemptAt:{lte:now},attempts:{lt:5}},data:{status:'PROCESSING',leaseUntil:new Date(Date.now()+300000),attempts:{increment:1},error:null}});
    return claimed.count ? tx.productCapture.findUniqueOrThrow({where:{id}}) : null;
  });
  if(!c){const current=await prisma.productCapture.findUnique({where:{id}});if(!current || current.status==='READY' || current.approvedAt)return {done:true};throw new CaptureError('Photo processing is waiting for its next attempt.',503);}
  const attemptCaptureId=`${c.id}_${c.attempts}`;
  const attemptInputKey=`captures/${c.shopId||'team_'+c.teamMemberId}/${attemptCaptureId}/${c.imageKey.split('/').pop()}`;
  const outputKey=c.processedKey || `captures/${c.shopId||'team_'+c.teamMemberId}/${attemptCaptureId}/cutout.png`;
  const activeAttempt={id,status:'PROCESSING' as const,attempts:c.attempts};
  try{
    const [original]=await bucket().file(c.imageKey).download();
    const [image,label]=await Promise.allSettled([
      (async()=>{if(!c.processedKey){const url=process.env.PHOTO_WORKER_URL;if(!url)throw new Error('Photo worker is not configured');await bucket().file(c.imageKey).copy(bucket().file(attemptInputKey));const client=await new GoogleAuth().getIdTokenClient(url);await client.request({url:url.replace(/\/$/,'')+'/cutout',method:'POST',data:{input_key:attemptInputKey,output_key:outputKey},timeout:180000});}
        await prisma.$transaction(async tx=>{
          const updated=await tx.productCapture.updateMany({where:activeAttempt,data:{processedKey:outputKey}});
          if(!updated.count)throw new Error('Photo processing attempt expired');
          if(c.shopId)await tx.product.updateMany({where:{shopId:c.shopId,captureId:c.id},data:{imageUrl:imageUrl(c.id)}});
        });
      })(),
      (async()=>{if(c.draft)return c.draft;
        const front={buffer:original,mimetype:photoMime(c.imageKey)};
        if(!c.barcodeImageKey)return readProductPhoto(front);
        const [barcodeBytes]=await bucket().file(c.barcodeImageKey).download();
        const [a,b]=await Promise.all([readProductPhoto(front),readProductPhoto({buffer:barcodeBytes,mimetype:photoMime(c.barcodeImageKey)})]);
        return mergeProductPhotos(a,b);
      })(),
    ]);
    if(label.status==='fulfilled'){const updated=await prisma.productCapture.updateMany({where:activeAttempt,data:{draft:{...label.value as object,category:canonicalProductCategory((label.value as any).category||'')}}});if(!updated.count)throw new Error('Photo processing attempt expired');}
    if(image.status==='rejected'){
      const response=(image.reason as any)?.response;
      if(response?.status===422 && response.data?.detail?.code==='empty_mask')throw new PhotoRetakeRequired();
      throw new Error('Product cutout failed');
    }
    if(label.status==='rejected')throw new Error('Product label reading failed');
    const completed=await prisma.productCapture.updateMany({where:activeAttempt,data:{status:'READY',error:null,leaseUntil:null}});
    if(!completed.count)throw new Error('Photo processing attempt expired');
    if(c.teamMemberId)await queueExtractedTeamProduct(id,c.teamMemberId);
    return {done:true};
  }catch(error){
    console.error('Product capture processing failed',id,error instanceof Error?error.message:'Unknown error');
    const retake=error instanceof PhotoRetakeRequired;
    await prisma.productCapture.updateMany({where:activeAttempt,data:{status:'FAILED',error:retake?RETAKE_PHOTO_ERROR:'Photo cleanup or label reading could not finish. Retry processing, or review the available photo and enter the name.',leaseUntil:null,...(retake?{attempts:5}:{nextAttemptAt:new Date(Date.now()+Math.min(300000,15000*2**c.attempts))})}});
    throw new CaptureError(retake?RETAKE_PHOTO_ERROR:'Product photo processing failed. The original is saved for retry.',retake?422:502);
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
  if(c.teamMemberId&&!c.submittedAt)throw new CaptureError('The team member must review and submit this product first.',409);
  if(!c.processedKey || !c.barcode)throw new CaptureError('A cleaned photo and a scanned barcode are needed before approval.',409);
  const checked=barcodeProductSchema.validate(input,{stripUnknown:false});if(checked.error)throw new CaptureError(checked.error.message);
  if(normalizeGtin(checked.value.barcode)!==c.gtin)throw new CaptureError('The reviewed barcode must match the scanned capture.');
  const {bytes}=await readCaptureImage(c);
  const stored=await storeProductImage({buffer:bytes,mimetype:'image/png'},'catalogue');
  // Both identity publication and approval are one transaction; duplicate
  // approvals/imports cannot silently overwrite an existing global identity.
  const row=await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "ProductCapture" WHERE id=${id} FOR UPDATE`;
    const current=await tx.productCapture.findUniqueOrThrow({where:{id}});if(current.teamMemberId&&!current.submittedAt)throw new CaptureError('This product is no longer submitted for review.',409);if(current.approvedAt)throw new CaptureError('This capture was already approved.',409);if(current.processedKey!==c.processedKey)throw new CaptureError('The product photo changed. Refresh it before approving.',409);
    const product=await tx.barcodeProduct.create({data:{...checked.value,imageUrl:stored.url,gtin:c.gtin!,updatedBy:adminId}});
    await tx.productCapture.update({where:{id},data:{approvedAt:new Date(),approvedBy:adminId}});return product;
  });return row;
}

function photoMime(key:string){return key.endsWith('.png')?'image/png':key.endsWith('.webp')?'image/webp':'image/jpeg';}
export async function ownTeamCapture(id:string,teamMemberId:string){
 const c=await prisma.productCapture.findFirst({where:{id,teamMemberId,shopId:null}});
 if(!c)throw new CaptureError('Product capture not found.',404);return c;
}
async function saveCapturePhoto(key:string,file:PhotoFile,hash:string){
 try{await bucket().file(key).save(file.buffer,{resumable:false,validation:'crc32c',metadata:{contentType:file.mimetype,metadata:{sha256:hash}},preconditionOpts:{ifGenerationMatch:0}});}
 catch(error:any){if(Number(error.code)!==412)throw error;const [metadata]=await bucket().file(key).getMetadata();if(metadata.metadata?.sha256!==hash)throw new CaptureError('The saved photo differs. Start a new capture.',409);}
}
export async function createTeamCapture(id:string,teamMemberId:string,front:PhotoFile,barcode:PhotoFile){
 let frontExt:string,barcodeExt:string;
 try{frontExt=validateProductPhoto(front);barcodeExt=validateProductPhoto(barcode);}catch(e){throw new CaptureError((e as Error).message);}
 const imageHash=createHash('sha256').update(front.buffer).digest('hex');
 const barcodeImageHash=createHash('sha256').update(barcode.buffer).digest('hex');
 if(imageHash===barcodeImageHash)throw new CaptureError('Take a separate close photo of the barcode. Both photos are the same.');
 let c=await prisma.productCapture.findUnique({where:{id}});
 if(c&&(c.teamMemberId!==teamMemberId||c.imageHash!==imageHash||c.barcodeImageHash!==barcodeImageHash))throw new CaptureError('This capture belongs to different photos or another team member.',409);
 if(!c){
  if(await prisma.productCapture.count({where:{teamMemberId,status:{in:['UPLOADING','QUEUED','PROCESSING']}}})>=100)throw new CaptureError('Let your waiting products finish before adding more.',429);
  try{c=await prisma.productCapture.create({data:{id,teamMemberId,actorId:teamMemberId,shared:true,imageHash,barcodeImageHash,
   imageKey:`captures/team_${teamMemberId}/${id}/original.${frontExt}`,barcodeImageKey:`captures/team_${teamMemberId}/${id}/barcode.${barcodeExt}`}});}
  catch(e:any){if(e.code!=='P2002')throw e;return createTeamCapture(id,teamMemberId,front,barcode);}
 }
 if(c.status==='UPLOADING'){
  await Promise.all([saveCapturePhoto(c.imageKey,front,imageHash),saveCapturePhoto(c.barcodeImageKey!,barcode,barcodeImageHash)]);
  c=await prisma.productCapture.update({where:{id},data:{status:'QUEUED',error:null}});
 }
 return captureView(c);
}
export async function readBarcodePhoto(c:any){
 if(!c.barcodeImageKey)throw new CaptureError('A barcode photo has not been saved.',404);
 const [bytes]=await bucket().file(c.barcodeImageKey).download();return {bytes,type:photoMime(c.barcodeImageKey)};
}
export const teamReviewSchema=Joi.object({
 name:Joi.string().trim().min(1).max(200).required(),
 barcode:Joi.string().trim().max(32).required().custom((v,h)=>normalizeGtin(v)?v:h.message({custom:'Check or scan a valid package barcode or ISBN.'})),
 brand:Joi.string().trim().max(120).allow('').required(),packLabel:Joi.string().trim().max(120).allow('').required(),
 category:Joi.string().trim().max(100).allow('').required().custom(canonicalProductCategory),confirmed:Joi.valid(true).required(),
}).unknown(false);
export async function submitTeamCapture(id:string,teamMemberId:string,input:unknown){
 const checked=teamReviewSchema.validate(input);if(checked.error)throw new CaptureError(checked.error.message);
 return storeTeamSubmission(id,teamMemberId,checked.value);
}
async function storeTeamSubmission(id:string,teamMemberId:string,input:any){
 input={...input,category:canonicalProductCategory(input.category)};
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "ProductCapture" WHERE id=${id} FOR UPDATE`;
  const c=await tx.productCapture.findFirst({where:{id,teamMemberId,shopId:null}});
  if(!c)throw new CaptureError('Product capture not found.',404);
  if(c.approvedAt)throw new CaptureError('This product is already published.',409);
  if(c.submittedAt){
   const saved=c.draft as Record<string,unknown>;
   if(['name','barcode','brand','packLabel','category'].some(key=>saved[key]!==input[key]))throw new CaptureError('This product was already submitted with different details.',409);
   return captureView(c);
  }
  if(c.status!=='READY'||!c.draft||!c.processedKey||!c.barcodeImageKey)throw new CaptureError('Wait for photo processing to finish before submitting.',409);
  const {confirmed,...details}=input,gtin=normalizeGtin(details.barcode)!;
  if(await tx.barcodeProduct.findUnique({where:{gtin}}))throw new CaptureError('This barcode is already in the catalogue. No duplicate was added.',409);
  if(await tx.productCapture.findFirst({where:{id:{not:id},gtin,submittedAt:{not:null},approvedAt:null}}))throw new CaptureError('This barcode is already awaiting review.',409);
  return captureView(await tx.productCapture.update({where:{id},data:{barcode:details.barcode,gtin,draft:{...(c.draft as object),...details},submittedAt:new Date(),reviewNote:null}}));
 });
}
export async function returnTeamCapture(id:string,note:string){
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "ProductCapture" WHERE id=${id} FOR UPDATE`;
  const c=await tx.productCapture.findFirst({where:{id,teamMemberId:{not:null},shared:true}});
  if(!c)throw new CaptureError('Team product not found.',404);
  if(c.approvedAt||!c.submittedAt)throw new CaptureError('Only submitted products can be returned.',409);
  return captureView(await tx.productCapture.update({where:{id},data:{submittedAt:null,reviewNote:note}}));
 });
}

export async function lookupTeamIdentifier(identifier:string,teamMemberId:string,captureId?:string){
 const gtin=normalizeGtin(identifier);if(!gtin)throw new CaptureError('Enter a valid barcode or ISBN. Check the printed digits.');
 const {product}=await BarcodeCatalogueService.lookup(identifier);
 const pending=product?false:!!await prisma.productCapture.findFirst({where:{gtin,submittedAt:{not:null},approvedAt:null,
  ...(captureId?{NOT:{id:captureId,teamMemberId}}:{})},select:{id:true}});
 return {product,pending,message:product?'Already in the database. Use the existing product record.':pending?'This barcode or ISBN is already awaiting review. Do not add another product.':'Not in the shared database yet. Photograph the product to add it.'};
}
export async function teamCaptureViews(rows:any[]){
 const identifier=(c:any)=>c.barcode||(c.draft as any)?.barcode||'';
 const known=await BarcodeCatalogueService.knownProducts(rows.map(identifier));
 const products=new Map(known.map(p=>[p.gtin,p]));
 const pending=await prisma.productCapture.findMany({where:{gtin:{in:rows.map(c=>normalizeGtin(identifier(c))).filter((g):g is string=>!!g)},submittedAt:{not:null},approvedAt:null},select:{gtin:true}});
 const waiting=new Set(pending.map(c=>c.gtin));
 return rows.map(c=>({...captureView(c),pendingDuplicate:!c.submittedAt&&!c.approvedAt&&waiting.has(normalizeGtin(identifier(c))||''),existingProduct:products.get(normalizeGtin(identifier(c))||'')||null}));
}

/** Photo-only collection: OCR drafts go to the reviewer without a collector form. */
export async function queueExtractedTeamProduct(id:string,teamMemberId:string){
 const c=await ownTeamCapture(id,teamMemberId);const draft=c.draft as any;
 if(c.status==='DELETED'||c.submittedAt||c.approvedAt||c.reviewNote)return;
 const gtin=normalizeGtin(draft?.barcode||'');
 if(!gtin||!draft?.name?.trim()){
  await prisma.productCapture.update({where:{id},data:{reviewNote:'The name or barcode was not clear. Check details or photograph it again.'}});return;
 }
 const match=await lookupTeamIdentifier(draft.barcode,teamMemberId,id);
 if(match.product||match.pending){await prisma.productCapture.update({where:{id},data:{barcode:draft.barcode,gtin,reviewNote:match.message}});return;}
 // Keep the exact OCR evidence and warnings for the admin reviewer.
 try{await storeTeamSubmission(id,teamMemberId,{name:draft.name,barcode:draft.barcode,brand:draft.brand||'',packLabel:draft.packLabel||'',category:draft.category||''});}
 catch(e:any){if(e.code!=='P2002'&&!(e instanceof CaptureError&&e.status===409))throw e;
  await prisma.productCapture.update({where:{id},data:{barcode:draft.barcode,gtin,reviewNote:'This barcode is already in the database or awaiting review. No duplicate was added.'}});
 }
}

/** Release the global identity while retaining the photographed submission as deletion history. */
export async function deleteReviewedTeamCapture(id:string,expectedBarcode:string,expectedUpdatedAt:string,reviewer:string){
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "ProductCapture" WHERE id=${id} FOR UPDATE`;
  const c=await tx.productCapture.findFirst({where:{id,shared:true,shopId:null,teamMemberId:{not:null}}});
  if(!c)throw new CaptureError('Staff product submission not found.',404);
  if(c.status==='DELETED')throw new CaptureError('This submission has already been deleted.',409);
  if(c.status==='PROCESSING')throw new CaptureError('Photo processing is still running. Wait for it to finish before deleting.',409);
  const barcode=c.barcode||(c.draft as any)?.barcode||'';
  if(c.updatedAt.toISOString()!==expectedUpdatedAt||barcode!==expectedBarcode)throw new CaptureError('This product changed. Refresh it before deleting.',409);
  const gtin=normalizeGtin(barcode);
  if(gtin&&await tx.productCapture.findFirst({where:{id:{not:id},gtin,submittedAt:{not:null},approvedAt:null}}))throw new CaptureError('Another submitted product holds this barcode. Review that submission before deleting this one.',409);
  const catalogue=gtin?await tx.barcodeProduct.deleteMany({where:{gtin}}):{count:0};
  const deletion={at:new Date().toISOString(),by:reviewer,barcode,gtin,approvedAt:c.approvedAt?.toISOString()||null,approvedBy:c.approvedBy,removedCatalogueRecord:catalogue.count>0};
  await tx.productCapture.update({where:{id},data:{status:'DELETED',barcode:null,gtin:null,submittedAt:null,approvedAt:null,approvedBy:null,reviewNote:'Deleted by the reviewer. Take new front and barcode photos to add this product again.',draft:{...(c.draft as object||{}),deletion}}});
  return {deleted:true,barcode,removedCatalogueRecord:catalogue.count>0};
 });
}

export async function readUneditedProductPhoto(c:any){
 const key=(c.draft as any)?.photoEdit?.originalKey||c.processedKey||c.imageKey;
 const [bytes]=await bucket().file(key).download();return {bytes,type:photoMime(key)};
}
export async function saveReviewedProductPhoto(id:string,file:PhotoFile,updatedAt:string,reviewer:string){
 try{validateEditedProductPhoto(file)}catch(error){throw new CaptureError((error as Error).message)}
 const c=await prisma.productCapture.findFirst({where:{id,shared:true,shopId:null,teamMemberId:{not:null}}});
 if(!c)throw new CaptureError('Staff product submission not found.',404);
 const check=(row:any)=>{if(!['READY','FAILED'].includes(row.status)||(row.status==='FAILED'&&!row.draft))throw new CaptureError('This product cannot be edited in its current state.',409);if(row.updatedAt.toISOString()!==updatedAt)throw new CaptureError('This product changed. Reopen the editor before saving.',409)};
 check(c);
 const key=`captures/team_${c.teamMemberId}/${c.id}/edits/${randomUUID()}.png`;
 await bucket().file(key).save(file.buffer,{resumable:false,validation:'crc32c',metadata:{contentType:'image/png'},preconditionOpts:{ifGenerationMatch:0}});
 const published=c.approvedAt?await storeProductImage(file,'catalogue'):null;
 const saved=await prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "ProductCapture" WHERE id=${id} FOR UPDATE`;
  const current=await tx.productCapture.findUniqueOrThrow({where:{id}});check(current);
  if(published){
   const product=await tx.barcodeProduct.findUnique({where:{gtin:current.gtin!}});
   if(!product)throw new CaptureError('The published barcode record is no longer available. Refresh this product.',409);
   await tx.barcodeProduct.update({where:{gtin:product.gtin},data:{imageUrl:published.url,updatedBy:reviewer}});
   if(product.imageUrl)await tx.product.updateMany({where:{imageUrl:product.imageUrl},data:{imageUrl:published.url,syncedAt:new Date()}});
  }
  const old=(current.draft as any)?.photoEdit;
  const edit={at:new Date().toISOString(),by:reviewer,originalKey:old?.originalKey||current.processedKey||current.imageKey,previousKeys:[...(old?.previousKeys||[]),current.processedKey||current.imageKey].slice(-10)};
  return tx.productCapture.update({where:{id},data:{processedKey:key,draft:{...(current.draft as object||{}),photoEdit:edit},...(current.status==='FAILED'&&current.draft?{status:'READY',error:null}:{})}});
 });
 if(saved.status==='READY'&&!saved.submittedAt&&!saved.approvedAt)await queueExtractedTeamProduct(id,saved.teamMemberId!);
 return captureView(await prisma.productCapture.findUniqueOrThrow({where:{id}}));
}
