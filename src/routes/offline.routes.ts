import { Router } from 'express';
import Joi from 'joi';
import { ProductService } from '@services/product.service';
import { deviceMutation, DeviceConflict } from '@services/device-mutation.service';
import { updateProductSchema } from '@controllers/product.controller';
import { validateRequest } from '@middleware/validation.middleware';
import { authMiddleware, managerAuth, AuthRequest } from '@middleware/auth.middleware';
import { offlineSession } from '@services/offline-session.service';
import { ApiResponse } from '@utils/ApiResponse';
const router = Router();
router.get('/session', authMiddleware, async (req, res) => {
  try { ApiResponse.success(res, await offlineSession(req)); }
  catch { ApiResponse.serverError(res, 'This device could not be prepared for offline work. Try again.'); }
});
router.patch('/products/:id',managerAuth,validateRequest(Joi.object({operationId:Joi.string().guid().required(),expectedValues:Joi.object().unknown(true).max(30).required(),updates:updateProductSchema.required()})),async(req:AuthRequest,res)=>{
 try{
  const {operationId,expectedValues,updates}=req.body;
  const result=await deviceMutation({shopId:req.user!.shopId,localId:operationId,kind:'PRODUCT_UPDATE',actorId:req.user!.id},req.body,async tx=>{
   await tx.$queryRaw`SELECT id FROM "Product" WHERE id=${req.params.id} AND "shopId"=${req.user!.shopId} FOR UPDATE`;
   const current=await tx.product.findFirst({where:{id:req.params.id,shopId:req.user!.shopId}});
   if(!current)throw new DeviceConflict('This product is no longer available. Review the saved change.');
   const equal=(a:any,b:any):boolean=>{if(a===null||a===undefined||a==='')return b===null||b===undefined||b==='';if(Array.isArray(a))return Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>equal(v,b[i]));if(typeof a==='object')return typeof b==='object'&&b!==null&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>equal(a[k],b[k]));return a===b;};
   for(const field of Object.keys(updates)){
    if(!Object.prototype.hasOwnProperty.call(expectedValues,field))throw new DeviceConflict('The saved edit is missing the original product details. Review it before retrying.');
    if(!equal((current as any)[field],expectedValues[field]))throw new DeviceConflict('This product changed on another device. Review its latest details before applying your saved edit.');
   }
   return ProductService.update(current.id,req.user!.shopId,updates,tx);
  });ApiResponse.success(res,result);
 }catch(error){if(error instanceof DeviceConflict){ApiResponse.conflict(res,error.message);return;}console.error('Device product update failed',error instanceof Error?error.message:'Unknown error');ApiResponse.serverError(res,'The saved product edit could not be applied.');}
});
export default router;
