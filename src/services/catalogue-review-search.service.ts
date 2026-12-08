import {Prisma} from '@prisma/client';
import {prisma} from '@config/prisma';

const states={
 review:Prisma.sql`"approvedAt" IS NULL AND "submittedAt" IS NOT NULL AND status='READY'`,
 processing:Prisma.sql`"approvedAt" IS NULL AND status IN ('UPLOADING','QUEUED','PROCESSING')`,
 failed:Prisma.sql`"approvedAt" IS NULL AND status='FAILED'`,
 details:Prisma.sql`"approvedAt" IS NULL AND status='READY' AND "submittedAt" IS NULL AND "reviewNote" IS NULL`,
 returned:Prisma.sql`"approvedAt" IS NULL AND "submittedAt" IS NULL AND "reviewNote" IS NOT NULL`,
 published:Prisma.sql`"approvedAt" IS NOT NULL`,
 deleted:Prisma.sql`status='DELETED'`,
 all:Prisma.sql`TRUE`,
};
export const reviewStates=Object.keys(states);
export type ReviewSearch={ids:string[];total:number;categories:{name:string;count:number}[]};
/** All search, category facets, counts and pagination remain inside the staff-only scope. */
export async function searchStaffReviews(state:string,page:number,q:string,category:string):Promise<ReviewSearch>{
 const pattern='%'+q.replace(/[\\%_]/g,'\\$&')+'%';
 const [result]=await prisma.$queryRaw<ReviewSearch[]>(Prisma.sql`
  WITH staff AS (
   SELECT id,barcode,draft,status,"createdAt","approvedAt","submittedAt","reviewNote"
   FROM "ProductCapture" WHERE shared=TRUE AND "shopId" IS NULL AND "teamMemberId" IS NOT NULL
  ), filtered AS (
   SELECT * FROM staff WHERE (${state}='deleted' OR status<>'DELETED') AND ${states[state as keyof typeof states]}
   AND (${q}='' OR barcode ILIKE ${pattern} OR draft->>'name' ILIKE ${pattern} OR draft->>'brand' ILIKE ${pattern})
   AND (${category}='' OR draft->>'category'=${category})
  ), categories AS (
   SELECT draft->>'category' AS name,COUNT(*)::int AS count FROM staff
   WHERE status<>'DELETED' AND jsonb_typeof(draft->'category')='string' AND draft->>'category'<>'' GROUP BY 1
  )
  SELECT (SELECT COUNT(*)::int FROM filtered) AS total,
   COALESCE((SELECT jsonb_agg(id) FROM (SELECT id FROM filtered ORDER BY "createdAt" DESC,id DESC LIMIT 20 OFFSET ${(page-1)*20}) AS page),'[]'::jsonb) AS ids,
   COALESCE((SELECT jsonb_agg(categories ORDER BY name) FROM categories),'[]'::jsonb) AS categories
 `);
 return result;
}
