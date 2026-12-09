import productRoutes from './product.routes';
import * as shopSync from '../services/shop-catalogue-sync.service';
import { beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { adminCatalogueRoutes, catalogueRoutes } from './catalogue.routes';
import { normalizeGtin, barcodeProductSchema } from '../services/barcode-catalogue.service';
import { JWTUtil } from '../utils/jwt';
import { prismaFake, resetDb, seedAdmin, seedUser, table } from '../test/prismaFake';
import * as yeboClient from '../services/yeboai.client';
vi.mock('@yebo/mcp-server', () => ({ extractBearerToken: (h?: string) => h?.replace(/^Bearer /, ''), JwksValidator: class { async verify() { throw new Error('staff'); } } }));
vi.mock('@middleware/billing.middleware', () => ({ requireEntitlement: () => (_req: any, _res: any, next: any) => next(), settlePendingCharge: vi.fn() }));
const record = { barcode:'036000291452', name:'QA product', source:'Physical package review', markets:['SZ','ZA'] };
beforeEach(() => { resetDb(); vi.restoreAllMocks(); seedAdmin({ id:'catalogue_admin', role:'ADMIN', isActive:true }); seedUser({ id:'staff',shopId:'shop',role:'MANAGER',isActive:true }); });
async function request(method: string, path: string, body?: object | FormData, role = 'ADMIN', admin = true) {
  const app = express(); app.use(express.json()); app.use('/admin', adminCatalogueRoutes); app.use('/shop', catalogueRoutes); app.use('/products',productRoutes);
  const server = await new Promise<Server>(r => { const s = app.listen(0,'127.0.0.1',()=>r(s)); });
  try {
    const token = JWTUtil.generateAccessToken(admin ? { id:'catalogue_admin',role:role as any,type:'admin' } : { id:'staff',shopId:'shop',role:role as any,type:'user' });
    const multipart = body instanceof FormData;
    const response=await fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`,{method,headers:{Authorization:`Bearer ${token}`,...(!multipart && {'Content-Type':'application/json'})},body:multipart ? body : body && JSON.stringify(body)});
    return { status:response.status, body:await response.json() as any };
  } finally { server.closeAllConnections(); await new Promise<void>(r=>server.close(()=>r())); }
}
it('normalizes UPC, EAN and GTIN without losing leading zeros',()=> {
  expect(normalizeGtin('036000291452')).toBe('00036000291452');
  expect(normalizeGtin('0036000291452')).toBe('00036000291452');
  expect(normalizeGtin('00036000291452')).toBe('00036000291452');
  expect(normalizeGtin('96385074')).toBe('00000096385074');
  for(const code of ['036000291453','0'.repeat(14),'123','ABC','2e12','2000000000015']) expect(normalizeGtin(code)).toBeNull();
});
it('rejects guessed codes and private shop fields in catalogue validation',()=> {
  expect(barcodeProductSchema.validate(record).error).toBeUndefined();
  for(const input of [{...record,barcode:'123'},{...record,costPrice:10},{...record,quantity:20},{...record,imageUrl:'javascript:alert(1)'},{...record,markets:['US']}]) expect(barcodeProductSchema.validate(input).error).toBeDefined();
});
it('admin creation feeds read-only merchant lookup through equivalent UPC/EAN',async()=> {
  expect((await request('POST','/admin',record)).status).toBe(201);
  const result=await request('GET','/shop/barcode/0036000291452',undefined,'MANAGER',false);
  expect(result.status).toBe(200); expect(result.body.data.product.name).toBe(record.name);
  expect(result.body.data.product.updatedBy).toBeUndefined();
  expect(table('product')).toHaveLength(0); expect(table('stockLog')).toHaveLength(0);
});
it('unknown or internal shop codes return an explicit no-match without invented details',async()=> {
  const result=await request('GET','/shop/barcode/INTERNAL-1',undefined,'MANAGER',false);
  expect(result.body.data.product).toBeNull(); expect(result.body.data.message).toContain('No shared catalogue match');
});
it('enforces current admin role and activation, not stale token claims',async()=> {
  await prismaFake.admin.update({where:{id:'catalogue_admin'},data:{role:'SUPPORT'}});
  expect((await request('POST','/admin',record)).status).toBe(403);
  await prismaFake.admin.update({where:{id:'catalogue_admin'},data:{isActive:false}});
  expect((await request('GET','/admin')).status).toBe(401);
});
it('merchants cannot write the shared catalogue and cashiers cannot read photos',async()=> {
  expect((await request('POST','/admin',record,'MANAGER',false)).status).toBe(401);
  await prismaFake.user.update({where:{id:'staff'},data:{role:'CASHIER'}});
  expect((await request('POST','/shop/photo-draft',{},'CASHIER',false)).status).toBe(403);
});
it('rejects duplicate identities in an import and barcode changes on an edit',async()=> {
  const duplicate=await request('POST','/admin/import',{products:[record,{...record,barcode:'0036000291452'}]});
  expect(duplicate.status).toBe(409); expect(table('barcodeProduct')).toHaveLength(0);
  expect((await request('POST','/admin',record)).status).toBe(201);
  expect((await request('PATCH','/admin/00036000291452',{...record,barcode:'96385074'})).status).toBe(409);
});
it('does not return successful photo data when Yebo AI fails',async()=> {
  vi.spyOn(yeboClient, 'yeboAI').mockRejectedValueOnce(new Error('provider unavailable'));
  const body=new FormData(); body.append('file',new Blob([new Uint8Array([255,216,255,1])],{type:'image/jpeg'}),'label.jpg');
  const result=await request('POST','/admin/photo-draft',body);
  expect(result.status).toBe(500); expect(result.body.data).toBeUndefined();
});
it('clears invalid photo barcodes with a visible warning and never creates inventory',async()=> {
  vi.spyOn(yeboClient, 'yeboAI').mockResolvedValueOnce({draft:{name:'Package label',brand:'',packLabel:'',category:'',barcode:'1234567890123',evidence:'Name visible',warnings:[]}});
  const body=new FormData();body.append('file',new Blob([new Uint8Array([255,216,255,1])],{type:'image/jpeg'}),'label.jpg');
  const result=await request('POST','/admin/photo-draft',body);
  expect(result.status).toBe(200); expect(result.body.data.barcode).toBe(''); expect(result.body.data.warnings.join(' ')).toContain('Scan or type'); expect(table('product')).toHaveLength(0);
});

it('rejects private pricing fields at the HTTP boundary',async()=> {
  expect((await request('POST','/admin',{...record,costPrice:10})).status).toBe(400);
});

it('syncs only the authenticated manager shop, requires confirmation and rejects cashiers',async()=>{
 const sync=vi.spyOn(shopSync,'syncShopCatalogue').mockResolvedValue({added:2,existing:1,total:3,syncedAt:new Date().toISOString()});
 expect((await request('POST','/products/sync-catalogue',{confirmed:true},'MANAGER',false)).status).toBe(200);expect(sync).toHaveBeenCalledWith('shop');sync.mockClear();
 expect((await request('POST','/products/sync-catalogue',{},'MANAGER',false)).status).toBe(400);
 expect((await request('POST','/products/sync-catalogue',{confirmed:true,shopId:'another-shop'},'MANAGER',false)).status).toBe(400);
 await prismaFake.user.update({where:{id:'staff'},data:{role:'CASHIER'}});
 expect((await request('POST','/products/sync-catalogue',{confirmed:true},'CASHIER',false)).status).toBe(403);expect(sync).not.toHaveBeenCalled();
});
it('surfaces sync dependency failures without successful counts',async()=>{
 vi.spyOn(shopSync,'syncShopCatalogue').mockRejectedValue(new Error('Database unavailable'));
 const response=await request('POST','/products/sync-catalogue',{confirmed:true},'MANAGER',false);expect(response.status).toBe(500);expect(response.body.data).toBeUndefined();
});
