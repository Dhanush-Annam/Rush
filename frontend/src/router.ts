import type { AppView } from './types';

export interface RouteState {
  view: AppView;
  eventId?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRoute(pathname: string): RouteState {
  const clean = pathname.replace(/\/+$/, '') || '/';

  const bookMatch = clean.match(/^\/events\/([^/]+)\/book$/);
  if (bookMatch && UUID_PATTERN.test(bookMatch[1])) {
    return { view: 'booking', eventId: bookMatch[1] };
  }
  if (clean === '/book' || clean === '/booking') {
    return { view: 'booking' };
  }
  if (clean === '/tickets') {
    return { view: 'tickets' };
  }
  if (clean === '/chaos') {
    return { view: 'chaos' };
  }
  if (clean === '/ops') {
    return { view: 'ops' };
  }
  if (clean === '/organizer') {
    return { view: 'organizer' };
  }
  return { view: 'events' };
}

export function buildPath(view: AppView, eventId?: string): string {
  switch (view) {
    case 'events':
      return '/';
    case 'booking':
      return eventId && UUID_PATTERN.test(eventId) ? `/events/${eventId}/book` : '/book';
    case 'tickets':
      return '/tickets';
    case 'chaos':
      return '/chaos';
    case 'ops':
      return '/ops';
    case 'organizer':
      return '/organizer';
  }
}
