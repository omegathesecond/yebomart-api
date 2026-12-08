import {Router,RequestHandler} from 'express';
import Joi from 'joi';
import {parseProductPhoto} from '@middleware/product-photo.middleware';
import {timingSafeEqual} from 'crypto';
import {prisma} from '@config/prisma';
import {ApiResponse} from '@utils/ApiResponse';
import {validateRequest} from '@middleware/validation.middleware';
import {captureHandler} from './product-capture.routes';
import {barcodeProductSchema} from '@services/barcode-catalogue.service';
import * as capture from '@services/product-capture.service';
import {reviewStates,searchStaffReviews} from '@services/catalogue-review-search.service';

const staffPhotos={shared:true,shopId:null,teamMemberId:{not:null}};
const authorize:RequestHandler=(req,res,next)=>{
 const expected=process.env.YEBOMART_CATALOGUE_REVIEW_KEY,provided=req.get('X-Catalogue-Review-Key');
 if(!expected){ApiResponse.serverError(res,'Catalogue review access is not configured.');return;}
 if(!provided||Buffer.byteLength(provided)!==Buffer.byteLength(expected)||!timingSafeEqual(Buffer.from(provided),Buffer.from(expected))){ApiResponse.unauthorized(res,'CEO catalogue review authentication required.');return;}
 const actor=req.get('X-Catalogue-Reviewer');
 if(!actor||!/^[a-zA-Z0-9_-]{1,100}$/.test(actor)){ApiResponse.badRequest(res,'A verified dashboard reviewer is required.');return;}
 (req as any).user={id:'ceo_'+actor,type:'admin',role:'ADMIN'};next();
};
async function staffCapture(id:string){
 const row=await prisma.productCapture.findFirst({where:{...staffPhotos,id}});
 if(!row)throw new capture.CaptureError('Staff product submission not found.',404);
 return row;
}
export const catalogueReviewRoutes=Router();
catalogueReviewRoutes.use(authorize);
catalogueReviewRoutes.get('/captures',captureHandler(async(req,res)=>{
 const parsed=Joi.object({state:Joi.string().valid(...reviewStates).default('review'),page:Joi.number().integer().min(1).max(10000).default(1),q:Joi.string().trim().max(128).allow('').default(''),category:Joi.string().max(100).allow('').default('')}).validate(req.query);
 if(parsed.error)throw new capture.CaptureError(parsed.error.message);
 const {state,page,q,category}=parsed.value;
 const {ids,total,categories}=await searchStaffReviews(state,page,q,category);
 const rows=await prisma.productCapture.findMany({where:{...staffPhotos,id:{in:ids}},orderBy:[{createdAt:'desc'},{id:'desc'}]});
 const captures=await capture.teamCaptureViews(rows);
 return ApiResponse.success(res,{captures,total,categories,page,pages:Math.max(1,Math.ceil(total/20))});
}));
catalogueReviewRoutes.get('/captures/:id',captureHandler(async(req,res)=>{
 const row=await staffCapture(req.params.id);return ApiResponse.success(res,{...(await capture.teamCaptureViews([row]))[0],approvedBy:row.approvedBy});
}));
catalogueReviewRoutes.get('/captures/:id/image',captureHandler(async(req,res)=>{
 const row=await staffCapture(req.params.id),photo=req.query.photo;
 if(!['front','barcode','cleaned','unedited'].includes(String(photo)))throw new capture.CaptureError('Choose a front, barcode or cleaned photo.');
 const image=photo==='unedited'?await capture.readUneditedProductPhoto(row):photo==='barcode'?await capture.readBarcodePhoto(row):await capture.readCaptureImage(row,photo==='front');
 res.set({'Content-Type':image.type,'Cache-Control':'private, no-store'}).send(image.bytes);
}));
catalogueReviewRoutes.post('/captures/:id/approve',validateRequest(Joi.object({reviewed:Joi.boolean().valid(true).required(),product:barcodeProductSchema.required()}).unknown(false)),captureHandler(async(req,res)=>{
 await staffCapture(req.params.id);
 return ApiResponse.created(res,await capture.approveCapture(req.params.id,req.body.product,req.user!.id));
}));
catalogueReviewRoutes.post('/captures/:id/return',validateRequest(Joi.object({note:Joi.string().trim().min(1).max(500).required()}).unknown(false)),captureHandler(async(req,res)=>{
 await staffCapture(req.params.id);return ApiResponse.success(res,await capture.returnTeamCapture(req.params.id,req.body.note));
}));

catalogueReviewRoutes.post('/captures/:id/delete',validateRequest(Joi.object({confirmed:Joi.valid(true).required(),barcode:Joi.string().max(32).allow('').required(),updatedAt:Joi.string().isoDate().required()}).unknown(false)),captureHandler(async(req,res)=>ApiResponse.success(res,await capture.deleteReviewedTeamCapture(req.params.id,req.body.barcode,req.body.updatedAt,req.user!.id))));

catalogueReviewRoutes.post('/captures/:id/photo-edits',parseProductPhoto,validateRequest(Joi.object({updatedAt:Joi.string().isoDate().required()}).unknown(false)),captureHandler(async(req,res)=>ApiResponse.success(res,await capture.saveReviewedProductPhoto(req.params.id,req.file!,req.body.updatedAt,req.user!.id))));
