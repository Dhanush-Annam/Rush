import type { EventSummary } from './types';

/**
 * Presentation-only consumer copy overrides for known seeded demo fixtures.
 * Never mutates backend data, never fabricates performers or availability,
 * and passes through any organizer/user-created event description verbatim.
 */
const DEMO_FIXTURE_COPY: Record<string, string> = {
  'city-lights-live':
    'An open-air evening showcase featuring live music sets under the stars. Reserve your exact seat and keep your digital pass ready for entry.',
  'creative-design-workshop':
    'Hands-on layout, typography, and digital media workshop hosted by a community arts studio. Free registration with limited seating.',
  'riverside-t20-night':
    'Evening T20 match seating in the North Pavilion at Riverside Stadium. Pick your exact row and seat before they fill up.',
  'sunset-acoustic-sessions':
    'An intimate sunset acoustic session for 64 seated guests at Skyline Terrace. Pick your spot and receive a scannable pass after checkout.',
  'rush-arena-100':
    '100-seat showcase arena demo event. When sold out, you can still inspect the full seating chart layout.',
  'futuremakers-tech-summit':
    'Single-track conference covering practical software architecture, reliable systems, and modern product engineering.',
};

export function isKnownDemoFixture(slug?: string): boolean {
  return Boolean(slug && Object.prototype.hasOwnProperty.call(DEMO_FIXTURE_COPY, slug));
}

export function selectFeaturedEvent<T extends Pick<EventSummary, 'category' | 'status' | 'startsAt'>>(
  events: T[],
): T | undefined {
  return (
    events.find((e) => e.category === 'FESTIVAL' && e.status === 'LIVE') ??
    events.find((e) => e.status === 'LIVE') ??
    events[0]
  );
}

export function getConsumerEventDescription(event: Pick<EventSummary, 'slug' | 'description'>): string {
  if (event.slug && DEMO_FIXTURE_COPY[event.slug]) {
    return DEMO_FIXTURE_COPY[event.slug];
  }
  return event.description || 'Pick your exact seat, hold it while you check out, and get a digital pass ready to scan at the door.';
}

export function formatEventStatusLabel(status: string): string {
  if (status === 'LIVE') return 'On sale';
  if (status === 'SCHEDULED') return 'Upcoming';
  if (status === 'SOLD_OUT') return 'Sold out';
  if (status === 'ENDED') return 'Ended';
  if (status === 'DRAFT') return 'Draft';
  return status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ');
}

export function formatEventCategoryLabel(category: string): string {
  if (category === 'ALL') return 'All';
  return category.charAt(0) + category.slice(1).toLowerCase();
}

export function formatSeatCapRule(maxSeatsPerUser: number): string {
  return `1 seat per checkout · up to ${maxSeatsPerUser} ${maxSeatsPerUser === 1 ? 'seat' : 'seats'} per account`;
}

export interface DateLockupParts {
  day: string;
  month: string;
  year: string;
  weekday: string;
}

export function getDateLockupParts(iso: string): DateLockupParts {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { day: '--', month: '', year: '', weekday: '' };
  }
  return {
    day: d.toLocaleDateString('en-IN', { day: '2-digit' }),
    month: d.toLocaleDateString('en-IN', { month: 'short' }),
    year: String(d.getFullYear()),
    weekday: d.toLocaleDateString('en-IN', { weekday: 'short' }),
  };
}
