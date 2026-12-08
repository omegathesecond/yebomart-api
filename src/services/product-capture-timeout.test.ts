import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ claim: vi.fn(), find: vi.fn(), update: vi.fn(), request: vi.fn(), download: vi.fn(), read: vi.fn() }));
vi.mock('@config/prisma', () => ({ prisma: { productCapture: { updateMany: mocks.claim, findUniqueOrThrow: mocks.find, update: mocks.update } } }));
vi.mock('@google-cloud/storage', () => ({ Storage: class { bucket() { return { file: () => ({ download: mocks.download }) }; } } }));
vi.mock('google-auth-library', () => ({ GoogleAuth: class { async getIdTokenClient() { return { request: mocks.request }; } } }));
vi.mock('./product-photo.service', () => ({ readProductPhoto: mocks.read, mergeProductPhotos: vi.fn() }));
import { processCapture } from './product-capture.service';

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-08T12:08:00Z')); vi.clearAllMocks();
  process.env.CAPTURE_PHOTO_BUCKET = 'test'; process.env.PHOTO_WORKER_URL = 'https://worker.example';
  mocks.claim.mockResolvedValue({ count: 1 });
  mocks.find.mockResolvedValue({ id: 'capture', shopId: null, teamMemberId: null, imageKey: 'captures/test/capture/original.jpg', processedKey: null, draft: null, attempts: 1 });
  mocks.download.mockResolvedValue([Buffer.from('photo')]); mocks.read.mockResolvedValue({ name: 'item' }); mocks.update.mockResolvedValue({});
});
afterEach(() => { vi.useRealTimers(); delete process.env.CAPTURE_PHOTO_BUCKET; delete process.env.PHOTO_WORKER_URL; });

it('allows a 100-second cold cutout to finish while retaining its lease', async () => {
  mocks.request.mockImplementation(({ timeout }: { timeout: number }) => new Promise((resolve, reject) => {
    setTimeout(() => resolve({}), 100_000); setTimeout(() => reject(new Error('timeout')), timeout);
  }));
  const processing = processCapture('capture');
  await vi.advanceTimersByTimeAsync(100_000);
  await expect(processing).resolves.toEqual({ done: true });
  expect(mocks.request).toHaveBeenCalledWith(expect.objectContaining({ timeout: 180_000 }));
  expect(mocks.claim.mock.calls[0][0].data.leaseUntil.getTime()).toBe(Date.parse('2026-12-08T12:13:00Z'));
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'READY' }) }));
});

it('marks a failed worker request as failed and surfaces the error', async () => {
  mocks.request.mockRejectedValue(new Error('worker unavailable'));
  await expect(processCapture('capture')).rejects.toThrow('Product photo processing failed');
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED', leaseUntil: null }) }));
});
