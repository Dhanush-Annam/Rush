import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Lock, Printer, RefreshCw, ShieldCheck, Ticket } from 'lucide-react';
import { ApiError, api, formatTimeShort } from '../api';
import type { TicketView } from '../types';

interface Props {
  activeUserId: string;
  onOpenAuth: () => void;
  onGoToEvents: () => void;
}

export function TicketsView({ activeUserId, onOpenAuth, onGoToEvents }: Props) {
  const [lookupId, setLookupId] = useState(activeUserId);
  const [tickets, setTickets] = useState<TicketView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    setLookupId(activeUserId);
  }, [activeUserId]);

  const load = useCallback(async (uid: string) => {
    if (!uid.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const list = await api.getTickets(uid.trim());
      setTickets(list);
    } catch (err) {
      setTickets([]);
      setError(err instanceof ApiError ? err : new ApiError(0, 'ERROR', (err as Error).message));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(lookupId);
  }, [lookupId, load]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Digital tickets</h1>
          <p className="page-desc">
            Issued asynchronously by the PostgreSQL transactional outbox worker with exact-once seat uniqueness
          </p>
        </div>
        <div className="header-actions">
          <input
            type="text"
            className="mono"
            value={lookupId}
            onChange={(e) => setLookupId(e.target.value)}
            placeholder="User ID"
            aria-label="Ticket owner user ID"
            style={{ width: 200 }}
          />
          <button className="btn" onClick={() => load(lookupId)} disabled={loading}>
            <RefreshCw size={14} strokeWidth={1.6} />
            Refresh
          </button>
          {tickets.length > 0 && (
            <button className="btn btn-primary no-print" onClick={() => window.print()}>
              <Printer size={14} strokeWidth={1.6} />
              Print pass
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="notice bad" style={{ justifyContent: 'space-between' }} role="alert">
          <span>{error.displayMessage}</span>
          {(error.status === 401 || error.status === 403) && (
            <button className="btn btn-sm btn-primary" onClick={onOpenAuth}>
              <Lock size={12} strokeWidth={1.6} />
              Sign in
            </button>
          )}
        </div>
      )}

      {!error && tickets.length === 0 && !loading ? (
        <div className="panel" style={{ textAlign: 'center', padding: '48px 24px' }}>
          <Ticket size={28} strokeWidth={1.4} style={{ color: 'var(--text-3)', marginBottom: 10 }} />
          <div style={{ fontSize: 15, fontWeight: 500, marginBottom: 6 }}>
            No issued tickets for <span className="mono">{lookupId || 'this account'}</span>
          </div>
          <p className="muted" style={{ margin: '0 auto 18px', maxWidth: 420 }}>
            Hold and confirm a seat in any live event — the outbox worker automatically issues a verified digital pass.
          </p>
          <button className="btn btn-primary" onClick={onGoToEvents}>
            Browse live events
          </button>
        </div>
      ) : (
        <div className="ticket-grid">
          {tickets.map((t) => {
            const qrPayload = JSON.stringify({
              ticket: t.ticketCode,
              res: t.reservationId,
              seat: t.seatCode,
              uid: t.userId,
            });
            return (
              <div className="boarding-pass" key={t.id}>
                <div className="boarding-main">
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="pill ok">
                      <ShieldCheck size={12} strokeWidth={1.6} />
                      Confirmed
                    </span>
                    <span className="mono subtle">{t.ticketCode}</span>
                  </div>

                  <div>
                    <div style={{ fontSize: 16, fontWeight: 600, letterSpacing: '-0.015em' }}>
                      {t.eventName}
                    </div>
                    <div className="subtle" style={{ marginTop: 2 }}>
                      Issued {formatTimeShort(t.issuedAt)}
                    </div>
                  </div>

                  <div className="boarding-fields">
                    <div>
                      <div className="subtle">Seat</div>
                      <div className="mono" style={{ fontSize: 16, fontWeight: 600, color: 'var(--accent)' }}>
                        {t.seatCode}
                      </div>
                    </div>
                    <div>
                      <div className="subtle">Holder</div>
                      <div className="mono" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {t.userId}
                      </div>
                    </div>
                    <div>
                      <div className="subtle">Reservation</div>
                      <div className="mono" style={{ fontSize: 12 }}>
                        {t.reservationId.slice(0, 8)}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="boarding-stub">
                  <div className="qr-frame">
                    <QRCodeSVG value={qrPayload} size={84} level="M" />
                  </div>
                  <div className="mono subtle" style={{ fontSize: 10 }}>
                    SCAN AT GATE
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
