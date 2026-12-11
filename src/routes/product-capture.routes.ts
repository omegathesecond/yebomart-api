import { Router, Response, NextFunction } from 'express';
import Joi from 'joi';
import { prisma } from '@config/prisma';
import { authMiddleware,managerAuth,authenticateAdmin,requireAdminRole,requireAdminWrite,AuthRequest } from '@middleware/auth.middleware';
import { parseProductPhoto } from '@middleware/product-photo.middleware';
import { validateRequest } from '@middleware/validation.middleware';
import { ApiResponse } from '@utils/ApiResponse';
import * as capture from '@services/product-capture.service';
export const captureHandler=(fn:(req:AuthRequest,res:Response)=>Promise<unknown>)=>async(req:AuthRequest,res:Response,_next:NextFunction)=>{try{await fn(req,res);}catch(e:any){if(e instanceof capture.CaptureError){ApiResponse.error(res,e.message,e.status);return;}if(e.code==='P2002'){ApiResponse.conflict(res,'This barcode is already in the catalogue. Review the existing entry.');return;}console.error('Capture request failed',e instanceof Error?e.message:'Unknown error');ApiResponse.serverError(res,'The product capture could not be completed. It remains saved for retry.');}};
const share=(req:AuthRequest)=>{const value=req.body.shared===true||req.body.shared==='true';if(value && req.user!.role!=='OWNER')throw new capture.CaptureError('Only the shop owner can contribute photos to the shared catalogue.',403);return value;};
export const captureRoutes=Router();
captureRoutes.get('/:id/image',authMiddleware,captureHandler(async(req,res)=>{
  const c=await capture.ownCapture(req.params.id,req.user!.shopId);
  if(!['OWNER','MANAGER'].includes(req.user!.role)){
    if(req.query.original==='true' || !await prisma.product.count({where:{shopId:req.user!.shopId,captureId:c.id,isActive:true}}))throw new capture.CaptureError('This image is not available to your role.',403);
  }
  if(c.status==='UPLOADING')throw new capture.CaptureError('The photo is waiting to upload.',409);
  const image=req.query.photo==='barcode'?await capture.readBarcodePhoto(c):await capture.readCaptureImage(c,req.query.original==='true');res.set({'Content-Type':image.type,'Cache-Control':'private, max-age=3600'}).send(image.bytes);
}));
captureRoutes.use(managerAuth);
captureRoutes.get('/',captureHandler(async(req,res)=>ApiResponse.success(res,(await prisma.productCapture.findMany({where:{shopId:req.user!.shopId},orderBy:{createdAt:'desc'},take:100})).map(capture.captureView))));
captureRoutes.post('/',validateRequest(Joi.object({id:Joi.string().guid().required(),imageHash:Joi.string().pattern(/^[a-f0-9]{64}$/).required(),mimeType:Joi.string().valid('image/jpeg','image/png','image/webp').required(),shared:Joi.boolean().required()})),captureHandler(async(req,res)=>ApiResponse.created(res,await capture.reserveCapture({...req.body,shopId:req.user!.shopId,actorId:req.user!.id,shared:share(req)}))));
captureRoutes.post('/:id/photo',parseProductPhoto,captureHandler(async(req,res)=>{
  if(!Joi.string().guid().validate(req.params.id).error)return ApiResponse.created(res,await capture.createCapture({id:req.params.id,shopId:req.user!.shopId,actorId:req.user!.id,shared:share(req),file:req.file!}));
  return ApiResponse.badRequest(res,'Use the saved capture ID.');
}));
captureRoutes.get('/:id',captureHandler(async(req,res)=>ApiResponse.success(res,capture.captureView(await capture.ownCapture(req.params.id,req.user!.shopId)))));
captureRoutes.patch('/:id',validateRequest(Joi.object({barcode:Joi.string().trim().min(1).max(128).required()})),captureHandler(async(req,res)=>ApiResponse.success(res,await capture.setCaptureBarcode(req.params.id,req.user!.shopId,req.body.barcode))));
captureRoutes.post('/:id/process',captureHandler(async(req,res)=>{await capture.ownCapture(req.params.id,req.user!.shopId);ApiResponse.success(res,await capture.processCapture(req.params.id));}));
captureRoutes.post('/:id/retry',captureHandler(async(req,res)=>{
  const c=await capture.ownCapture(req.params.id,req.user!.shopId);if(c.status!=='FAILED')throw new capture.CaptureError('Only failed processing can be retried.',409);
  if(capture.isRetakePhotoError(c.error))throw new capture.CaptureError(capture.RETAKE_PHOTO_ERROR,422);
 await prisma.productCapture.update({where:{id:c.id},data:{attempts:0,nextAttemptAt:new Date(),status:'QUEUED',error:null}});return ApiResponse.success(res,{queued:true});
}));
export const adminCaptureRoutes=Router();
adminCaptureRoutes.use(authenticateAdmin,requireAdminRole('ADMIN','SUPER_ADMIN','SUPPORT'));
adminCaptureRoutes.get('/',captureHandler(async(_req,res)=>ApiResponse.success(res,(await prisma.productCapture.findMany({where:{shared:true,approvedAt:null,barcode:{not:null},OR:[{teamMemberId:null},{submittedAt:{not:null}}]},orderBy:{createdAt:'asc'},take:100})).map(capture.captureView))));
adminCaptureRoutes.get('/:id/image',captureHandler(async(req,res)=>{
  const c=await prisma.productCapture.findFirst({where:{id:req.params.id,shared:true}});if(!c)throw new capture.CaptureError('Shared capture not found',404);
  const image=req.query.photo==='barcode'?await capture.readBarcodePhoto(c):await capture.readCaptureImage(c,req.query.original==='true');res.set({'Content-Type':image.type,'Cache-Control':'private, max-age=3600'}).send(image.bytes);
}));
adminCaptureRoutes.post('/:id/approve',requireAdminWrite,captureHandler(async(req,res)=>ApiResponse.created(res,await capture.approveCapture(req.params.id,req.body,req.user!.id))));

adminCaptureRoutes.post('/:id/return',requireAdminWrite,validateRequest(Joi.object({note:Joi.string().trim().min(1).max(500).required()})),captureHandler(async(req,res)=>ApiResponse.success(res,await capture.returnTeamCapture(req.params.id,req.body.note))));
