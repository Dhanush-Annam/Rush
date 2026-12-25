export function getEventImageUrl(slug?: string, category?: string): string {
  if (slug) {
    if (slug.includes('city-lights')) return '/images/hero-festival.jpg';
    if (slug.includes('arena')) return '/images/concert-arena.jpg';
    if (slug.includes('rooftop') || slug.includes('terrace') || slug.includes('indie')) {
      return '/images/concert-rooftop.jpg';
    }
    if (slug.includes('t20') || slug.includes('cricket') || slug.includes('pavilion')) {
      return '/images/sports-stadium.jpg';
    }
    if (slug.includes('workshop') || slug.includes('creative-design')) {
      return '/images/workshop-studio.jpg';
    }
    if (slug.includes('summit') || slug.includes('systems')) {
      return '/images/conference-summit.jpg';
    }
  }

  switch ((category ?? '').toUpperCase()) {
    case 'FESTIVAL':
      return '/images/hero-festival.jpg';
    case 'SPORTS':
      return '/images/sports-stadium.jpg';
    case 'WORKSHOP':
      return '/images/workshop-studio.jpg';
    case 'CONFERENCE':
      return '/images/conference-summit.jpg';
    default:
      return '/images/concert-arena.jpg';
  }
}

interface Props {
  slug?: string;
  category: string;
  alt: string;
  className?: string;
  eager?: boolean;
}

export function EventArtwork({ slug, category, alt, className = '', eager = true }: Props) {
  const src = getEventImageUrl(slug, category);
  return (
    <img
      src={src}
      alt={alt}
      className={className}
      loading={eager ? 'eager' : 'lazy'}
    />
  );
}
