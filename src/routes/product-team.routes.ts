import { Router, RequestHandler } from 'express';
import Joi from 'joi';
import {timingSafeEqual} from 'crypto';
import { prisma } from '@config/prisma';
import { AuthRequest } from '@middleware/auth.middleware';
import { parseProductPhotoPair } from '@middleware/product-photo-pair.middleware';
import { productCaptureLimiter } from '@middleware/rateLimit.middleware';
import { ApiResponse } from '@utils/ApiResponse';
import { captureHandler } from './product-capture.routes';
import * as capture from '@services/product-capture.service';

export function createTeamCaptureRouter(authorize:RequestHandler[]){
const teamCaptureRoutes=Router();teamCaptureRoutes.use(...authorize);
teamCaptureRoutes.get('/',captureHandler(async(req,res)=>{
 const page=Number(req.query.page||1);if(!Number.isInteger(page)||page<1)return ApiResponse.badRequest(res,'Choose a valid page.');
 const where={teamMemberId:req.user!.id,shopId:null};
 const [rows,total]=await prisma.$transaction([prisma.productCapture.findMany({where,orderBy:{createdAt:'desc'},skip:(page-1)*20,take:20}),prisma.productCapture.count({where})]);
 return ApiResponse.success(res,{captures:await capture.teamCaptureViews(rows),total,page});
}));
teamCaptureRoutes.get('/lookup/:identifier',captureHandler(async(req,res)=>{
 const id=typeof req.query.captureId==='string'?req.query.captureId:undefined;
 if(id&&Joi.string().guid().validate(id).error)throw new capture.CaptureError('Use a valid capture ID.');
 return ApiResponse.success(res,await capture.lookupTeamIdentifier(req.params.identifier,req.user!.id,id));
}));
teamCaptureRoutes.post('/:id',productCaptureLimiter,(req,res,next)=>{
 if(Joi.string().guid().validate(req.params.id).error){ApiResponse.badRequest(res,'Use the saved capture ID.');return;}next();
},parseProductPhotoPair,captureHandler(async(req,res)=>{
 const files=req.files as Record<string,Express.Multer.File[]>;
 return ApiResponse.created(res,await capture.createTeamCapture(req.params.id,req.user!.id,files.front[0],files.barcode[0]));
}));
teamCaptureRoutes.get('/:id/image',captureHandler(async(req,res)=>{
 const c=await capture.ownTeamCapture(req.params.id,req.user!.id);
 const image=req.query.photo==='barcode'?await capture.readBarcodePhoto(c):await capture.readCaptureImage(c,req.query.photo==='front');
 res.set({'Content-Type':image.type,'Cache-Control':'private, max-age=3600'}).send(image.bytes);
}));
teamCaptureRoutes.post('/:id/retry',captureHandler(async(req,res)=>{
 const c=await capture.ownTeamCapture(req.params.id,req.user!.id);
 if(c.status!=='FAILED'||c.submittedAt||c.approvedAt)throw new capture.CaptureError('Only failed, unsubmitted processing can be retried.',409);
 if(capture.isRetakePhotoError(c.error))throw new capture.CaptureError(capture.RETAKE_PHOTO_ERROR,422);
 await prisma.productCapture.update({where:{id:c.id},data:{status:'QUEUED',attempts:0,nextAttemptAt:new Date(),error:null}});
 return ApiResponse.success(res,{queued:true});
}));
teamCaptureRoutes.post('/:id/submit',captureHandler(async(req,res)=>ApiResponse.success(res,await capture.submitTeamCapture(req.params.id,req.user!.id,req.body))));

 return teamCaptureRoutes;
}
const staffGateway:RequestHandler=(req,res,next)=>{
 const key=process.env.YEBOMART_STAFF_CATALOGUE_KEY,supplied=req.get('X-Staff-Catalogue-Key'),subject=req.get('X-Staff-Subject');
 if(!key){ApiResponse.serverError(res,'Staff catalogue access is not configured.');return;}
 if(!supplied||Buffer.byteLength(supplied)!==Buffer.byteLength(key)||!timingSafeEqual(Buffer.from(supplied),Buffer.from(key))){ApiResponse.unauthorized(res,'Staff catalogue gateway authentication required.');return;}
 if(!subject||Joi.string().guid().validate(subject).error){ApiResponse.badRequest(res,'A verified staff subject is required.');return;}
 (req as AuthRequest).user={id:'yeboid_'+subject,type:'admin',role:'CATALOGUE_COLLECTOR'} as any;next();
};
export const staffCatalogueRoutes=createTeamCaptureRouter([staffGateway]);
