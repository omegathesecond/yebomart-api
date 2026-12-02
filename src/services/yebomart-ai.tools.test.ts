import { describe, it, expect } from 'vitest';
import { businessRange, YEBOMART_AI_TOOLS } from './yebomart-ai.tools';
describe('business-local reporting bounds', () => {
  it('starts Eswatini today at local midnight across UTC date rollover', () => {
    const r = businessRange('today', 'Africa/Mbabane', new Date('2026-12-02T22:30:00Z'));
    expect(r.startDate.toISOString()).toBe('2026-12-02T22:00:00.000Z');
  });
  it('resolves DST and a trailing week in the business timezone', () => {
    const r = businessRange('week', 'America/New_York', new Date('2026-11-03T12:00:00Z'));
    expect(r.startDate.toISOString()).toBe('2026-10-28T04:00:00.000Z');
  });
  it('offers unique scoped tools without any writable or caller-supplied business scope', () => {
    expect(YEBOMART_AI_TOOLS.length).toBe(38);
    expect(new Set(YEBOMART_AI_TOOLS.map(t => t.name)).size).toBe(38);
    for (const t of YEBOMART_AI_TOOLS) {
      expect(t.name).toMatch(/^yebomart\./);
      expect(t.parameters.additionalProperties).toBe(false);
      expect(t.parameters.properties).not.toHaveProperty('shopId');
    }
  });
});
