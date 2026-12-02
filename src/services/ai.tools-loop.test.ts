import { beforeEach, it, expect, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ shop: vi.fn(), history: vi.fn(), save: vi.fn(), ai: vi.fn(), execute: vi.fn(), available: vi.fn() }));
vi.mock('@config/prisma', () => ({ prisma: { shop: { findUnique: mocks.shop }, aIConversation: { findMany: mocks.history, create: mocks.save } } }));
vi.mock('./yeboai.client', () => ({ yeboAI: mocks.ai }));
vi.mock('./yebomart-ai.tools', () => ({ executeYeboMartTool: mocks.execute, availableYeboMartTools: mocks.available }));
import { AIService } from './ai.service';
beforeEach(() => {
  vi.resetAllMocks();
  process.env.YEBOAI_BASE_URL = 'https://yeboai.test'; process.env.YEBOAI_API_KEY = 'test-only-key';
  mocks.shop.mockResolvedValue({ name: 'Test shop', assistantName: 'Yebo', currency: 'SZL', timezone: 'Africa/Mbabane', businessType: 'general' });
  mocks.history.mockResolvedValue([]); mocks.save.mockResolvedValue({});
  mocks.available.mockResolvedValue([{ name: 'yebomart.low_stock', description: 'Read stock', parameters: { type: 'object' } }]);
  mocks.execute.mockResolvedValue({ total: 1, items: [{ name: 'Bread', quantity: 1 }] });
});
const first = { text: '', toolCalls: [{ id: 'scan-1', name: 'yebomart.low_stock', args: {}, thoughtSignature: 'YWJj' }] };
it('executes product tools in authenticated scope, returns evidence and stores only successful answers', async () => {
  mocks.ai.mockResolvedValueOnce(first).mockResolvedValueOnce({ text: 'Bread has 1 left.', toolCalls: [] });
  const result = await AIService.chat({ shopId: 'business-a', message: 'What is low?' });
  expect(mocks.execute).toHaveBeenCalledWith('business-a', 'Africa/Mbabane', 'yebomart.low_stock', {});
  expect(mocks.ai.mock.calls[0][1].forceToolUse).toBe(true);
  expect(mocks.ai.mock.calls[1][1].messages[1].toolCalls[0].thoughtSignature).toBe('YWJj');
  expect(mocks.history).toHaveBeenCalledWith(expect.objectContaining({ where: { shopId: 'business-a', type: { in: ['TEXT', 'VOICE'] } } }));
  expect(result.toolsUsed).toEqual(['yebomart.low_stock']); expect(mocks.save).toHaveBeenCalledOnce();
});
it('does not save a fake answer when tools fail', async () => {
  mocks.ai.mockResolvedValueOnce(first); mocks.execute.mockRejectedValue(new Error('database offline'));
  await expect(AIService.chat({ shopId: 'business-a', message: 'Stock?' })).rejects.toThrow('database offline');
  expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.ai).toHaveBeenCalledOnce();
});
it('rejects an answer without tool evidence', async () => {
  mocks.ai.mockResolvedValue({ text: 'Everything is fine', toolCalls: [] });
  await expect(AIService.chat({ shopId: 'business-a', message: 'Stock?' })).rejects.toThrow(/did not read/);
  expect(mocks.save).not.toHaveBeenCalled();
});
it('bounds repeated tool cycles and refuses duplicate call IDs', async () => {
  mocks.ai.mockResolvedValue(first);
  await expect(AIService.chat({ shopId: 'business-a', message: 'Stock?' })).rejects.toThrow(/repeated/);
  expect(mocks.execute).toHaveBeenCalledOnce(); expect(mocks.save).not.toHaveBeenCalled();
});
it('validates actual insight shape before success or billing', async () => {
  mocks.ai.mockResolvedValueOnce(first).mockResolvedValueOnce({ text: '[]', toolCalls: [] });
  await expect(AIService.generateInsights({ shopId: 'business-a' })).rejects.toThrow(/incomplete/);
  expect(mocks.save).not.toHaveBeenCalled();
});
it('returns only actual server-prepared review actions without applying the stock change', async () => {
  const reviewAction = { label: 'Review stock', to: '/stock', state: { openReceive: true } };
  mocks.execute.mockResolvedValue({ notApplied: true, reviewAction });
  mocks.ai.mockResolvedValueOnce(first).mockResolvedValueOnce({ text: 'Review your draft.', toolCalls: [] });
  const result = await AIService.chat({ shopId: 'business-a', message: 'Receive 5' });
  expect(result.reviewActions).toEqual([reviewAction]);
});
