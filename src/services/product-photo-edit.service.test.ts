import {PNG} from 'pngjs';
import {expect,it} from 'vitest';
import {validateEditedProductPhoto} from './product-photo-edit.service';
function header(width=640,height=480){return {buffer:PNG.sync.write({width,height,data:Buffer.alloc(width*height*4,255)} as PNG),mimetype:'image/png'}}
it('bounds edited PNG dimensions and rejects unsupported or incomplete files',()=>{
 expect(validateEditedProductPhoto(header())).toEqual({width:640,height:480});
 for(const photo of [header(1,1),header(5000,10),{...header(),mimetype:'image/jpeg'},{buffer:header().buffer.subarray(0,25),mimetype:'image/png'}])expect(()=>validateEditedProductPhoto(photo)).toThrow();
});
