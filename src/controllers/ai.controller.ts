import { Response } from 'express';
import Joi from 'joi';
import { availableYeboMartTools } from '@services/yebomart-ai.tools';
import { AIService } from '@services/ai.service';
import { ApiResponse } from '@utils/ApiResponse';
import { AuthRequest } from '@middleware/auth.middleware';
import { settlePendingCharge } from '@middleware/billing.middleware';

export const chatSchema = Joi.object({
  message: Joi.string().required().min(1).max(1000),
});

export const voiceSchema = Joi.object({
  transcription: Joi.string().required().min(1).max(1000),
});

function publicAIError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^(Yebo AI |This YeboMart |Business analysis |Too many records |That record |That adjustment |The business records |Business was not found)/.test(message)
    ? message : 'Your business analysis could not be completed. Please try again.';
}
export class AIController {
  static async tools(req: AuthRequest, res: Response): Promise<void> {
    if (!req.user) { ApiResponse.unauthorized(res); return; }
    try { ApiResponse.success(res, { readOnly: true, tools: await availableYeboMartTools(req.user.shopId) }); }
    catch (error) { ApiResponse.serverError(res, 'Could not load your business tools.', error); }
  }

  /**
   * Chat with AI assistant
   */
  static async chat(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        ApiResponse.unauthorized(res, 'Unauthorized');
        return;
      }

      const { message } = req.body;
      const result = await AIService.chat({
        shopId: req.user.shopId,
        message,
      });

      // Charge ONLY now that the AI call succeeded (see requireCreditBalance).
      await settlePendingCharge(req);
      ApiResponse.success(res, result);
    } catch (error: any) {
      if (error.message.includes('not configured')) {
        ApiResponse.badRequest(res, 'AI service is not available');
      } else {
        ApiResponse.serverError(res, publicAIError(error), error);
      }
    }
  }

  /**
   * Process voice query
   */
  static async voice(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        ApiResponse.unauthorized(res, 'Unauthorized');
        return;
      }

      const { transcription } = req.body;
      const result = await AIService.voice(req.user.shopId, transcription);

      await settlePendingCharge(req);
      ApiResponse.success(res, result);
    } catch (error: any) {
      ApiResponse.serverError(res, publicAIError(error), error);
    }
  }

  /**
   * Get AI-generated insights
   */
  static async getInsights(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        ApiResponse.unauthorized(res, 'Unauthorized');
        return;
      }

      const insights = await AIService.generateInsights({
        shopId: req.user.shopId,
      });

      // generateInsights THROWS on any AI failure (unconfigured / Gemini error /
      // unparseable response), so we only reach here — and only charge — when a
      // real AI result was produced.
      await settlePendingCharge(req);
      ApiResponse.success(res, insights);
    } catch (error: any) {
      ApiResponse.serverError(res, publicAIError(error), error);
    }
  }

  /**
   * Get slow-moving products analysis
   */
  static async getSlowMovers(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        ApiResponse.unauthorized(res, 'Unauthorized');
        return;
      }

      const analysis = await AIService.getSlowMovers(req.user.shopId);
      await settlePendingCharge(req);
      ApiResponse.success(res, analysis);
    } catch (error: any) {
      ApiResponse.serverError(res, publicAIError(error), error);
    }
  }

  /**
   * Get business summary with actions
   */
  static async getSummary(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        ApiResponse.unauthorized(res, 'Unauthorized');
        return;
      }

      const summary = await AIService.getBusinessSummary(req.user.shopId);
      await settlePendingCharge(req);
      ApiResponse.success(res, summary);
    } catch (error: any) {
      ApiResponse.serverError(res, publicAIError(error), error);
    }
  }
}
