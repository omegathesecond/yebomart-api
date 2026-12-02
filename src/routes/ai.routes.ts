import { Router } from 'express';
import {
  AIController,
  chatSchema,
  voiceSchema,
} from '@controllers/ai.controller';
import { validateRequest } from '@middleware/validation.middleware';
import { authMiddleware } from '@middleware/auth.middleware';
import { aiLimiter } from '@middleware/rateLimit.middleware';
import { requireEntitlement } from '@middleware/billing.middleware';
import { CREDIT_COSTS } from '@config/creditPacks';

const router = Router();

// All routes require authentication
router.use(authMiddleware);
router.get('/tools', AIController.tools);

// Use the existing plan allowance first; only overage requires wallet credits.
// Both allowance and credit settlement remain deferred until the AI succeeds.
router.post(
  '/chat',
  requireEntitlement('AI_QUESTION', CREDIT_COSTS.AI_QUESTION, 'AI assistant: chat'),
  aiLimiter,
  validateRequest(chatSchema),
  AIController.chat,
);
router.post(
  '/voice',
  requireEntitlement('AI_QUESTION', CREDIT_COSTS.AI_QUESTION, 'AI assistant: voice'),
  aiLimiter,
  validateRequest(voiceSchema),
  AIController.voice,
);
router.get(
  '/insights',
  requireEntitlement('AI_INSIGHT', CREDIT_COSTS.AI_INSIGHT, 'AI assistant: insights'),
  aiLimiter,
  AIController.getInsights,
);
router.get(
  '/slow-movers',
  requireEntitlement('AI_INSIGHT', CREDIT_COSTS.AI_INSIGHT, 'AI assistant: slow-movers'),
  aiLimiter,
  AIController.getSlowMovers,
);
router.get(
  '/summary',
  requireEntitlement('AI_INSIGHT', CREDIT_COSTS.AI_INSIGHT, 'AI assistant: summary'),
  aiLimiter,
  AIController.getSummary,
);

export default router;
