import { yeboAI } from '@services/yeboai.client';
export async function restaurantAI(path: string, payload: unknown) {
  return yeboAI('restaurant/' + path, payload);
}
