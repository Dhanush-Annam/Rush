import { useState } from 'react';
import { Lock, Plus } from 'lucide-react';
import { ApiError, api, formatMoney } from '../api';
import type { EventSummary, UserView } from '../types';

interface Props {
  events: EventSummary[];
  user: UserView | null;
  onOpenAuth: () => void;
  onEventsChanged: () => void;
}

export function OrganizerView({ events, user, onOpenAuth, onEventsChanged }: Props) {
  const [name, setName] = useState('');
  const [venue, setVenue] = useState('');
  const [category, setCategory] = useState('WORKSHOP');
  const [organizer, setOrganizer] = useState('Community Arts Studio');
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
    <div className="stack" style={{ gap: 20 }}>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Organizer studio</h1>
          <p className="page-desc">
            Create events with custom seat grids and pricing tiers, protected by role-based access control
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
                <th>Lifecycle control</th>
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
                      style={{ height: 30, fontSize: 12, minWidth: 132 }}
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
            <div className="subtle">Generates VIP, Gold, and Silver seating rows atomically in PostgreSQL</div>
          </div>
          <span className="pill mono">{rows * cols} seats</span>
        </div>

        {!isAdmin && (
          <div className="notice warn" style={{ marginBottom: 16 }}>
            <Lock size={15} strokeWidth={1.6} />
            <span>
              Publishing requires an authenticated ADMIN token. Sign in with{' '}
              <span className="mono">organizer@rush.local</span> to unlock these controls.
            </span>
          </div>
        )}

        <form className="form-grid" onSubmit={handleCreate}>
          <div className="field">
            <label>Event name</label>
            <input
              required
              disabled={!isAdmin || busy}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Annual CTF Finals 2027"
            />
          </div>
          <div className="field">
            <label>Venue</label>
            <input
              required
              disabled={!isAdmin || busy}
              type="text"
              value={venue}
              onChange={(e) => setVenue(e.target.value)}
              placeholder="Northside Arts Studio"
            />
          </div>
          <div className="field">
            <label>Category</label>
            <select disabled={!isAdmin || busy} value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="CONCERT">Concert</option>
              <option value="FESTIVAL">Festival</option>
              <option value="SPORTS">Sports</option>
              <option value="WORKSHOP">Workshop</option>
            </select>
          </div>
          <div className="field">
            <label>Organizer</label>
            <input disabled={!isAdmin || busy} type="text" value={organizer} onChange={(e) => setOrganizer(e.target.value)} />
          </div>
          <div className="field full">
            <label>Description</label>
            <textarea
              disabled={!isAdmin || busy}
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short event summary visible on catalog cards"
            />
          </div>
          <div className="field">
            <label>Rows (1–20)</label>
            <input disabled={!isAdmin || busy} type="number" min={1} max={20} className="mono" value={rows} onChange={(e) => setRows(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>Columns (1–24)</label>
            <input disabled={!isAdmin || busy} type="number" min={1} max={24} className="mono" value={cols} onChange={(e) => setCols(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>VIP price (INR)</label>
            <input disabled={!isAdmin || busy} type="number" min={0} className="mono" value={vipPrice} onChange={(e) => setVipPrice(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>Gold price (INR)</label>
            <input disabled={!isAdmin || busy} type="number" min={0} className="mono" value={goldPrice} onChange={(e) => setGoldPrice(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>Silver price (INR)</label>
            <input disabled={!isAdmin || busy} type="number" min={0} className="mono" value={silverPrice} onChange={(e) => setSilverPrice(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>Max seats per user</label>
            <input disabled={!isAdmin || busy} type="number" min={1} max={10} className="mono" value={maxSeatsPerUser} onChange={(e) => setMaxSeatsPerUser(Number(e.target.value))} />
          </div>
          <div className="full" style={{ marginTop: 4 }}>
            <button className="btn btn-primary" type="submit" disabled={!isAdmin || busy}>
              <Plus size={15} strokeWidth={1.75} />
              Publish event
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
