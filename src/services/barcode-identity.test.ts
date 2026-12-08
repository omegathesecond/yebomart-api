import {expect,it} from 'vitest';
import {normalizeGtin,BarcodeCatalogueService} from './barcode-catalogue.service';
import {resetDb,table} from '../test/prismaFake';
it('uses one identity for equivalent UPC, EAN and GTIN representations',()=>{
 const expected='00036000291452';for(const value of ['036000291452','0036000291452','00036000291452','0 36000 29145 2'])expect(normalizeGtin(value)).toBe(expected);
});
it('uses one identity for ISBN-10, ISBN-13 and printed separators',()=>{
 for(const value of ['0306406152','0-306-40615-2','9780306406157','978-0-306-40615-7'])expect(normalizeGtin(value)).toBe('09780306406157');
 expect(normalizeGtin('0-8044-2957-X')).toBe(normalizeGtin('9780804429573'));
 for(const value of ['0306406153','0804429571','9780306406158','ISBN INVALID','A'.repeat(1000)])expect(normalizeGtin(value)).toBeNull();
});
it('rejects equivalent ISBNs within a single import before writing anything',async()=>{
 resetDb();const item={name:'QA book',source:'Package review',brand:'',packLabel:'',category:'Books',imageUrl:'',sourceUrl:'',markets:[]};
 await expect(BarcodeCatalogueService.createMany([{...item,barcode:'0306406152'},{...item,barcode:'9780306406157'}],'qa')).rejects.toThrow('duplicate');expect(table('barcodeProduct')).toHaveLength(0);
});
