import type { AppView } from '../types';

interface Props {
  mode: 'box-office' | 'console';
  isAdmin?: boolean;
  onNavigate: (view: AppView) => void;
}

export function Footer({ mode, isAdmin = false, onNavigate }: Props) {
  if (mode === 'console') {
    return (
      <footer className="site-footer console-footer">
        <div className="container console-footer-inner">
          <span className="mono">Rush Engineering Console · Admin-gated workbench</span>
          <div className="row" style={{ gap: 16 }}>
            <button className="footer-link" onClick={() => onNavigate('architecture')}>
              Architecture case study
            </button>
            <button className="footer-link" onClick={() => onNavigate('events')}>
              Return to Box office
            </button>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <div className="footer-brand-row">
              <div className="brand-mark" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 1 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 1 0 0-4V8Z"
                    fill="currentColor"
                  />
                  <line x1="15" y1="6.5" x2="15" y2="17.5" stroke="#1a1205" strokeWidth="1.8" strokeDasharray="2 2" />
                </svg>
              </div>
              <span className="brand-name">Rush</span>
            </div>
            <p className="footer-tagline">
              Discover live events, hold your exact seat, and carry a scannable digital pass ready for the door.
            </p>
          </div>

          <div>
            <h3 className="footer-heading">Tickets</h3>
            <ul className="footer-links">
              <li><button className="footer-link" onClick={() => onNavigate('events')}>Upcoming events</button></li>
              <li><button className="footer-link" onClick={() => onNavigate('tickets')}>My tickets</button></li>
            </ul>
          </div>

          <div>
            <h3 className="footer-heading">Behind Rush</h3>
            <ul className="footer-links">
              <li><button className="footer-link" onClick={() => onNavigate('architecture')}>How Rush works</button></li>
              {isAdmin && (
                <li><button className="footer-link" onClick={() => onNavigate('chaos')}>Admin console</button></li>
              )}
            </ul>
          </div>
        </div>

        <div className="footer-bottom">
          <span>Rush — Interactive event ticketing demo · Simulated checkout only, no real payments or charges.</span>
          <button className="footer-link" onClick={() => onNavigate('architecture')}>
            Read engineering case study
          </button>
        </div>
      </div>
    </footer>
  );
}
