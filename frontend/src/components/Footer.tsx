import type { AppView, PlatformOverview } from '../types';

interface Props {
  stats: PlatformOverview | null;
  onNavigate: (view: AppView) => void;
}

export function Footer({ stats, onNavigate }: Props) {
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <div className="brand-mark" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 1 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 1 0 0-4V8Z"
                    fill="currentColor"
                  />
                  <line x1="15" y1="6.5" x2="15" y2="17.5" stroke="#120d05" strokeWidth="1.8" strokeDasharray="2 2" />
                </svg>
              </div>
              <span className="brand-name">Rush</span>
            </div>
            <p className="muted" style={{ maxWidth: 320, margin: 0, lineHeight: 1.6 }}>
              High-demand live event ticketing platform built on PostgreSQL fencing tokens, Redis admission control, and transactional outbox recovery.
            </p>
          </div>

          <div>
            <h3 className="footer-heading">Box office</h3>
            <ul className="footer-links">
              <li><button className="footer-link" onClick={() => onNavigate('events')}>Live events</button></li>
              <li><button className="footer-link" onClick={() => onNavigate('booking')}>Seat selector</button></li>
              <li><button className="footer-link" onClick={() => onNavigate('tickets')}>My digital tickets</button></li>
            </ul>
          </div>

          <div>
            <h3 className="footer-heading">Engineering console</h3>
            <ul className="footer-links">
              <li><button className="footer-link" onClick={() => onNavigate('chaos')}>Chaos &amp; concurrency lab</button></li>
              <li><button className="footer-link" onClick={() => onNavigate('ops')}>Ops, outbox &amp; audit ledger</button></li>
              <li><button className="footer-link" onClick={() => onNavigate('organizer')}>Organizer studio</button></li>
            </ul>
          </div>

          <div>
            <h3 className="footer-heading">Architecture</h3>
            <ul className="footer-links">
              <li><span className="footer-link" style={{ cursor: 'default' }}>Java 21 · Spring Boot 4.2</span></li>
              <li><span className="footer-link" style={{ cursor: 'default' }}>PostgreSQL 17 · Redis 7</span></li>
              <li><span className="footer-link" style={{ cursor: 'default' }}>React 19 · TypeScript · SSE</span></li>
            </ul>
          </div>
        </div>

        <div className="footer-bottom">
          <span>Rush Ticketing Engine — zero-oversell reservation architecture</span>
          <span className="mono">
            {stats
              ? `PostgreSQL source of truth · ${stats.oversoldSeats} oversold · ${stats.ticketsIssued} passes issued`
              : 'PostgreSQL source of truth'}
          </span>
        </div>
      </div>
    </footer>
  );
}
