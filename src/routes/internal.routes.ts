import Joi from 'joi';
/**
 * Internal, machine-only routes. NOT for browsers/users — gated by a shared
 * secret (X-Internal-Secret) rather than the YeboID/staff auth middleware.
 * Currently hosts the daily notification run fired by Cloud Scheduler.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { NotificationController, runNotificationsSchema } from '@controllers/notification.controller';
import { validateRequest } from '@middleware/validation.middleware';
import { ApiResponse } from '@utils/ApiResponse';

const router = Router();

/**
 * Shared-secret guard. The secret lives in INTERNAL_NOTIFICATIONS_SECRET
 * (Secret Manager → Cloud Run env) and is sent by Cloud Scheduler in the
 * X-Internal-Secret header. Missing env = misconfiguration → fail loud (500),
 * never silently allow.
 */
function internalSecretAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.INTERNAL_NOTIFICATIONS_SECRET;
  if (!expected) {
    ApiResponse.serverError(res, 'INTERNAL_NOTIFICATIONS_SECRET is not configured');
    return;
  }

  const provided = req.header('X-Internal-Secret') ?? '';
  const expectedBuf = Buffer.from(expected);
  const providedBuf = Buffer.from(provided);
  // Constant-time compare; length mismatch is an immediate reject.
  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    ApiResponse.unauthorized(res, 'Invalid internal secret');
    return;
  }

  next();
}

router.use(internalSecretAuth);
router.post('/captures/process',validateRequest(Joi.object({id:Joi.string().guid().required()})),async(req,res)=>{try{const {processCapture}=await import('@services/product-capture.service');ApiResponse.success(res,await processCapture(req.body.id));}catch{ApiResponse.error(res,'Product image processing failed; the capture is saved for retry.',502);}});
router.post('/captures/run',async(_req,res)=>{try{const {runCaptureQueue}=await import('@services/product-capture.service');ApiResponse.success(res,await runCaptureQueue());}catch{ApiResponse.error(res,'Product image queue could not finish. Check the processing logs.',502);}});
router.post('/restaurant/run', async (_req, res) => {
 try {
  const {queueReports,runDeliveries}=await import('../restaurant/reports');
  const {reconcileRestaurantPayments}=await import('../restaurant/worker');
  const payments=await reconcileRestaurantPayments();await queueReports();
  return ApiResponse.success(res,{payments,messages:await runDeliveries()});
 } catch {return ApiResponse.serverError(res,'Restaurant processing failed. Check worker logs.');}
});

/**
 * POST /api/internal/billing/run — one subscription renewal pass.
 *
 * Rolls paid cycles forward and invoices them, lapses cycles that were never
 * paid, and ends cancelled plans. Safe to run more than once a day: a period
 * that has already rolled is no longer due.
 */
router.post('/billing/run', async (_req: Request, res: Response) => {
  try {
    const { runRenewals } = await import('@services/subscription.service');
    const summary = await runRenewals();
    return ApiResponse.success(res, summary, 'Renewal pass complete');
  } catch (err: any) {
    console.error('[internal] renewal pass FAILED:', err?.message ?? err);
    return ApiResponse.serverError(res, err?.message ?? 'Renewal pass failed');
  }
});

router.post(
  '/notifications/run',
  validateRequest(runNotificationsSchema),
  NotificationController.run,
);

export default router;
