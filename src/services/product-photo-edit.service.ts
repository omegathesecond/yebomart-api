import {PNG} from 'pngjs';
import {PhotoFile,validateProductPhoto} from './image-storage.service';
/** Browser edits are PNGs so erased pixels remain transparent. */
export function validateEditedProductPhoto(file:PhotoFile){
 if(file.mimetype!=='image/png')throw new Error('Save the edited photo as a PNG.');
 validateProductPhoto(file);
 const b=file.buffer;
 if(b.length<45||b.toString('ascii',12,16)!=='IHDR'||b.readUInt32BE(8)!==13)throw new Error('The edited PNG could not be read.');
 const width=b.readUInt32BE(16),height=b.readUInt32BE(20);
 if(width<32||height<32||width>4096||height>4096||width*height>8000000)throw new Error('Keep the edited photo between 32 and 4096 pixels per side.');
 if(b.toString('ascii',b.length-8,b.length-4)!=='IEND')throw new Error('The edited PNG is incomplete.');
 let decoded:PNG;try{decoded=PNG.sync.read(b)}catch{throw new Error('The edited PNG could not be decoded. Try saving it again.')}
 if(!decoded.data.some((alpha,index)=>index%4===3&&alpha>0))throw new Error('The edited photo is empty. Undo some erasing before saving.');
 return {width,height};
}
