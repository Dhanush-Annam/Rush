import { useMemo, useState } from 'react';
import { Lock, Plus } from 'lucide-react';
import { ApiError, api, formatMoney } from '../api';
import type { EventSummary, UserView } from '../types';

interface Props {
  events: EventSummary[];
  user: UserView | null;
  demoUsersSeeded: boolean;
  onOpenAuth: () => void;
  onEventsChanged: () => void;
}

export function OrganizerView({ events, user, demoUsersSeeded, onOpenAuth, onEventsChanged }: Props) {
  const [name, setName] = useState('');
  const [venue, setVenue] = useState('');
  const [category, setCategory] = useState('WORKSHOP');
  const [organizer, setOrganizer] = useState('');
  const [description, setDescription] = useState('');
  const [rows, setRows] = useState(8);
  const [cols, setCols] = useState(10);
  const [maxSeatsPerUser, setMaxSeatsPerUser] = useState(2);
  const [vipPrice, setVipPrice] = useState(1500);
  const [goldPrice, setGoldPrice] = useState(800);
  const [silverPrice, setSilverPrice] = useState(400);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);

  const isAdmin = user?.role === 'ADMIN';

  // Live preview matching backend EventRepository tier cutoffs exactly.
  const previewRows = useMemo(() => {
    const safeRows = Math.min(20, Math.max(1, rows || 1));
    const safeCols = Math.min(24, Math.max(1, cols || 1));
    const vipCutoff = Math.max(1, Math.floor(safeRows / 4));
    const goldCutoff = Math.max(vipCutoff + 1, Math.floor((safeRows * 2) / 3));
    return Array.from({ length: safeRows }, (_, i) => {
      const r = i + 1;
      const tier = r <= vipCutoff ? 'vip' : r <= goldCutoff ? 'gold' : 'silver';
      return { r, tier, cols: safeCols };
    });
  }, [rows, cols]);

  const totalSeats = Math.max(1, Math.min(20, rows || 1)) * Math.max(1, Math.min(24, cols || 1));

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const created = await api.createEvent({
        name,
        venue,
        category,
        organizer,
        description,
        rows,
        cols,
        maxSeatsPerUser,
        vipPriceCents: vipPrice * 100,
        goldPriceCents: goldPrice * 100,
        silverPriceCents: silverPrice * 100,
        status: 'LIVE',
      });
      setNotice({ kind: 'ok', text: `Created "${created.name}" with ${created.totalSeats} tiered seats.` });
      setName('');
      setVenue('');
      setDescription('');
      onEventsChanged();
    } catch (err) {
      setNotice({ kind: 'bad', text: err instanceof ApiError ? err.displayMessage : (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleStatus(eventId: string, status: string) {
    setBusy(true);
    try {
      await api.updateEventStatus(eventId, status);
      setNotice({ kind: 'ok', text: `Updated event status to ${status.replace('_', ' ')}.` });
      onEventsChanged();
    } catch (err) {
      setNotice({ kind: 'bad', text: err instanceof ApiError ? err.displayMessage : (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 24 }}>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Organizer studio</h1>
          <p className="page-desc">
            Manage event lifecycles and publish tiered seating maps atomically into PostgreSQL
          </p>
        </div>
        {!isAdmin && (
          <button className="btn btn-primary" onClick={onOpenAuth}>
            <Lock size={14} strokeWidth={1.6} />
            Sign in as organizer
          </button>
        )}
      </div>

      {notice && <div className={`notice ${notice.kind}`} style={{ marginBottom: 0 }}>{notice.text}</div>}

      <div className="panel">
        <div className="panel-head">
          <div>
            <h2>Managed events</h2>
            <div className="subtle">Live inventory counts and lifecycle status controls</div>
          </div>
          <span className="pill mono">{events.length} total</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th>Category</th>
                <th>Status</th>
                <th className="num">Available / Total</th>
                <th className="num">Price band</th>
                <th>Lifecycle</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{ev.name}</div>
                    <div className="subtle">{ev.venue}</div>
                  </td>
                  <td>
                    <span className="pill">{ev.category}</span>
                  </td>
                  <td>
                    <span
                      className={`pill ${
                        ev.status === 'LIVE'
                          ? 'ok'
                          : ev.status === 'SCHEDULED'
                          ? 'warn'
                          : ev.status === 'SOLD_OUT'
                          ? 'bad'
                          : ''
                      }`}
                    >
                      {ev.status.replace('_', ' ')}
                    </span>
                  </td>
                  <td className="num mono">
                    {ev.availableSeats} / {ev.totalSeats}
                  </td>
                  <td className="num mono">
                    {formatMoney(ev.minPriceCents, ev.currency)}
                    {ev.maxPriceCents !== ev.minPriceCents
                      ? ` – ${formatMoney(ev.maxPriceCents, ev.currency)}`
                      : ''}
                  </td>
                  <td>
                    <select
                      disabled={!isAdmin || busy}
                      value={ev.status === 'SOLD_OUT' ? 'LIVE' : ev.status}
                      onChange={(e) => handleStatus(ev.id, e.target.value)}
                      style={{ height: 30, fontSize: 12, minWidth: 128 }}
                    >
                      <option value="DRAFT">DRAFT</option>
                      <option value="SCHEDULED">SCHEDULED</option>
                      <option value="LIVE">LIVE</option>
                      <option value="ENDED">ENDED</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h2>Create new event</h2>
            <div className="subtle">Generates VIP, Gold, and Silver rows atomically inside one database transaction</div>
          </div>
          <span className="pill mono">{totalSeats} seats</span>
        </div>

        {!isAdmin && (
          <div className="notice warn" style={{ marginBottom: 18 }}>
            <Lock size={15} strokeWidth={1.6} />
            <span>
              {demoUsersSeeded ? (
                <>
                  Publishing requires an authenticated ADMIN token. Sign in with{' '}
                  <span className="mono">organizer@rush.local</span> to unlock these controls.
                </>
              ) : (
                'Publishing requires an authenticated ADMIN organizer account.'
              )}
            </span>
          </div>
        )}

        <div className="organizer-form-layout">
          <form className="form-grid" onSubmit={handleCreate}>
            <div className="field">
              <label htmlFor="org-name">Event name</label>
              <input
                id="org-name"
                required
                disabled={!isAdmin || busy}
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Annual CTF Finals 2027"
              />
            </div>
            <div className="field">
              <label htmlFor="org-venue">Venue</label>
              <input
                id="org-venue"
                required
                disabled={!isAdmin || busy}
                type="text"
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder="Main Auditorium"
              />
            </div>
            <div className="field">
              <label htmlFor="org-cat">Category</label>
              <select id="org-cat" disabled={!isAdmin || busy} value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="CONCERT">Concert</option>
                <option value="FESTIVAL">Festival</option>
                <option value="SPORTS">Sports</option>
                <option value="WORKSHOP">Workshop</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="org-host">Organizer</label>
              <input
                id="org-host"
                required
                disabled={!isAdmin || busy}
                type="text"
                value={organizer}
                onChange={(e) => setOrganizer(e.target.value)}
                placeholder="Organization or host name"
              />
            </div>
            <div className="field full">
              <label htmlFor="org-desc">Description</label>
              <textarea
                id="org-desc"
                disabled={!isAdmin || busy}
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short summary displayed on the hero and catalog card"
              />
            </div>
            <div className="field">
              <label htmlFor="org-rows">Rows (1–20)</label>
              <input id="org-rows" disabled={!isAdmin || busy} type="number" min={1} max={20} className="mono" value={rows} onChange={(e) => setRows(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="org-cols">Columns (1–24)</label>
              <input id="org-cols" disabled={!isAdmin || busy} type="number" min={1} max={24} className="mono" value={cols} onChange={(e) => setCols(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="org-vip">VIP price (INR)</label>
              <input id="org-vip" disabled={!isAdmin || busy} type="number" min={0} className="mono" value={vipPrice} onChange={(e) => setVipPrice(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="org-gold">Gold price (INR)</label>
              <input id="org-gold" disabled={!isAdmin || busy} type="number" min={0} className="mono" value={goldPrice} onChange={(e) => setGoldPrice(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="org-silver">Silver price (INR)</label>
              <input id="org-silver" disabled={!isAdmin || busy} type="number" min={0} className="mono" value={silverPrice} onChange={(e) => setSilverPrice(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="org-cap">Max seats per order</label>
              <input id="org-cap" disabled={!isAdmin || busy} type="number" min={1} max={10} className="mono" value={maxSeatsPerUser} onChange={(e) => setMaxSeatsPerUser(Number(e.target.value))} />
            </div>
            <div className="full" style={{ marginTop: 4 }}>
              <button className="btn btn-primary" type="submit" disabled={!isAdmin || busy}>
                <Plus size={15} strokeWidth={1.8} />
                Publish event
              </button>
            </div>
          </form>

          {/* Live Venue Layout Preview */}
          <aside className="preview-box" aria-label="Live seating layout preview">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>Seating preview</span>
              <span className="subtle mono">{rows}×{cols}</span>
            </div>
            <div className="mini-stage" />
            <div className="mini-grid">
              {previewRows.map((row) => (
                <div className="mini-row" key={row.r}>
                  {Array.from({ length: row.cols }, (_, c) => (
                    <span className={`mini-dot ${row.tier}`} key={c} />
                  ))}
                </div>
              ))}
            </div>
            <div className="stack" style={{ gap: 6, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
              <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                <span className="legend-item"><span className="mini-dot vip" /> VIP</span>
                <span className="mono">{formatMoney(vipPrice * 100)}</span>
              </div>
              <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                <span className="legend-item"><span className="mini-dot gold" /> Gold</span>
                <span className="mono">{formatMoney(goldPrice * 100)}</span>
              </div>
              <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                <span className="legend-item"><span className="mini-dot silver" /> Silver</span>
                <span className="mono">{formatMoney(silverPrice * 100)}</span>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
