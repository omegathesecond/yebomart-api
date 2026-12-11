import {beforeEach, expect, it, vi} from 'vitest';
const state=vi.hoisted(()=>({request:vi.fn(), update:vi.fn(), find:vi.fn(), read:vi.fn()}));
vi.mock('@config/prisma',()=>({prisma:{productCapture:{updateMany:state.update,findUniqueOrThrow:state.find},$transaction:async(fn:any)=>fn({productCapture:{updateMany:state.update,findUniqueOrThrow:state.find},product:{updateMany:vi.fn()}})}}));
vi.mock('@google-cloud/storage',()=>({Storage:class {bucket(){return {file:()=>({download:async()=>[Buffer.from('photo')],copy:async()=>{}})}}}}));
vi.mock('google-auth-library',()=>({GoogleAuth:class {async getIdTokenClient(){return {request:state.request}}}}));
vi.mock('./product-photo.service',()=>({readProductPhoto:state.read,mergeProductPhotos:vi.fn()}));
import {processCapture, RETAKE_PHOTO_ERROR} from './product-capture.service';
beforeEach(()=>{vi.clearAllMocks();process.env.CAPTURE_PHOTO_BUCKET='test';process.env.PHOTO_WORKER_URL='https://worker.invalid';state.update.mockResolvedValue({count:1});state.find.mockResolvedValue({id:'capture',shopId:'shop',attempts:1,imageKey:'captures/shop/capture/original.jpg'});state.read.mockResolvedValue({name:'item'});});
it('stops automatic retries and requests a new photo when segmentation finds no product',async()=>{
 state.request.mockRejectedValue({response:{status:422,data:{detail:{code:'empty_mask'}}}});
 await expect(processCapture('capture')).rejects.toMatchObject({status:422,message:RETAKE_PHOTO_ERROR});
 expect(state.update).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({status:'FAILED',attempts:5,error:RETAKE_PHOTO_ERROR})}));
});
it('keeps dependency failures eligible for retry',async()=>{
 state.request.mockRejectedValue({response:{status:502}});
 await expect(processCapture('capture')).rejects.toMatchObject({status:502});
 const data=state.update.mock.calls.at(-1)![0].data;
 expect(data.status).toBe('FAILED');expect(data.nextAttemptAt).toBeInstanceOf(Date);expect(data.attempts).toBeUndefined();
});
