import { createECDH, createPrivateKey, createPublicKey, hkdfSync } from 'crypto';
import jwt from 'jsonwebtoken';
import { AuthService } from './auth.service';
import { context } from '../restaurant/service';
import { AuthRequest } from '@middleware/auth.middleware';

/** Purpose-separated signing key. The existing runtime secret never leaves the server. */
function signingKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('Offline session signing is not configured');
  const d = Buffer.from(hkdfSync('sha256', secret, 'yebomart-offline', 'device-grant-es256-v1', 32));
  const ec = createECDH('prime256v1'); ec.setPrivateKey(d);
  const pub = ec.getPublicKey(undefined, 'uncompressed');
  return createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: d.toString('base64url'), x: pub.subarray(1,33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
}
export async function offlineSession(req: AuthRequest) {
  const actor = req.user!;
  const profile = req.yeboidUserId ? await AuthService.getMeByYeboID(req.yeboidUserId) : await AuthService.getMeByStaffToken(actor.id);
  const w = await context(actor.shopId, actor.role, actor.type === 'user' ? actor.id : undefined);
  const workspace = { modules: w.modules, role: w.role, kitchen: w.kitchen, navigation: w.navigation, businessType: w.shop.businessType, restaurantConfigured: !!w.restaurant, choices: [] };
  const key = signingKey();
  const grant = jwt.sign({ profile, workspace, principalId: req.yeboidUserId || actor.id, shopId: actor.shopId, mode: req.yeboidUserId ? 'owner' : 'staff' }, key, { algorithm: 'ES256', issuer: 'yebomart', audience: 'yebomart-device', expiresIn: '8h' });
  return { grant, publicKey: createPublicKey(key).export({ format: 'jwk' }) };
}
