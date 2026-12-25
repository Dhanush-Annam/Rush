import { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { ApiError, api, setStoredToken } from '../api';
import type { UserView } from '../types';

interface Props {
  demoUsersSeeded: boolean;
  onClose: () => void;
  onAuthenticated: (user: UserView) => void;
}

export function AuthModal({ demoUsersSeeded, onClose, onAuthenticated }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res =
        mode === 'login'
          ? await api.login({ email, password })
          : await api.register({ email, displayName, password });
      setStoredToken(res.token);
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.displayMessage : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="auth-modal-split"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="auth-visual">
          <img
            src="/images/concert-arena.jpg"
            alt=""
            className="auth-visual-img"
            aria-hidden="true"
          />
          <div className="auth-visual-scrim" aria-hidden="true" />
          <div className="auth-visual-content">
            <span className="pill accent" style={{ marginBottom: 10 }}>
              <ShieldCheck size={11} strokeWidth={1.7} />
              Secured box office
            </span>
            <h3
              style={{
                margin: '0 0 6px',
                fontFamily: 'var(--font-display)',
                fontSize: 22,
                fontWeight: 700,
                letterSpacing: '-0.03em',
                lineHeight: 1.15,
              }}
            >
              Front-row access, zero double bookings.
            </h3>
            <p className="muted" style={{ margin: 0, color: 'rgba(245,246,248,0.72)' }}>
              Sign in to manage verified QR tickets or unlock organizer and chaos console controls.
            </p>
          </div>
        </div>

        <div className="auth-form-pane">
          <div className="panel-head" style={{ marginBottom: 16 }}>
            <div>
              <h2 id="auth-modal-title">{mode === 'login' ? 'Sign in to Rush' : 'Create account'}</h2>
              <div className="subtle">PBKDF2-HMAC-SHA256 + signed session token</div>
            </div>
            <button className="btn btn-sm" onClick={onClose} aria-label="Close">
              <X size={14} strokeWidth={1.6} />
            </button>
          </div>

          <div className="subtabs" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
            <button
              className={`subtab ${mode === 'login' ? 'active' : ''}`}
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
            >
              Sign in
            </button>
            <button
              className={`subtab ${mode === 'register' ? 'active' : ''}`}
              type="button"
              onClick={() => {
                setMode('register');
                setEmail('');
                setPassword('');
                setError(null);
              }}
            >
              Register
            </button>
          </div>

          {error && <div className="notice bad" role="alert">{error}</div>}

          <form className="stack" onSubmit={submit}>
            {mode === 'register' && (
              <div className="field">
                <label htmlFor="auth-name">Full name</label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your full name"
                />
              </div>
            )}
            <div className="field">
              <label htmlFor="auth-email">Email</label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
              />
            </div>
            <div className="field">
              <label htmlFor="auth-password">Password</label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={mode === 'register' ? 8 : 1}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter password'}
              />
            </div>

            <button className="btn btn-primary" type="submit" disabled={busy} style={{ marginTop: 4 }}>
              {busy ? 'Authenticating...' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          {mode === 'login' && demoUsersSeeded && (
            <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
              <div className="subtle" style={{ marginBottom: 8 }}>
                Local dev sandbox accounts (disabled in prod profile)
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setEmail('organizer@rush.local');
                    setPassword('organizer123');
                  }}
                >
                  Organizer (ADMIN)
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setEmail('attendee@rush.local');
                    setPassword('rush1234');
                  }}
                >
                  Attendee (USER)
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
