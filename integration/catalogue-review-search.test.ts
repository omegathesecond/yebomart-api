import {randomUUID} from 'crypto';
import {beforeAll,afterAll,expect,it} from 'vitest';
import {prisma} from '../src/config/prisma';
import {searchStaffReviews} from '../src/services/catalogue-review-search.service';
const prefix='filter-'+randomUUID(),food=prefix+' Food',care=prefix+' Care';
const row=(i:number,extra:Record<string,unknown>={})=>({id:randomUUID(),actorId:prefix,teamMemberId:'yeboid_'+prefix,shared:true,status:'READY',submittedAt:new Date(),imageKey:'test/front.png',imageHash:prefix,barcode:'barcode-'+prefix+'-'+i,draft:{name:'Rice '+i,brand:prefix,category:i%2?care:food},...extra});
beforeAll(async()=>{await prisma.productCapture.createMany({data:[...Array.from({length:26},(_,i)=>row(i)),row(26,{shared:false,shopId:'private-shop',teamMemberId:null,draft:{name:'PrivateRice',brand:prefix,category:prefix+' private'}}),row(27,{shopId:'merchant-shop',teamMemberId:null,draft:{name:'MerchantRice',brand:prefix,category:prefix+' merchant'}}),row(28,{teamMemberId:null,shopId:'legacy-shop',draft:{name:'LegacyRice',brand:prefix,category:prefix+' legacy'}}),row(29,{status:'PROCESSING',submittedAt:null}),row(30,{approvedAt:new Date()}),row(31,{draft:{name:'Literal_100%',brand:prefix,category:food}})]});});
afterAll(async()=>{await prisma.productCapture.deleteMany({where:{actorId:prefix}});await prisma.$disconnect();});
it('searches names and brands case-insensitively with full counts, stable pages and a backend category filter',async()=>{
 const first=await searchStaffReviews('review',1,prefix.toUpperCase(),''),second=await searchStaffReviews('review',2,prefix,'');
 expect(first.total).toBe(27);expect(first.ids).toHaveLength(20);expect(second.ids).toHaveLength(7);expect(new Set([...first.ids,...second.ids]).size).toBe(27);
 const rice=await searchStaffReviews('review',1,'rIcE',food);expect(rice.total).toBe(13);expect(rice.categories).toEqual(expect.arrayContaining([{name:food,count:15},{name:care,count:14}]));
 expect(rice.categories.some(c=>c.name.startsWith(prefix)&&/private|merchant|legacy/.test(c.name))).toBe(false);
});
it('combines status and category filters, searches barcode substrings and treats SQL wildcard characters literally',async()=>{
 expect((await searchStaffReviews('processing',1,prefix,care)).total).toBe(1);
 expect((await searchStaffReviews('published',1,prefix,food)).total).toBe(1);
 expect((await searchStaffReviews('all',1,'barcode-'+prefix+'-25','')).total).toBe(1);
 expect((await searchStaffReviews('all',1,'_100%',food)).total).toBe(1);
 expect((await searchStaffReviews('all',1,"' OR TRUE --",'')).total).toBe(0);
});
it('reports the true filtered total even for pages beyond the result set',async()=>{const result=await searchStaffReviews('review',99,prefix,food);expect(result.total).toBe(14);expect(result.ids).toEqual([]);});
