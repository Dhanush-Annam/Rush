import { useId } from 'react';

interface Props {
  category: string;
  compact?: boolean;
}

/**
 * Editorial architectural SVG banners matching the dark graphite + stage-gold system.
 * Uses React useId() so gradient/pattern IDs stay globally unique across repeated cards.
 */
export function EventArtwork({ category, compact = false }: Props) {
  const uid = useId().replace(/:/g, '');
  const height = compact ? 92 : 168;

  if (category === 'FESTIVAL') {
    const bgId = `fest-bg-${uid}`;
    const beamId = `fest-beam-${uid}`;
    return (
      <div className={`artwork ${compact ? 'compact' : ''}`} style={{ height }}>
        <svg viewBox="0 0 400 160" preserveAspectRatio="xMidYMid slice" className="artwork-svg" aria-hidden="true">
          <defs>
            <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#1b1812" />
              <stop offset="100%" stopColor="#0f1218" />
            </linearGradient>
            <linearGradient id={beamId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#e5a93c" stopOpacity="0.30" />
              <stop offset="100%" stopColor="#e5a93c" stopOpacity="0.0" />
            </linearGradient>
          </defs>
          <rect width="400" height="160" fill={`url(#${bgId})`} />
          <polygon points="85,0 135,0 190,160 20,160" fill={`url(#${beamId})`} />
          <polygon points="265,0 315,0 380,160 210,160" fill={`url(#${beamId})`} />
          <path d="M0 128 Q100 94 200 122 T400 116 L400 160 L0 160 Z" fill="rgba(229,169,60,0.08)" />
          <path d="M0 136 Q100 108 200 130 T400 126" stroke="#e5a93c" strokeOpacity="0.45" strokeWidth="1.2" fill="none" />
          <path d="M0 146 Q100 122 200 140 T400 138" stroke="rgba(255,255,255,0.14)" strokeWidth="1" fill="none" />
          <circle cx="200" cy="48" r="22" stroke="#e5a93c" strokeOpacity="0.3" strokeWidth="1" fill="none" />
          <circle cx="200" cy="48" r="42" stroke="rgba(255,255,255,0.07)" strokeWidth="1" fill="none" />
        </svg>
      </div>
    );
  }

  if (category === 'SPORTS') {
    const bgId = `sp-bg-${uid}`;
    return (
      <div className={`artwork ${compact ? 'compact' : ''}`} style={{ height }}>
        <svg viewBox="0 0 400 160" preserveAspectRatio="xMidYMid slice" className="artwork-svg" aria-hidden="true">
          <defs>
            <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#101815" />
              <stop offset="100%" stopColor="#0f1218" />
            </linearGradient>
          </defs>
          <rect width="400" height="160" fill={`url(#${bgId})`} />
          <ellipse cx="200" cy="115" rx="170" ry="62" stroke="#3fb96c" strokeOpacity="0.3" strokeWidth="1.2" fill="rgba(63,185,108,0.05)" />
          <ellipse cx="200" cy="115" rx="125" ry="44" stroke="rgba(255,255,255,0.1)" strokeWidth="1" fill="none" />
          <ellipse cx="200" cy="115" rx="68" ry="22" stroke="#3fb96c" strokeOpacity="0.4" strokeWidth="1" fill="none" />
          <rect x="190" y="96" width="20" height="38" rx="2" fill="rgba(229,169,60,0.18)" stroke="#e5a93c" strokeOpacity="0.5" strokeWidth="0.9" />
          <line x1="60" y1="0" x2="60" y2="48" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
          <line x1="340" y1="0" x2="340" y2="48" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
          <circle cx="60" cy="52" r="3" fill="#e5a93c" fillOpacity="0.7" />
          <circle cx="340" cy="52" r="3" fill="#e5a93c" fillOpacity="0.7" />
        </svg>
      </div>
    );
  }

  if (category === 'WORKSHOP') {
    const bgId = `wk-bg-${uid}`;
    const gridId = `wk-grid-${uid}`;
    return (
      <div className={`artwork ${compact ? 'compact' : ''}`} style={{ height }}>
        <svg viewBox="0 0 400 160" preserveAspectRatio="xMidYMid slice" className="artwork-svg" aria-hidden="true">
          <defs>
            <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#12161e" />
              <stop offset="100%" stopColor="#0d1016" />
            </linearGradient>
            <pattern id={gridId} width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(255,255,255,0.045)" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="400" height="160" fill={`url(#${bgId})`} />
          <rect width="400" height="160" fill={`url(#${gridId})`} />
          <rect x="44" y="28" width="128" height="84" rx="5" fill="rgba(255,255,255,0.02)" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
          <circle cx="58" cy="40" r="2.5" fill="#e05252" fillOpacity="0.7" />
          <circle cx="68" cy="40" r="2.5" fill="#e5a93c" fillOpacity="0.7" />
          <circle cx="78" cy="40" r="2.5" fill="#3fb96c" fillOpacity="0.7" />
          <line x1="58" y1="58" x2="132" y2="58" stroke="#e5a93c" strokeOpacity="0.55" strokeWidth="2" />
          <line x1="58" y1="70" x2="152" y2="70" stroke="rgba(255,255,255,0.18)" strokeWidth="1.5" />
          <line x1="58" y1="82" x2="114" y2="82" stroke="rgba(63,185,108,0.5)" strokeWidth="1.5" />
          <line x1="58" y1="94" x2="140" y2="94" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
          <path d="M220 90 L260 44 L310 72 L360 32" stroke="#e5a93c" strokeOpacity="0.45" strokeWidth="1.5" fill="none" />
          <circle cx="260" cy="44" r="3" fill="#e5a93c" />
          <circle cx="310" cy="72" r="3" fill="#e5a93c" />
          <circle cx="360" cy="32" r="3" fill="#3fb96c" />
        </svg>
      </div>
    );
  }

  const bgId = `co-bg-${uid}`;
  return (
    <div className={`artwork ${compact ? 'compact' : ''}`} style={{ height }}>
      <svg viewBox="0 0 400 160" preserveAspectRatio="xMidYMid slice" className="artwork-svg" aria-hidden="true">
        <defs>
          <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#181512" />
            <stop offset="100%" stopColor="#0f1218" />
          </linearGradient>
        </defs>
        <rect width="400" height="160" fill={`url(#${bgId})`} />
        {[36, 62, 88, 114, 140, 166].map((r, i) => (
          <path
            key={r}
            d={`M ${200 - r} 160 A ${r} ${r} 0 0 1 ${200 + r} 160`}
            fill="none"
            stroke={i < 2 ? '#e5a93c' : 'rgba(255,255,255,0.12)'}
            strokeOpacity={i < 2 ? 0.45 - i * 0.1 : 1 - i * 0.1}
            strokeWidth={i === 0 ? 1.8 : 1}
          />
        ))}
        <circle cx="200" cy="148" r="10" fill="rgba(229,169,60,0.22)" stroke="#e5a93c" strokeWidth="1" />
        <line x1="20" y1="158" x2="380" y2="158" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
      </svg>
    </div>
  );
}
