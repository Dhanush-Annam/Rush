import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { ApiError, api } from '../api';
import type { UserView } from '../types';

interface Props {
  demoUsersSeeded: boolean;
  currentUser: UserView | null;
  onClose: () => void;
  onAuthenticated: (user: UserView) => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function AuthModal({ demoUsersSeeded, currentUser, onClose, onAuthenticated }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    returnFocusRef.current = document.activeElement as HTMLElement | null;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key === 'Tab' && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      returnFocusRef.current?.focus();
    };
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
        ref={modalRef}
        className="auth-modal-split"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        data-testid="auth-modal"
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
            <h3 className="auth-visual-title">
              Your tickets, ready at the door
            </h3>
            <p className="auth-visual-desc">
              Reserve seats, keep track of your passes, and manage event access from one place.
            </p>
          </div>
        </div>

        <div className="auth-form-pane">
          <div className="panel-head" style={{ marginBottom: 16 }}>
            <div>
              <h2 id="auth-modal-title">{mode === 'login' ? 'Sign in to Rush' : 'Create account'}</h2>
              <div className="subtle">
                {mode === 'login'
                  ? 'Access your reservations and digital tickets'
                  : 'Get started in seconds with a free demo account'}
              </div>
            </div>
            <button className="btn btn-sm" onClick={onClose} aria-label="Close dialog">
              <X size={16} strokeWidth={1.5} />
            </button>
          </div>

          {currentUser && (
            <div className="notice" style={{ fontSize: 12, marginBottom: 12 }} role="status">
              Signed in as <strong className="mono">{currentUser.email}</strong>. Submitting below switches accounts.
            </div>
          )}

          <div
            className="subtabs"
            role="tablist"
            aria-label="Authentication mode"
            style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}
          >
            <button
              className={`subtab ${mode === 'login' ? 'active' : ''}`}
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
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
              role="tab"
              aria-selected={mode === 'register'}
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
                  autoFocus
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
                autoFocus={mode === 'login'}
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

            <button className="btn btn-primary" type="submit" disabled={busy} style={{ marginTop: 4, minHeight: 42 }}>
              {busy ? 'Signing in…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          {mode === 'login' && demoUsersSeeded && (
            <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
              <div className="subtle" style={{ marginBottom: 8 }}>
                Local demo accounts (disabled in production)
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
                  Organizer (admin)
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setEmail('attendee@rush.local');
                    setPassword('rush1234');
                  }}
                >
                  Attendee (user)
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
