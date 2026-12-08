import {beforeEach,expect,it,vi} from 'vitest';
import express from 'express';
const state=vi.hoisted(()=>({findMany:vi.fn(),findFirst:vi.fn(),count:vi.fn(),approve:vi.fn(),returned:vi.fn(),photo:vi.fn(),search:vi.fn()}));
vi.mock('@config/prisma',()=>({prisma:{productCapture:{findMany:state.findMany,findFirst:state.findFirst,count:state.count},$transaction:(values:any)=>Promise.all(values)}}));
import * as searchService from '../services/catalogue-review-search.service';
import * as capture from '../services/product-capture.service';
import {catalogueReviewRoutes} from './catalogue-review.routes';
const id='c9af6590-8266-4ac1-a3de-f721e5d361d7',product={barcode:'036000291452',name:'Review product',source:'Package review'};
beforeEach(()=>{vi.restoreAllMocks();vi.resetAllMocks();vi.spyOn(searchService,'searchStaffReviews').mockImplementation(state.search);vi.spyOn(capture,'teamCaptureViews').mockImplementation(async(rows:any[])=>rows.map(r=>({id:r.id,teamMemberId:r.teamMemberId,status:r.status,draft:r.draft})));vi.spyOn(capture,'approveCapture').mockImplementation(state.approve);vi.spyOn(capture,'returnTeamCapture').mockImplementation(state.returned);vi.spyOn(capture,'readBarcodePhoto').mockImplementation(state.photo);vi.spyOn(capture,'readCaptureImage').mockImplementation(state.photo);process.env.YEBOMART_CATALOGUE_REVIEW_KEY='review-only-secret';state.findMany.mockResolvedValue([{id,teamMemberId:'yeboid_staff',status:'READY',draft:{name:'Review product'}}]);state.findFirst.mockResolvedValue({id});state.count.mockResolvedValue(1);state.search.mockResolvedValue({ids:[id],total:1,categories:[{name:'Food',count:1}]});state.approve.mockResolvedValue({gtin:'00036000291452'});state.returned.mockResolvedValue({id,submittedAt:null});});
async function request(path:string,body?:object,key='review-only-secret',reviewer='reviewer-1'){
 const app=express();app.use(express.json());app.use('/review',catalogueReviewRoutes);const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
 try{const response=await fetch('http://127.0.0.1:'+(server.address() as any).port+'/review'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Catalogue-Review-Key':key,'X-Catalogue-Reviewer':reviewer},...(body?{body:JSON.stringify(body)}:{})});return {status:response.status,body:await response.json()};}finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()))}
}
it('requires the separate private review key and verified central reviewer before reading',async()=>{
 expect((await request('/captures',undefined,'staff-collector-secret')).status).toBe(401);expect(state.findMany).not.toHaveBeenCalled();expect((await request('/captures',undefined,'review-only-secret','bad reviewer')).status).toBe(400);
 delete process.env.YEBOMART_CATALOGUE_REVIEW_KEY;expect((await request('/captures')).status).toBe(500);
});
it('lists staff photos only with bounded pagination and explicit processing/published filters',async()=>{
 expect((await request('/captures?state=processing&page=2&q=036')).status).toBe(200);
 expect(state.search).toHaveBeenCalledWith('processing',2,'036','');expect(state.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{shared:true,shopId:null,teamMemberId:{not:null},id:{in:[id]}}}));
 await request('/captures?state=published');expect(state.search).toHaveBeenLastCalledWith('published',1,'','');expect((await request('/captures?state=unknown')).status).toBe(400);
});
it('checks the staff-only scope before photos, approval and returning changes',async()=>{
 state.findFirst.mockResolvedValue(null);expect((await request('/captures/'+id)).status).toBe(404);expect((await request('/captures/'+id+'/approve',{reviewed:true,product})).status).toBe(404);expect(state.approve).not.toHaveBeenCalled();
 expect(state.findFirst).toHaveBeenCalledWith({where:{shared:true,shopId:null,teamMemberId:{not:null},id}});
});
it('reuses duplicate-safe approval with central reviewer attribution and explicit review',async()=>{
 expect((await request('/captures/'+id+'/approve',{reviewed:false,product})).status).toBe(400);expect(state.approve).not.toHaveBeenCalled();
 expect((await request('/captures/'+id+'/approve',{reviewed:true,product})).status).toBe(201);expect(state.approve).toHaveBeenCalledWith(id,expect.objectContaining(product),'ceo_reviewer-1');
 state.approve.mockRejectedValue({code:'P2002'});expect((await request('/captures/'+id+'/approve',{reviewed:true,product})).status).toBe(409);
});
it('requires a return note and uses the existing return service',async()=>{
 expect((await request('/captures/'+id+'/return',{note:''})).status).toBe(400);expect((await request('/captures/'+id+'/return',{note:'Take a clearer barcode photo'})).status).toBe(200);expect(state.returned).toHaveBeenCalledWith(id,'Take a clearer barcode photo');
});

it('forwards product-name searches and category filters without limiting them to the current page',async()=>{const response=await request('/captures?state=all&page=3&q=rice&category=Food');expect(response.status).toBe(200);expect(state.search).toHaveBeenCalledWith('all',3,'rice','Food');expect(response.body.data.categories).toEqual([{name:'Food',count:1}]);expect((await request('/captures?category='+('x'.repeat(101)))).status).toBe(400);});
