import { GOOGLE_CALENDAR_SCOPE } from '../../lib/googleOAuth.js';

export const serviceName = 'google_calendar';
export const displayName = 'Google Calendar';
export const googleOAuth = { name: serviceName, scope: GOOGLE_CALENDAR_SCOPE, prefix: 'google' };

export function renderCard() {
  return '<div class="card"><a href="/ui/services/add/google_calendar">Add Google Calendar Account</a></div>';
}
