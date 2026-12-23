import { useState } from 'react';
import { Lock, Plus } from 'lucide-react';
import { api, formatMoney } from '../api';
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
      setNotice({ kind: 'bad', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleStatus(eventId: string, status: string) {
    setBusy(true);
    try {
      await api.updateEventStatus(eventId, status);
      setNotice({ kind: 'ok', text: `Updated event status to ${status}.` });
      onEventsChanged();
    } catch (err) {
      setNotice({ kind: 'bad', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Organizer studio</h1>
          <p className="page-desc">
            Create events with custom seat grids and pricing tiers — protected by RBAC (`ADMIN` role)
          </p>
        </div>
        {!isAdmin && (
          <button className="btn btn-primary" onClick={onOpenAuth}>
            <Lock size={14} strokeWidth={1.6} />
            Sign in as organizer
          </button>
        )}
      </div>

      {notice && <div className={`notice ${notice.kind}`}>{notice.text}</div>}

      <div className="booking-layout" style={{ gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1.4fr)' }}>
        <div className="panel">
          <div className="panel-head">
            <h2>Create new event</h2>
            <span className="pill mono">{rows * cols} seats</span>
          </div>
          {!isAdmin ? (
            <div className="notice warn" style={{ marginBottom: 0 }}>
              <Lock size={15} strokeWidth={1.6} />
              <span>
                Creating events requires an authenticated <strong className="mono">ADMIN</strong> token. Use the demo organizer login (<span className="mono">organizer@rush.local</span>).
              </span>
            </div>
          ) : (
            <form className="form-grid" onSubmit={handleCreate}>
              <div className="field full">
                <label>Event name</label>
                <input required type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Annual CTF Finals 2027" />
              </div>
              <div className="field full">
                <label>Venue</label>
                <input required type="text" value={venue} onChange={(e) => setVenue(e.target.value)} placeholder="Northside Arts Studio" />
              </div>
              <div className="field">
                <label>Category</label>
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="CONCERT">Concert</option>
                  <option value="FESTIVAL">Festival</option>
                  <option value="SPORTS">Sports</option>
                  <option value="WORKSHOP">Workshop</option>
                </select>
              </div>
              <div className="field">
                <label>Organizer</label>
                <input type="text" value={organizer} onChange={(e) => setOrganizer(e.target.value)} />
              </div>
              <div className="field full">
                <label>Description</label>
                <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Short event summary visible on catalog cards" />
              </div>
              <div className="field">
                <label>Rows (1–20)</label>
                <input type="number" min={1} max={20} className="mono" value={rows} onChange={(e) => setRows(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Columns (1–24)</label>
                <input type="number" min={1} max={24} className="mono" value={cols} onChange={(e) => setCols(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>VIP price (INR)</label>
                <input type="number" min={0} className="mono" value={vipPrice} onChange={(e) => setVipPrice(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Gold price (INR)</label>
                <input type="number" min={0} className="mono" value={goldPrice} onChange={(e) => setGoldPrice(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Silver price (INR)</label>
                <input type="number" min={0} className="mono" value={silverPrice} onChange={(e) => setSilverPrice(Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Max seats per user</label>
                <input type="number" min={1} max={10} className="mono" value={maxSeatsPerUser} onChange={(e) => setMaxSeatsPerUser(Number(e.target.value))} />
              </div>
              <div className="full" style={{ marginTop: 4 }}>
                <button className="btn btn-primary" type="submit" disabled={busy}>
                  <Plus size={15} strokeWidth={1.75} />
                  Publish event
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>Managed events</h2>
            <span className="pill mono">{events.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Status</th>
                  <th className="num">Capacity</th>
                  <th className="num">Price band</th>
                  <th>Control</th>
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
                      <span className={`pill ${ev.status === 'LIVE' ? 'ok' : ev.status === 'SCHEDULED' ? 'warn' : ''}`}>
                        {ev.status}
                      </span>
                    </td>
                    <td className="num mono">
                      {ev.availableSeats}/{ev.totalSeats}
                    </td>
                    <td className="num mono">
                      {formatMoney(ev.minPriceCents, ev.currency)}
                    </td>
                    <td>
                      <select
                        disabled={!isAdmin || busy}
                        value={ev.status}
                        onChange={(e) => handleStatus(ev.id, e.target.value)}
                        style={{ height: 28, fontSize: 12 }}
                      >
                        <option value="DRAFT">DRAFT</option>
                        <option value="SCHEDULED">SCHEDULED</option>
                        <option value="LIVE">LIVE</option>
                        <option value="SOLD_OUT">SOLD_OUT</option>
                        <option value="ENDED">ENDED</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
