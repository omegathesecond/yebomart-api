import multer from 'multer';
import { RequestHandler } from 'express';
import { ApiResponse } from '@utils/ApiResponse';
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:2,fields:0},
 fileFilter:(_req,file,cb)=>['image/jpeg','image/png','image/webp'].includes(file.mimetype)?cb(null,true):cb(new Error('Unsupported photo')),
}).fields([{name:'front',maxCount:1},{name:'barcode',maxCount:1}]);
export const parseProductPhotoPair:RequestHandler=(req,res,next)=>upload(req,res,error=>{
 const files=req.files as Record<string,Express.Multer.File[]>|undefined;
 if(error||!files?.front?.[0]||!files?.barcode?.[0]){
  ApiResponse.badRequest(res,'Choose a front photo and a barcode photo, each JPG, PNG or WebP smaller than 5 MB.');return;
 }
 next();
});
