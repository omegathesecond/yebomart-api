import {randomUUID} from 'crypto';
import {beforeAll,afterAll,expect,it,vi} from 'vitest';
import express from 'express';
import type {Server} from 'http';
import bcrypt from 'bcrypt';
const provider=vi.hoisted(()=>({upload:vi.fn(async()=>undefined),download:vi.fn(async(key:string)=>[Buffer.from(key.endsWith('/barcode.png')?'89504e470d0a1a0a02000000':'89504e470d0a1a0a01000000','hex')]),worker:vi.fn(async()=>({data:{}})),ai:vi.fn()}));
vi.mock('@google-cloud/storage',()=>({Storage:class{bucket(){return {file:(key:string)=>({save:provider.upload,download:()=>provider.download(key)})};}}}));
vi.mock('google-auth-library',()=>({GoogleAuth:class{async getIdTokenClient(){return {request:provider.worker};}}}));
vi.mock('../src/services/yeboai.client',()=>({yeboAI:provider.ai}));
vi.mock('@yebo/mcp-server',()=>({extractBearerToken:(h?:string)=>h?.replace(/^Bearer /,''),JwksValidator:class{async verify(){throw new Error('Not YeboID');}}}));
import {prisma} from '../src/config/prisma';
import {JWTUtil} from '../src/utils/jwt';
import {teamCaptureRoutes,productTeamRoutes} from '../src/routes/product-team.routes';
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
 const response=await fetch(base+path,{method,headers:{Authorization:'Bearer '+token(id),...(!multipart&&{'Content-Type':'application/json'})},body:multipart?body:body&&JSON.stringify(body)});
 const data=await response.json() as any;return {status:response.status,body:data};
}
async function capture(actor=collector){const id=randomUUID();captures.push(id);await createTeamCapture(id,actor,front,barcodePhoto);return id;}
async function ready(actor=collector){const id=await capture(actor);provider.ai.mockResolvedValue({draft});await processCapture(id);return id;}
const publishInput=(v:ReturnType<typeof input>)=>({barcode:v.barcode,name:v.name,brand:v.brand,packLabel:v.packLabel,category:v.category,imageUrl:'',markets:[],source:'Synthetic phone QA review',sourceUrl:''});
beforeAll(async()=>{
 Object.assign(process.env,{CAPTURE_PHOTO_BUCKET:'private-qa',PUBLIC_PHOTO_BUCKET:'public-qa',YEBOMART_PUBLIC_API_URL:'https://api.example.test',PHOTO_WORKER_URL:'https://worker.example.test'});
 collector=await account('CATALOGUE_COLLECTOR');other=await account('CATALOGUE_COLLECTOR');superId=await account('SUPER_ADMIN');support=await account('SUPPORT');
 const app=express();app.use(express.json());app.use('/admin/team-captures',teamCaptureRoutes);app.use('/admin/product-team',productTeamRoutes);app.use('/admin/captures',adminCaptureRoutes);app.use('/admin/catalogue',adminCatalogueRoutes);app.use('/admin',adminRoutes);app.use('/captures',captureRoutes);
 server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});base='http://127.0.0.1:'+(server.address() as any).port;
});
afterAll(async()=>{
 server?.closeAllConnections();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));
 await prisma.productCapture.deleteMany({where:{id:{in:captures}}});await prisma.barcodeProduct.deleteMany({where:{gtin:{in:published}}});await prisma.admin.deleteMany({where:{id:{in:admins}}});await prisma.$disconnect();
});
it('restricts collector accounts on every existing internal surface even with a forged elevated role claim',async()=>{
 for(const path of ['/admin/dashboard','/admin/shops','/admin/users','/admin/subscriptions','/admin/catalogue','/admin/captures','/admin/product-team'])expect((await request('GET',path)).status,path).toBe(403);
 expect((await request('GET','/admin/profile')).status).toBe(200);
 expect((await request('GET','/admin/team-captures',support)).status).toBe(403);
 const shopRequest=await request('GET','/captures');expect(shopRequest.status).toBe(401);
});
it('creates only restricted accounts with hashed passwords, never exposes passwords and denies collector provisioning',async()=>{
 const email=prefix+'-new@example.com';
 expect((await request('POST','/admin/product-team',collector,{name:'QA',email,password:'long-qa-password'})).status).toBe(403);
 expect((await request('POST','/admin/product-team',superId,{name:'QA member',email,password:'long-qa-password',role:'SUPER_ADMIN'})).status).toBe(400);
 const result=await request('POST','/admin/product-team',superId,{name:'QA member',email,password:'long-qa-password'});
 // Role is server-owned; elevation fields are rejected.
 expect(result.status).toBe(201);admins.push(result.body.data.id);expect(result.body.data.password).toBeUndefined();
 const saved=await prisma.admin.findUniqueOrThrow({where:{id:result.body.data.id}});expect(saved.role).toBe('CATALOGUE_COLLECTOR');expect(await bcrypt.compare('long-qa-password',saved.password)).toBe(true);
 expect((await request('POST','/admin/product-team',superId,{name:'QA',email,password:'long-qa-password'})).status).toBe(409);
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
 expect((await request('POST','/admin/team-captures/'+randomUUID(),collector,missing)).status).toBe(400);
 const id=randomUUID();captures.push(id);const body=new FormData();body.append('front',new Blob([front.buffer],{type:'image/png'}),'front.png');body.append('barcode',new Blob([barcodePhoto.buffer],{type:'image/png'}),'barcode.png');
 expect((await request('POST','/admin/team-captures/'+id,collector,body)).status).toBe(201);
});
it('reads both photos, prefers barcode evidence and reports conflicting identities',async()=>{
 const id=await capture(),barcode=code();const before=provider.ai.mock.calls.length;
 provider.ai.mockResolvedValueOnce({draft}).mockResolvedValueOnce({draft:{...draft,name:'Different QA product',barcode}});
 await processCapture(id);expect(provider.ai.mock.calls.length-before).toBe(2);
 const row=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(row.imageKey).toMatch(/^captures\/[a-zA-Z0-9_-]{1,100}\/[a-zA-Z0-9_-]{1,100}\/original\.(jpg|png|webp)$/);
 expect(row.processedKey).toMatch(/^captures\/[a-zA-Z0-9_-]{1,100}\/[a-zA-Z0-9_-]{1,100}\/cutout\.png$/);
 expect(row.imageKey.split('/').slice(0,-1)).toEqual(row.processedKey!.split('/').slice(0,-1));
 expect(row.draft).toMatchObject({name:draft.name,barcode});expect((row.draft as any).warnings.join(' ')).toContain('different name');
 expect(mergeProductPhotos({...draft,barcode:code()},{...draft,barcode}).barcode).toBe('');
});
it('reads the printed brand, variant and multipack size from distinct photos without inventing missing values',async()=>{
 const id=await capture(),barcode=code(),before=provider.ai.mock.calls.length;
 provider.ai.mockResolvedValueOnce({draft:{...draft,name:'QA Orange Zero 6 × 330 ml',brand:'QA Drinks',packLabel:'6 × 330 ml'}})
  .mockResolvedValueOnce({draft:{name:'',brand:'',packLabel:'',category:'',barcode,evidence:'Visible barcode digits',warnings:[]}});
 await processCapture(id);const row=await prisma.productCapture.findUniqueOrThrow({where:{id}});
 expect(row.draft).toMatchObject({name:'QA Orange Zero 6 × 330 ml',brand:'QA Drinks',packLabel:'6 × 330 ml',category:'Drinks',barcode});
 expect(provider.ai.mock.calls[before][1].image).toBe(front.buffer.toString('base64'));
 expect(provider.ai.mock.calls[before+1][1].image).toBe(barcodePhoto.buffer.toString('base64'));
 const unknown=mergeProductPhotos({...draft,brand:'',packLabel:''},{...draft,brand:'',packLabel:''});
 expect(unknown.brand).toBe('');expect(unknown.packLabel).toBe('');
});
it('fails visibly when either OCR call fails and retains both originals for retry',async()=>{
 const id=await capture();provider.ai.mockResolvedValueOnce({draft}).mockRejectedValueOnce(new Error('OCR offline'));
 await expect(processCapture(id)).rejects.toThrow('original is saved');
 const row=await prisma.productCapture.findUniqueOrThrow({where:{id}});expect(row.status).toBe('FAILED');expect(row.draft).toBeNull();expect(row.barcodeImageKey).toBeTruthy();expect(row.imageKey).toBeTruthy();expect(row.error).toContain('could not finish');
 expect((await request('POST','/admin/team-captures/'+id+'/retry')).status).toBe(200);
});
it('limits list, photo, submission and retry access to the original team member',async()=>{
 const id=await ready(other);const list=await request('GET','/admin/team-captures');expect(list.body.data.captures.some((c:any)=>c.id===id)).toBe(false);
 for(const path of ['/image','/submit','/retry'])expect((await request(path==='/image'?'GET':'POST','/admin/team-captures/'+id+path,collector,path==='/submit'?input():undefined)).status).toBe(404);
 expect((await request('GET','/admin/team-captures?page=-1')).status).toBe(400);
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
 expect((await request('GET','/admin/team-captures')).body.data.captures.find((c:any)=>c.id===id).approvedAt).toBeTruthy();
 await expect(returnTeamCapture(id,'Too late')).rejects.toThrow('Only submitted');
});
it('prevents two concurrent submissions from reserving the same barcode',async()=>{
 const a=await ready(),b=await ready(other),v=input();
 const results=await Promise.allSettled([submitTeamCapture(a,collector,v),submitTeamCapture(b,other,v)]);
 expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
});
it('immediately revokes disabled accounts and current-role checks reject stale collector privileges',async()=>{
 expect((await request('PATCH','/admin/product-team/'+other,superId,{isActive:false})).status).toBe(200);
 expect((await request('GET','/admin/team-captures',other)).status).toBe(401);
 expect((await request('GET','/admin/profile',other)).status).toBe(401);
 await prisma.admin.update({where:{id:other},data:{isActive:true,role:'SUPPORT'}});
 expect((await request('GET','/admin/team-captures',other)).status).toBe(403);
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
