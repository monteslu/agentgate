import { GMAIL_SCOPE } from '../../lib/googleOAuth.js';

export const serviceName = 'gmail';
export const displayName = 'Gmail (read-only)';
export const googleOAuth = { name: serviceName, scope: GMAIL_SCOPE, prefix: 'gmail' };

export function renderCard() {
  return '<div class="card"><a href="/ui/services/add/gmail">Add Gmail Account</a></div>';
}