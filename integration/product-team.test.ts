import {PNG} from 'pngjs';
import {randomUUID} from 'crypto';
import {beforeAll,afterAll,expect,it,vi} from 'vitest';
import express from 'express';
import type {Server} from 'http';
import bcrypt from 'bcrypt';
const provider=vi.hoisted(()=>({copy:vi.fn(async(_source:string,_target:string)=>undefined),upload:vi.fn(async()=>undefined),download:vi.fn(async(key:string)=>[Buffer.from(key.endsWith('/barcode.png')?'89504e470d0a1a0a02000000':'89504e470d0a1a0a01000000','hex')]),worker:vi.fn(async()=>({data:{}})),ai:vi.fn()}));
vi.mock('@google-cloud/storage',()=>({Storage:class{bucket(){return {file:(key:string)=>({name:key,copy:(target:{name:string})=>provider.copy(key,target.name),save:provider.upload,download:()=>provider.download(key)})};}}}));
vi.mock('google-auth-library',()=>({GoogleAuth:class{async getIdTokenClient(){return {request:provider.worker};}}}));
vi.mock('../src/services/yeboai.client',()=>({yeboAI:provider.ai}));
vi.mock('@yebo/mcp-server',()=>({extractBearerToken:(h?:string)=>h?.replace(/^Bearer /,''),JwksValidator:class{async verify(){throw new Error('Not YeboID');}}}));
import {prisma} from '../src/config/prisma';
import {JWTUtil} from '../src/utils/jwt';
import {catalogueReviewRoutes} from '../src/routes/catalogue-review.routes';
import {staffCatalogueRoutes} from '../src/routes/product-team.routes';
import {adminCaptureRoutes,captureRoutes} from '../src/routes/product-capture.routes';
import {adminCatalogueRoutes} from '../src/routes/catalogue.routes';
import adminRoutes from '../src/routes/admin.routes';
import {createTeamCapture,processCapture,submitTeamCapture,approveCapture,returnTeamCapture,lookupTeamIdentifier,teamCaptureViews} from '../src/services/product-capture.service';
import {mergeProductPhotos} from '../src/services/product-photo.service';
const prefix='phone-'+randomUUID();const admins:string[]=[],captures:string[]=[],published:string[]=[];
let collector:string,other:string,superId:string,support:string,server:Server,base:string;
const front={buffer:Buffer.from('89504e470d0a1a0a01000000','hex'),mimetype:'image/png'};
const barcodePhoto={buffer:Buffer.from('89504e470d0a1a0a02000000','hex'),mimetype:'image/png'};
const draft={name:'QA label product',brand:'QA',packLabel:'1 L',barcode:'',category:'Drinks',evidence:'Visible synthetic label',warnings:[]};
function code(){const digits='99'+Math.floor(Math.random()*1e11).toString().padStart(11,'0');const n=[...digits].reverse().reduce((a,c,i)=>a+Number(c)*(i%2?1:3),0);return digits+((10-n%10)%10);}
function input(barcode=code()){return {name:'Reviewed QA product',brand:'QA',packLabel:'1 L',category:'Drinks',barcode,confirmed:true};}
async function account(role:'CATALOGUE_COLLECTOR'|'SUPER_ADMIN'|'SUPPORT'){
 const a=await prisma.admin.create({data:{email:prefix+'-'+admins.length+'@example.test',name:'Isolated QA',password:await bcrypt.hash('qa-password-1234',4),role}});admins.push(a.id);return a.id;
}
function token(id:string,role='SUPER_ADMIN'){return JWTUtil.generateAdminToken({id,email:'qa@example.test',role,type:'admin'});}
async function request(method:string,path:string,id=collector,body?:object|FormData){
 const multipart=body instanceof FormData;
 const response=await fetch(base+path,{method,headers:{...(id.startsWith('yeboid_')?{'X-Staff-Catalogue-Key':process.env.YEBOMART_STAFF_CATALOGUE_KEY!,'X-Staff-Subject':id.slice(7)}:{Authorization:'Bearer '+token(id)}),...(!multipart&&{'Content-Type':'application/json'})},body:multipart?body:body&&JSON.stringify(body)});
 const data=await response.json() as any;return {status:response.status,body:data};
}
async function capture(actor=collector){const id=randomUUID();captures.push(id);await createTeamCapture(id,actor,front,barcodePhoto);return id;}
async function ready(actor=collector){const id=await capture(actor);provider.ai.mockResolvedValue({draft});await prisma.productCapture.update({where:{id},data:{nextAttemptAt:new Date(0)}});await processCapture(id);return id;}
const publishInput=(v:ReturnType<typeof input>)=>({barcode:v.barcode,name:v.name,brand:v.brand,packLabel:v.packLabel,category:v.category,imageUrl:'',markets:[],source:'Synthetic phone QA review',sourceUrl:''});
beforeAll(async()=>{
 Object.assign(process.env,{CAPTURE_PHOTO_BUCKET:'private-qa',PUBLIC_PHOTO_BUCKET:'public-qa',YEBOMART_PUBLIC_API_URL:'https://api.example.test',PHOTO_WORKER_URL:'https://worker.example.test'});
 collector='yeboid_'+randomUUID();other='yeboid_'+randomUUID();process.env.YEBOMART_STAFF_CATALOGUE_KEY='isolated-staff-catalogue-gateway-key';process.env.YEBOMART_CATALOGUE_REVIEW_KEY='isolated-ceo-review-key';superId=await account('SUPER_ADMIN');support=await account('SUPPORT');
 const app=express();app.use(express.json());app.use('/ceo',catalogueReviewRoutes);app.use('/staff/captures',staffCatalogueRoutes);app.use('/admin/captures',adminCaptureRoutes);app.use('/admin/catalogue',adminCatalogueRoutes);app.use('/admin',adminRoutes);app.use('/captures',captureRoutes);
 server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});base='http://127.0.0.1:'+(server.address() as any).port;
});
afterAll(async()=>{
 server?.closeAllConnections();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));
 await prisma.productCapture.deleteMany({where:{id:{in:captures}}});await prisma.barcodeProduct.deleteMany({where:{gtin:{in:published}}});await prisma.admin.deleteMany({where:{id:{in:admins}}});await prisma.$disconnect();
});
it('accepts only the authenticated staff gateway and an exact verified subject',async()=>{
 expect((await fetch(base+'/staff/captures')).status).toBe(401);
 expect((await fetch(base+'/staff/captures',{headers:{'X-Staff-Catalogue-Key':'wrong','X-Staff-Subject':collector.slice(7)}})).status).toBe(401);
 expect((await fetch(base+'/staff/captures',{headers:{'X-Staff-Catalogue-Key':process.env.YEBOMART_STAFF_CATALOGUE_KEY!,'X-Staff-Subject':'not-a-subject'}})).status).toBe(400);
 expect((await request('GET','/staff/captures')).status).toBe(200);
 expect((await request('GET','/admin/dashboard')).status).toBe(401);
});
it('saves both originals once, rejects changed ownership or bytes and never accepts the same file twice',async()=>{
 const id=await capture();const before=provider.upload.mock.calls.length;
 await createTeamCapture(id,collector,front,barcodePhoto);expect(provider.upload.mock.calls.length).toBe(before);
 await expect(createTeamCapture(id,other,front,barcodePhoto)).rejects.toThrow('another team member');
 await expect(createTeamCapture(randomUUID(),collector,front,front)).rejects.toThrow('Both photos are the same');
 const row=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(row.shopId).toBeNull();expect(row.actorId).toBe(collector);expect(row.barcodeImageKey).toContain('/barcode.png');
});
it('rejects missing or invalid multipart photos and accepts a real two-part upload',async()=>{
 const missing=new FormData();missing.append('front',new Blob([front.buffer],{type:'image/png'}),'front.png');
 expect((await request('POST','/staff/captures/'+randomUUID(),collector,missing)).status).toBe(400);
 const id=randomUUID();captures.push(id);const body=new FormData();body.append('front',new Blob([front.buffer],{type:'image/png'}),'front.png');body.append('barcode',new Blob([barcodePhoto.buffer],{type:'image/png'}),'barcode.png');
 expect((await request('POST','/staff/captures/'+id,collector,body)).status).toBe(201);
});
it('reads both photos, prefers barcode evidence and reports conflicting identities',async()=>{
 const id=await capture(),barcode=code();const before=provider.ai.mock.calls.length;
 provider.ai.mockResolvedValueOnce({draft}).mockResolvedValueOnce({draft:{...draft,name:'Different QA product',barcode}});
 await processCapture(id);expect(provider.ai.mock.calls.length-before).toBe(2);
 const row=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(row.imageKey).toMatch(/^captures\/[a-zA-Z0-9_-]{1,100}\/[a-zA-Z0-9_-]{1,100}\/original\.(jpg|png|webp)$/);
 expect(row.processedKey).toMatch(/^captures\/[a-zA-Z0-9_-]{1,100}\/[a-zA-Z0-9_-]{1,100}\/cutout\.png$/);
 const prefix = `captures/team_${collector}/${id}_${row.attempts}`;
 const inputKey = `${prefix}/${row.imageKey.split('/').pop()}`;
 expect(row.processedKey).toBe(`${prefix}/cutout.png`);
 expect(provider.copy).toHaveBeenCalledWith(row.imageKey, inputKey);
 expect(provider.worker).toHaveBeenCalledWith(expect.objectContaining({
   data: { input_key: inputKey, output_key: row.processedKey },
 }));
 expect(row.draft).toMatchObject({name:draft.name,barcode});expect((row.draft as any).warnings.join(' ')).toContain('different name');
 expect(mergeProductPhotos({...draft,barcode:code()},{...draft,barcode}).barcode).toBe('');
});
it('reads the printed brand, variant and multipack size from distinct photos without inventing missing values',async()=>{
 const id=await capture(),barcode=code(),before=provider.ai.mock.calls.length;
 provider.ai.mockResolvedValueOnce({draft:{...draft,name:'QA Orange Zero 6 × 330 ml',brand:'QA Drinks',packLabel:'6 × 330 ml'}})
  .mockResolvedValueOnce({draft:{name:'',brand:'',packLabel:'',category:'',barcode,evidence:'Visible barcode digits',warnings:[]}});
 await processCapture(id);const row=await prisma.productCapture.findUniqueOrThrow({where:{id}});
 expect(row.draft).toMatchObject({name:'QA Orange Zero 6 × 330 ml',brand:'QA Drinks',packLabel:'6 × 330 ml',category:'Beverages',barcode});
 expect(provider.ai.mock.calls[before][1].image).toBe(front.buffer.toString('base64'));
 expect(provider.ai.mock.calls[before+1][1].image).toBe(barcodePhoto.buffer.toString('base64'));
 const unknown=mergeProductPhotos({...draft,brand:'',packLabel:''},{...draft,brand:'',packLabel:''});
 expect(unknown.brand).toBe('');expect(unknown.packLabel).toBe('');
});
it('fails visibly when either OCR call fails and retains both originals for retry',async()=>{
 const id=await capture();provider.ai.mockResolvedValueOnce({draft}).mockRejectedValueOnce(new Error('OCR offline'));
 await expect(processCapture(id)).rejects.toThrow('original is saved');
 const row=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(row.status).toBe('FAILED');expect(row.draft).toBeNull();expect(row.barcodeImageKey).toBeTruthy();expect(row.imageKey).toBeTruthy();expect(row.error).toContain('could not finish');
 expect((await request('POST','/staff/captures/'+id+'/retry')).status).toBe(200);
});
it('limits list, photo, submission and retry access to the original team member',async()=>{
 const id=await ready(other);const list=await request('GET','/staff/captures');expect(list.body.data.captures.some((c:any)=>c.id===id)).toBe(false);
 for(const path of ['/image','/submit','/retry'])expect((await request(path==='/image'?'GET':'POST','/staff/captures/'+id+path,collector,path==='/submit'?input():undefined)).status).toBe(404);
 expect((await request('GET','/staff/captures?page=-1')).status).toBe(400);
});
it('requires OCR completion, valid barcode and explicit human confirmation',async()=>{
 const pending=await capture();await expect(submitTeamCapture(pending,collector,input())).rejects.toThrow('Wait for photo processing');
 const id=await ready();await expect(submitTeamCapture(id,collector,{...input(),barcode:'123'})).rejects.toThrow('valid package barcode');await expect(submitTeamCapture(id,collector,{...input(),confirmed:false})).rejects.toThrow();
});
it('keeps unsubmitted captures out of the admin inbox and blocks approval until review',async()=>{
 const id=await ready();const result=await request('GET','/admin/captures',superId);expect(result.body.data.some((c:any)=>c.id===id)).toBe(false);
 await expect(approveCapture(id,publishInput(input()),superId)).rejects.toThrow('review and submit');
});
it('submits edited details once, returns them with a reason, resubmits and publishes without creating shop inventory',async()=>{
 const id=await ready(),v=input();const before=await prisma.product.count();
 await submitTeamCapture(id,collector,v);await submitTeamCapture(id,collector,v);
 await expect(submitTeamCapture(id,collector,{...v,name:'Changed after submit'})).rejects.toThrow('different details');
 expect((await request('GET','/admin/captures',superId)).body.data.some((c:any)=>c.id===id)).toBe(true);
 await returnTeamCapture(id,'Please check the printed pack size.');
 const returned=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(returned.submittedAt).toBeNull();expect(returned.reviewNote).toContain('pack size');
 await submitTeamCapture(id,collector,{...v,packLabel:'500 ml'});
 const product=await approveCapture(id,publishInput({...v,packLabel:'500 ml'}),superId);published.push(product.gtin);
 expect(product.name).toBe(v.name);expect(product.packLabel).toBe('500 ml');expect(await prisma.product.count()).toBe(before);
 expect((await request('GET','/staff/captures')).body.data.captures.find((c:any)=>c.id===id).approvedAt).toBeTruthy();
 await expect(returnTeamCapture(id,'Too late')).rejects.toThrow('Only submitted');
});
it('prevents two concurrent submissions from reserving the same barcode',async()=>{
 const a=await ready(),b=await ready(other),v=input();
 const results=await Promise.allSettled([submitTeamCapture(a,collector,v),submitTeamCapture(b,other,v)]);
 expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
});
it('finds the existing product for equivalent UPC/EAN and ISBN inputs before another submission',async()=>{
 const id=await ready(),v={...input(),barcode:'0-306-40615-2'};await submitTeamCapture(id,collector,v);
 const waiting=await lookupTeamIdentifier('9780306406157',other);expect(waiting.pending).toBe(true);expect(waiting.product).toBeNull();
 const product=await approveCapture(id,publishInput(v),superId);published.push(product.gtin);
 for(const identifier of ['0306406152','9780306406157','978-0-306-40615-7'])expect((await lookupTeamIdentifier(identifier,other)).product?.gtin).toBe(product.gtin);
 const duplicate=await ready(other);await prisma.productCapture.update({where:{id:duplicate},data:{draft:{...draft,barcode:'9780306406157'}}});
 const rows=await teamCaptureViews([await prisma.productCapture.findUniqueOrThrow({where:{id:duplicate}})]);expect(rows[0].existingProduct?.gtin).toBe(product.gtin);
 await expect(submitTeamCapture(duplicate,other,{...v,barcode:'9780306406157'})).rejects.toThrow('already in the catalogue');
 expect(await prisma.barcodeProduct.count({where:{gtin:product.gtin}})).toBe(1);
});

