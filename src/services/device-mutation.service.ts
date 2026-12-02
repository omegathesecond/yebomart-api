import { createHash,randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@config/prisma';

function ordered(value: any): any {
  if (value instanceof Date)return value.toISOString();
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, ordered(value[k])]));
  return value;
}
export class DeviceConflict extends Error {}
export async function deviceMutation<T>(
  context: { shopId: string; localId?: string; kind: string; actorId: string },
  payload: unknown,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async tx => {
    if (!context.localId) return write(tx);
    const requestHash = createHash('sha256').update(JSON.stringify(ordered(payload))).digest('hex');
    const where = { shopId_localId: { shopId: context.shopId, localId: context.localId } };
    await tx.$executeRaw`INSERT INTO "DeviceMutation" (id,"shopId","localId",kind,"actorId","requestHash","createdAt")
      VALUES (${randomUUID()},${context.shopId},${context.localId},${context.kind},${context.actorId},${requestHash},NOW())
      ON CONFLICT ("shopId","localId") DO NOTHING`;
    await tx.$queryRaw`SELECT id FROM "DeviceMutation" WHERE "shopId"=${context.shopId} AND "localId"=${context.localId} FOR UPDATE`;
    const receipt=await tx.deviceMutation.findUniqueOrThrow({where});
    if (receipt.kind !== context.kind || receipt.actorId !== context.actorId || receipt.requestHash !== requestHash)
      throw new DeviceConflict('This saved operation has different details. Review it before retrying.');
    if (receipt.result !== null) return receipt.result as T;
    const result = await write(tx);
    await tx.deviceMutation.update({ where, data: { result: JSON.parse(JSON.stringify(result)) } });
    return result;
  }, { timeout: 20000 });
}
