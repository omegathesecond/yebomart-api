import {expect,it} from 'vitest';
import {canonicalProductCategory} from './product-category.service';
import {barcodeProductSchema} from './barcode-catalogue.service';
import {teamReviewSchema} from './product-capture.service';
it('merges equivalent category names without merging distinct product families',()=>{
 for(const alias of ['Spices','Seasonings','spices and seasonings','  Spices &  Seasonings ','Spices & Herbs'])expect(canonicalProductCategory(alias)).toBe('Spices & Seasonings');
 for(const alias of ['Sauces','Condiments','Condiments and Sauces'])expect(canonicalProductCategory(alias)).toBe('Condiments & Sauces');
 expect(canonicalProductCategory('Canned Seafood')).toBe('Canned Seafood');expect(canonicalProductCategory('Canned Soup')).toBe('Canned Soup');expect(canonicalProductCategory('My custom shelf')).toBe('My custom shelf');
});
it('canonicalises catalogue publication and staff submission validation through the same function',()=>{
 const record={name:'Test spices',barcode:'036000291452',brand:'',packLabel:'',category:'Spices and Seasonings',source:'Package'};
 expect(barcodeProductSchema.validate(record).value.category).toBe('Spices & Seasonings');
 const {source,...team}=record;expect(teamReviewSchema.validate({...team,confirmed:true}).value.category).toBe('Spices & Seasonings');
});
