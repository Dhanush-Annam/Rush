import { useState } from 'react';
import { X } from 'lucide-react';
import { api, setStoredToken } from '../api';
import type { UserView } from '../types';

interface Props {
  onClose: () => void;
  onAuthenticated: (user: UserView) => void;
}

export function AuthModal({ onClose, onAuthenticated }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('organizer@rush.local');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('organizer123');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head" style={{ marginBottom: 14 }}>
          <div>
            <h2>{mode === 'login' ? 'Sign in to Rush' : 'Create account'}</h2>
            <div className="subtle">Salted PBKDF2-HMAC-SHA256 + signed session token</div>
          </div>
          <button className="btn btn-sm" onClick={onClose} aria-label="Close">
            <X size={14} strokeWidth={1.6} />
          </button>
        </div>

        <div className="subtabs" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
          <button
            className={`subtab ${mode === 'login' ? 'active' : ''}`}
            onClick={() => {
              setMode('login');
              setError(null);
            }}
          >
            Sign in
          </button>
          <button
            className={`subtab ${mode === 'register' ? 'active' : ''}`}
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

        {error && <div className="notice bad">{error}</div>}

        <form className="stack" onSubmit={submit}>
          {mode === 'register' && (
            <div className="field">
              <label>Full name</label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Demo Attendee"
              />
            </div>
          )}
          <div className="field">
            <label>Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
            />
          </div>
          <div className="field">
            <label>Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
            />
          </div>

          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Authenticating...' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        {mode === 'login' && (
          <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
            <div className="subtle" style={{ marginBottom: 8 }}>Quick fill demo accounts</div>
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
  );
}
