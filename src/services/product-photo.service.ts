import Joi from 'joi';
import {canonicalProductCategory} from './product-category.service';
import { PhotoFile } from './image-storage.service';
import { yeboAI } from './yeboai.client';
import { normalizeGtin } from './barcode-catalogue.service';

export type PhotoDraft = {
 name:string; brand:string; packLabel:string; barcode:string; category:string;
 evidence:string; warnings:string[];
}
const draftSchema=Joi.object({
 name:Joi.string().trim().max(200).allow('').required(),
 brand:Joi.string().trim().max(120).allow('').required(),
 packLabel:Joi.string().trim().max(120).allow('').required(),
 barcode:Joi.string().max(14).allow('').required(),
 category:Joi.string().trim().max(100).allow('').required(),
 evidence:Joi.string().trim().min(1).max(1000).required(),
 warnings:Joi.array().items(Joi.string().max(500)).max(10).required(),
}).unknown(false);
export async function readProductPhoto(file:PhotoFile):Promise<PhotoDraft>{
 const result=await yeboAI('yebomart/product-photo',{image:file.buffer.toString('base64'),mime_type:file.mimetype});
 const checked=draftSchema.validate(result.draft,{convert:false});
 if(checked.error)throw new Error('The product label could not be read. Try a clearer photo.');
 const draft=checked.value as PhotoDraft;draft.category=canonicalProductCategory(draft.category);
 if(draft.barcode&&!normalizeGtin(draft.barcode)){
  draft.barcode='';draft.warnings.push('The barcode could not be verified. Scan or type the barcode from the package.');
 }
 return draft;
}
export function mergeProductPhotos(front:PhotoDraft,barcodePhoto:PhotoDraft):PhotoDraft{
 front={...front,category:canonicalProductCategory(front.category)};barcodePhoto={...barcodePhoto,category:canonicalProductCategory(barcodePhoto.category)};
 const warnings=[...front.warnings,...barcodePhoto.warnings];
 const draft={...front,barcode:barcodePhoto.barcode||front.barcode,
  evidence:('Front: '+front.evidence+' Barcode photo: '+barcodePhoto.evidence).slice(0,1000),warnings};
 for(const key of ['name','brand','packLabel','category'] as const){
  if(!draft[key])draft[key]=barcodePhoto[key];
  else if(barcodePhoto[key]&&front[key].toLowerCase()!==barcodePhoto[key].toLowerCase())
   warnings.push('The photos suggest different '+key+'. Check that both photos show the same product.');
 }
 if(front.barcode&&barcodePhoto.barcode&&normalizeGtin(front.barcode)!==normalizeGtin(barcodePhoto.barcode)){
  draft.barcode='';warnings.push('The photos show different barcodes. Scan or enter the correct package barcode.');
 }
 if(!draft.barcode)warnings.push('The barcode digits were not clear. Scan or type the printed barcode.');
 draft.warnings=[...new Set(warnings)].slice(0,10);
 return draft;
}
