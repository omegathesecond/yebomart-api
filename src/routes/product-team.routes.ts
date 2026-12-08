import { Router, RequestHandler } from 'express';
import Joi from 'joi';
import bcrypt from 'bcrypt';
import { prisma } from '@config/prisma';
import { authenticateAdmin,requireAdminRole,requireSuperAdmin } from '@middleware/auth.middleware';
import { parseProductPhotoPair } from '@middleware/product-photo-pair.middleware';
import { aiLimiter } from '@middleware/rateLimit.middleware';
import { ApiResponse } from '@utils/ApiResponse';
import { captureHandler } from './product-capture.routes';
import * as capture from '@services/product-capture.service';

const validateTeamRequest=(schema:Joi.Schema):RequestHandler=>(req,res,next)=>{
 const checked=schema.validate(req.body,{stripUnknown:false});
 if(checked.error){ApiResponse.badRequest(res,checked.error.message);return;}req.body=checked.value;next();
};
export const teamCaptureRoutes=Router();
teamCaptureRoutes.use(authenticateAdmin,requireAdminRole('SUPER_ADMIN','ADMIN','CATALOGUE_COLLECTOR'));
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
teamCaptureRoutes.post('/:id',aiLimiter,(req,res,next)=>{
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
 await prisma.productCapture.update({where:{id:c.id},data:{status:'QUEUED',attempts:0,nextAttemptAt:new Date(),error:null}});
 return ApiResponse.success(res,{queued:true});
}));
teamCaptureRoutes.post('/:id/submit',captureHandler(async(req,res)=>ApiResponse.success(res,await capture.submitTeamCapture(req.params.id,req.user!.id,req.body))));

const accountFields={id:true,name:true,email:true,isActive:true,createdAt:true} as const;
export const productTeamRoutes=Router();
productTeamRoutes.use(authenticateAdmin,requireSuperAdmin);
productTeamRoutes.get('/',captureHandler(async(_req,res)=>ApiResponse.success(res,await prisma.admin.findMany({where:{role:'CATALOGUE_COLLECTOR'},select:accountFields,orderBy:{createdAt:'desc'}}))));
productTeamRoutes.post('/',validateTeamRequest(Joi.object({name:Joi.string().trim().min(1).max(120).required(),email:Joi.string().trim().lowercase().email().required(),password:Joi.string().min(12).max(72).required()}).unknown(false)),captureHandler(async(req,res)=>{
 if(await prisma.admin.findUnique({where:{email:req.body.email}}))throw new capture.CaptureError('An account already uses this email.',409);
 const {password,...details}=req.body;
 return ApiResponse.created(res,await prisma.admin.create({data:{...details,password:await bcrypt.hash(password,12),role:'CATALOGUE_COLLECTOR'},select:accountFields}));
}));
productTeamRoutes.patch('/:id',validateTeamRequest(Joi.object({isActive:Joi.boolean().required()}).unknown(false)),captureHandler(async(req,res)=>{
 const account=await prisma.admin.findFirst({where:{id:req.params.id,role:'CATALOGUE_COLLECTOR'}});
 if(!account)throw new capture.CaptureError('Product-team account not found.',404);
 return ApiResponse.success(res,await prisma.admin.update({where:{id:account.id},data:{isActive:req.body.isActive},select:accountFields}));
}));
