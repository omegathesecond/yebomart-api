import { parts } from '../restaurant/domain';

/** Local midnight resolved with the existing business-time helper, including DST. */
export function businessRange(period: string, timezone: string, now = new Date()) {
  const p = parts(now, timezone);
  const target = new Date(p.date + 'T00:00:00Z');
  target.setUTCDate(target.getUTCDate() - (period === 'week' ? 6 : period === 'month' ? 29 : 0));
  let instant = target.getTime();
  for (let n = 0; n < 4; n++) {
    const local = parts(new Date(instant), timezone);
    const represented = Date.parse(local.date + 'T00:00:00Z') + local.minute * 60000;
    const delta = target.getTime() - represented;
    instant += delta;
    if (!delta) break;
  }
  return { startDate: new Date(instant), endDate: now, exact: true };
}