it('queues complete two-photo OCR results for review without a collector form and reserves an identity once',async()=>{
 const barcode=code(),a=await capture(),b=await capture(other);provider.ai.mockResolvedValue({draft:{...draft,barcode,name:'Photo-only QA product'}});
 await processCapture(a);const first=await prisma.productCapture.findUniqueOrThrow({where:{id:a}});expect(first.submittedAt).toBeTruthy();expect(first.approvedAt).toBeNull();
 await processCapture(b);const second=await prisma.productCapture.findUniqueOrThrow({where:{id:b}});expect(second.submittedAt).toBeNull();expect(second.reviewNote).toContain('awaiting review');expect((await teamCaptureViews([second]))[0].pendingDuplicate).toBe(true);
 expect(await prisma.productCapture.count({where:{gtin:first.gtin,submittedAt:{not:null},approvedAt:null}})).toBe(1);
});

async function ceo(path:string,body?:object,key='isolated-ceo-review-key'){
 const response=await fetch(base+'/ceo'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Catalogue-Review-Key':key,'X-Catalogue-Reviewer':'central-reviewer'},...(body?{body:JSON.stringify(body)}:{})});return {status:response.status,body:await response.json() as any};
}
it('central review lists staff submissions only and accepts no collector credential',async()=>{
 const id=await ready(),v=input();await submitTeamCapture(id,collector,v);
 expect((await ceo('/captures',undefined,process.env.YEBOMART_STAFF_CATALOGUE_KEY)).status).toBe(401);
 const list=await ceo('/captures?state=review');expect(list.status).toBe(200);expect(list.body.data.captures.some((c:any)=>c.id===id&&c.teamMemberId===collector)).toBe(true);
 const merchant=await ready();await prisma.productCapture.update({where:{id:merchant},data:{teamMemberId:null,shopId:'isolated-merchant'}});
 expect((await ceo('/captures/'+merchant)).status).toBe(404);expect((await ceo('/captures?state=all')).body.data.captures.some((c:any)=>c.id===merchant)).toBe(false);
});
it('central review approves with immutable dashboard attribution and preserves barcode uniqueness',async()=>{
 const id=await ready(),v=input();await submitTeamCapture(id,collector,v);
 expect((await ceo('/captures/'+id+'/approve',{reviewed:false,product:publishInput(v)})).status).toBe(400);
 const result=await ceo('/captures/'+id+'/approve',{reviewed:true,product:publishInput(v)});expect(result.status).toBe(201);published.push(result.body.data.gtin);
 expect((await prisma.productCapture.findUniqueOrThrow({where:{id}})).approvedBy).toBe('ceo_central-reviewer');
 expect((await ceo('/captures?state=published')).body.data.captures.some((c:any)=>c.id===id)).toBe(true);
 const duplicate=await ready(other);await prisma.productCapture.update({where:{id:duplicate},data:{barcode:v.barcode,gtin:result.body.data.gtin,submittedAt:new Date()}});
 expect((await ceo('/captures/'+duplicate+'/approve',{reviewed:true,product:publishInput(v)})).status).toBe(409);
 expect((await prisma.productCapture.findUniqueOrThrow({where:{id:duplicate}})).approvedAt).toBeNull();expect(await prisma.barcodeProduct.count({where:{gtin:result.body.data.gtin}})).toBe(1);
});
it('central return-for-changes preserves the staff record and original photos',async()=>{
 const id=await ready(),v=input();await submitTeamCapture(id,collector,v);const before=await prisma.productCapture.findUniqueOrThrow({where:{id}});
 const result=await ceo('/captures/'+id+'/return',{note:'Barcode digits need a clearer photo'});expect(result.status).toBe(200);
 const after=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(after.submittedAt).toBeNull();expect(after.reviewNote).toContain('clearer');expect(after.teamMemberId).toBe(before.teamMemberId);expect(after.imageKey).toBe(before.imageKey);expect(after.barcodeImageKey).toBe(before.barcodeImageKey);
});

it('deletes a published barcode identity, releases the claim for new photos and retains deletion history',async()=>{
 const id=await ready(),v={...input(),category:'Spices and Seasonings'};await submitTeamCapture(id,collector,v);
 const publishedProduct=await approveCapture(id,publishInput(v),'ceo_central-reviewer');published.push(publishedProduct.gtin);
 expect(publishedProduct.category).toBe('Spices & Seasonings');
 const c=await prisma.productCapture.findUniqueOrThrow({where:{id}}),stockBefore=await prisma.product.count();
 expect((await ceo('/captures/'+id+'/delete',{confirmed:false,barcode:v.barcode,updatedAt:c.updatedAt.toISOString()})).status).toBe(400);
 expect((await ceo('/captures/'+id+'/delete',{confirmed:true,barcode:v.barcode,updatedAt:new Date(0).toISOString()})).status).toBe(409);
 expect(await prisma.barcodeProduct.findUnique({where:{gtin:publishedProduct.gtin}})).not.toBeNull();
 const result=await ceo('/captures/'+id+'/delete',{confirmed:true,barcode:v.barcode,updatedAt:c.updatedAt.toISOString()});expect(result.status).toBe(200);expect(result.body.data.removedCatalogueRecord).toBe(true);
 expect(await prisma.barcodeProduct.findUnique({where:{gtin:publishedProduct.gtin}})).toBeNull();
 const deleted=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(deleted.status).toBe('DELETED');expect(deleted.gtin).toBeNull();expect(deleted.barcode).toBeNull();expect(deleted.submittedAt).toBeNull();expect((deleted.draft as any).deletion.by).toBe('ceo_central-reviewer');expect((deleted.draft as any).deletion.barcode).toBe(v.barcode);expect(deleted.imageKey).toBe(c.imageKey);expect(await prisma.product.count()).toBe(stockBefore);
 expect((await ceo('/captures?state=all&q='+v.barcode)).body.data.captures.some((r:any)=>r.id===id)).toBe(false);
 expect((await ceo('/captures?state=deleted')).body.data.captures.some((r:any)=>r.id===id)).toBe(true);
 const next=await ready(other);await submitTeamCapture(next,other,v);expect((await prisma.productCapture.findUniqueOrThrow({where:{id:next}})).submittedAt).not.toBeNull();
 await expect(approveCapture(id,publishInput(v),'ceo_central-reviewer')).rejects.toThrow('submit');
});
it('will not delete in-flight processing or another submitted product’s barcode claim',async()=>{
 const id=await ready(),v=input();await submitTeamCapture(id,collector,v);
 const duplicate=await ready(other);await prisma.productCapture.update({where:{id:duplicate},data:{barcode:v.barcode,gtin:(await prisma.productCapture.findUniqueOrThrow({where:{id}})).gtin}});
 const d=await prisma.productCapture.findUniqueOrThrow({where:{id:duplicate}});
 expect((await ceo('/captures/'+duplicate+'/delete',{confirmed:true,barcode:v.barcode,updatedAt:d.updatedAt.toISOString()})).status).toBe(409);
 const processing=await ready();const p=await prisma.productCapture.update({where:{id:processing},data:{status:'PROCESSING'}});
 expect((await ceo('/captures/'+processing+'/delete',{confirmed:true,barcode:p.barcode||'',updatedAt:p.updatedAt.toISOString()})).status).toBe(409);
});

function editedPng(){return PNG.sync.write({width:120,height:160,data:Buffer.alloc(120*160*4,255)} as PNG);}
async function editPhoto(id:string,updatedAt:string,bytes=editedPng()){
 const form=new FormData();form.append('file',new Blob([bytes],{type:'image/png'}),'product.png');form.append('updatedAt',updatedAt);
 const response=await fetch(base+'/ceo/captures/'+id+'/photo-edits',{method:'POST',headers:{'X-Catalogue-Review-Key':'isolated-ceo-review-key','X-Catalogue-Reviewer':'central-reviewer'},body:form});return {status:response.status,body:await response.json() as any};
}
it('saves an edited product photo without altering barcode evidence and publishes the edited version',async()=>{
 const id=await ready(),v=input();await submitTeamCapture(id,collector,v);const before=await prisma.productCapture.findUniqueOrThrow({where:{id}});
 expect((await editPhoto(id,new Date(0).toISOString())).status).toBe(409);
 const result=await editPhoto(id,before.updatedAt.toISOString());expect(result.status).toBe(200);expect(result.body.data.photoEditedAt).toBeTruthy();
 const after=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(after.processedKey).toContain('/edits/');expect(after.imageKey).toBe(before.imageKey);expect(after.barcodeImageKey).toBe(before.barcodeImageKey);expect(after.barcode).toBe(before.barcode);expect(after.gtin).toBe(before.gtin);expect((after.draft as any).photoEdit.originalKey).toBe(before.processedKey);expect((after.draft as any).photoEdit.by).toBe('ceo_central-reviewer');
 const product=await approveCapture(id,publishInput(v),'ceo_central-reviewer');published.push(product.gtin);
 const shop=await prisma.shop.create({data:{name:'Photo edit QA',ownerName:'QA',ownerPhone:randomUUID(),ownerYeboidSub:randomUUID()}});
 try{
  const stock=await prisma.product.create({data:{shopId:shop.id,name:'Existing stock',costPrice:5,sellPrice:10,quantity:7,imageUrl:product.imageUrl}});
  const custom=await prisma.product.create({data:{shopId:shop.id,name:'Custom photo',costPrice:6,sellPrice:12,quantity:3,imageUrl:'https://example.test/custom.png'}});
  const publishedBefore=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect((await editPhoto(id,publishedBefore.updatedAt.toISOString())).status).toBe(200);
  const current=await prisma.barcodeProduct.findUniqueOrThrow({where:{gtin:product.gtin}});expect(current.imageUrl).not.toBe(product.imageUrl);
  expect(await prisma.product.findUniqueOrThrow({where:{id:stock.id}})).toMatchObject({imageUrl:current.imageUrl,costPrice:5,sellPrice:10,quantity:7});
  expect((await prisma.product.findUniqueOrThrow({where:{id:custom.id}})).imageUrl).toBe('https://example.test/custom.png');
 }finally{await prisma.product.deleteMany({where:{shopId:shop.id}});await prisma.shop.delete({where:{id:shop.id}})}
 const unchanged=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(unchanged.barcode).toBe(v.barcode);expect(unchanged.approvedBy).toBe('ceo_central-reviewer');
});
it('rejects image edits for private merchant captures, deleted submissions and malformed PNG files',async()=>{
 const id=await ready();let c=await prisma.productCapture.findUniqueOrThrow({where:{id}});
 expect((await editPhoto(id,c.updatedAt.toISOString(),Buffer.from('not-a-png'))).status).toBe(400);
 c=await prisma.productCapture.update({where:{id},data:{status:'QUEUED'}});expect((await editPhoto(id,c.updatedAt.toISOString())).status).toBe(409);
 c=await prisma.productCapture.update({where:{id},data:{status:'DELETED'}});expect((await editPhoto(id,c.updatedAt.toISOString())).status).toBe(409);
 c=await prisma.productCapture.update({where:{id},data:{teamMemberId:null,shopId:'isolated-merchant',status:'READY'}});expect((await editPhoto(id,c.updatedAt.toISOString())).status).toBe(404);
});

it('does not publish a stale photo when an edit wins during approval upload',async()=>{
 const id=await ready(),v=input();await submitTeamCapture(id,collector,v);
 provider.upload.mockImplementationOnce(async()=>{await prisma.productCapture.update({where:{id},data:{processedKey:'captures/qa/new-edit.png'}})});
 await expect(approveCapture(id,publishInput(v),'ceo_central-reviewer')).rejects.toThrow('photo changed');
 expect((await prisma.productCapture.findUniqueOrThrow({where:{id}})).approvedAt).toBeNull();
});
