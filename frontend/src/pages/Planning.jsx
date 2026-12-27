import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DateInput from '../components/DateInput';
import { api } from '../api';
import RecordForm from '../components/RecordForm';
import { ErrorBox, Icon, fmtDateTime, useApp, useOptions, useToast } from '../components/ui';

const PX_PER_MIN = 1; // 60 px par heure
const SNAP = 15; // un glisser-déposer s'aligne sur le quart d'heure
const DAY_NAMES = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

// Les dates du serveur sont des chaînes « YYYY-MM-DD HH:MM:SS » sans fuseau : on les lit et on les écrit telles quelles.
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toServer = (d) => `${ymd(d)} ${hm(d)}:00`;
function parse(s) {
  const [y, mo, d, h, mi] = s.split(/[- :T]/).map(Number);
  return new Date(y, mo - 1, d, h, mi);
}
function mondayOf(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
const addDays = (date, n) => {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
};

/** Répartit en couloirs les rendez-vous qui se chevauchent dans une même colonne. */
function layout(segments) {
  const sorted = [...segments].sort((a, b) => a.start - b.start || b.end - a.end);
  const out = [];
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    const lanes = [];
    for (const s of cluster) {
      let i = lanes.findIndex((end) => end <= s.start);
      if (i < 0) i = lanes.length;
      lanes[i] = s.end;
      s.lane = i;
    }
    for (const s of cluster) s.lanes = lanes.length;
    out.push(...cluster);
    cluster = [];
    clusterEnd = -1;
  };
  for (const s of sorted) {
    if (cluster.length && s.start >= clusterEnd) flush();
    cluster.push(s);
    clusterEnd = Math.max(clusterEnd, s.end);
  }
  if (cluster.length) flush();
  return out;
}

export default function Planning() {
  const { meta, can } = useApp();
  const toast = useToast();
  const em = meta.entities.appointments;
  const canAssign = !!em.fields.find((f) => f.name === 'assignee_id')?.canWrite;
  const people = useOptions('users');
  const statusIndex = useMemo(() => Object.fromEntries(meta.axes.flatMap((a) => a.statuses).map((s) => [s.id, s])), [meta]);

  const [mode, setMode] = useState(() => (window.innerWidth < 700 ? 'day' : 'week'));
  const [date, setDate] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  });
  const [assignee, setAssignee] = useState(''); // '' : tous ; 'none' : à affecter ; sinon id
  const [events, setEvents] = useState([]);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null); // { record } ou { defaults, defaultLabels }
  const [reloadKey, setReloadKey] = useState(0);
  const drag = useRef(null);

  const monday = useMemo(() => mondayOf(date), [date]);
  const mondayKey = ymd(monday);

  // On charge toujours la semaine entière : la vue « jour » s'en sert pour savoir quels intervenants afficher.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    const from = parse(`${mondayKey} 00:00`);
    api('/planning', { query: { from: mondayKey, to: ymd(addDays(from, 6)), assignee: mode === 'week' ? assignee : '' } })
      .then((rows) => {
        if (!alive) return;
        setEvents(rows.map((r) => ({ ...r, _s: parse(r.starts_at), _e: parse(r.ends_at) })));
        setError(null);
      })
      .catch((e) => alive && setError(e))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [mondayKey, assignee, mode, reloadKey]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  // Plage horaire affichée : 7 h – 20 h, élargie si un rendez-vous déborde.
  const [h0, h1] = useMemo(() => {
    let a = 7;
    let b = 20;
    for (const ev of events) {
      if (ymd(ev._s) !== ymd(ev._e)) return [0, 24];
      a = Math.min(a, ev._s.getHours());
      b = Math.max(b, ev._e.getHours() + (ev._e.getMinutes() ? 1 : 0));
    }
    return [a, b];
  }, [events]);

  const columns = useMemo(() => {
    if (mode === 'week') {
      return [...Array(7)].map((_, i) => {
        const day = addDays(monday, i);
        return { key: ymd(day), day, label: `${DAY_NAMES[day.getDay()]} ${day.getDate()}`, events };
      });
    }
    // Vue jour : une colonne par intervenant actif cette semaine, plus « À affecter » s'il y en a.
    const ids = [...new Set(events.map((e) => e.assignee_id).filter(Boolean))];
    const cols = people.filter((p) => ids.includes(p.id)).map((p) => ({ key: `p${p.id}`, day: date, label: p.label, personId: p.id, events: events.filter((e) => e.assignee_id === p.id) }));
    const unassigned = events.filter((e) => !e.assignee_id);
    if (unassigned.length || !cols.length) cols.push({ key: 'none', day: date, label: 'À affecter', personId: null, events: unassigned });
    return cols;
  }, [mode, monday, date, events, people]);

  function segmentsOf(col) {
    const dayStart = new Date(col.day);
    dayStart.setHours(h0, 0, 0, 0);
    const dayEnd = new Date(col.day);
    dayEnd.setHours(h1, 0, 0, 0);
    return layout(
      col.events
        .map((ev) => {
          const s = Math.max(ev._s, dayStart);
          const e = Math.min(ev._e, dayEnd);
          return e > s ? { ev, start: (s - dayStart) / 60000, end: Math.max((e - dayStart) / 60000, (s - dayStart) / 60000 + 20) } : null;
        })
        .filter(Boolean)
    );
  }

  /** Heure correspondant à une position verticale dans une colonne, alignée sur `step` minutes. */
  function timeAt(col, clientY, element, step, offsetMin = 0) {
    const y = clientY - element.getBoundingClientRect().top;
    const minutes = Math.max(0, Math.round((y / PX_PER_MIN - offsetMin) / step) * step);
    const d = new Date(col.day);
    d.setHours(h0, minutes, 0, 0);
    return d;
  }

  async function move(ev, start, personId, force) {
    const body = { starts_at: toServer(start), ends_at: toServer(new Date(start.getTime() + (ev._e - ev._s))) };
    if (personId !== undefined && canAssign && personId !== ev.assignee_id) body.assignee_id = personId;
    try {
      await api(`/e/appointments/${ev.id}`, { method: 'PATCH', body, query: force ? { force: 1 } : null });
      toast(`Rendez-vous déplacé au ${fmtDateTime(body.starts_at)}.`);
      reload();
    } catch (e) {
      if (e.status === 409 && e.data.conflicts && !force) {
        const list = e.data.conflicts.map((c) => `• ${fmtDateTime(c.starts_at)} — ${c.label}`).join('\n');
        if (window.confirm(`${e.message}\n${list}\n\nDéplacer quand même ?`)) return move(ev, start, personId, true);
      } else toast(e.message, 'error');
    }
  }

  function onDrop(e, col) {
    e.preventDefault();
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const start = timeAt(col, e.clientY, e.currentTarget, SNAP, d.offsetMin);
    if (start.getTime() === d.ev._s.getTime() && (mode === 'week' || col.personId === d.ev.assignee_id)) return;
    move(d.ev, start, mode === 'day' ? col.personId : undefined);
  }

  function createAt(e, col) {
    if (!em.can.create || e.target !== e.currentTarget) return;
    const start = timeAt(col, e.clientY, e.currentTarget, 30);
    const personId = mode === 'day' ? col.personId : assignee && assignee !== 'none' ? Number(assignee) : null;
    setForm({ defaults: { starts_at: `${ymd(start)}T${hm(start)}`, ...(personId ? { assignee_id: personId } : {}) } });
  }

  async function open(ev) {
    try {
      setForm({ record: await api(`/e/appointments/${ev.id}`) });
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  const step = mode === 'week' ? 7 : 1;
  const sunday = addDays(monday, 6);
  const title =
    mode === 'day'
      ? `${DAY_NAMES[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`
      : `${monday.getDate()}${monday.getMonth() !== sunday.getMonth() ? ' ' + MONTHS[monday.getMonth()] : ''} – ${sunday.getDate()} ${MONTHS[sunday.getMonth()]} ${sunday.getFullYear()}`;
  const now = new Date();
  const todayKey = ymd(now);
  const nowTop = ((now.getHours() - h0) * 60 + now.getMinutes()) * PX_PER_MIN;
  const hours = [...Array(h1 - h0)].map((_, i) => h0 + i);

  if (!can('appointments.read')) return <div className="page"><p>Votre rôle ne donne pas accès au planning.</p></div>;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Planning</h1>
        <span className="spacer" />
        {em.can.create && <button type="button" className="btn btn-primary" onClick={() => setForm({ defaults: {} })}><Icon name="plus" size={16} /> {meta.terms.newAppointment}</button>}
      </header>

      <section className="card planning">
        <div className="toolbar">
          <button type="button" className="btn btn-icon" aria-label="Période précédente" onClick={() => setDate(addDays(date, -step))}><Icon name="back" /></button>
          <button type="button" className="btn" onClick={() => { const d = new Date(); d.setHours(0, 0, 0, 0); setDate(d); }}>Aujourd’hui</button>
          <button type="button" className="btn btn-icon" aria-label="Période suivante" onClick={() => setDate(addDays(date, step))}><Icon name="next" /></button>
          <DateInput required aria-label="Aller à une date" value={ymd(date)} onChange={(v) => v && setDate(parse(`${v} 00:00`))} />
          <strong className="planning-title">{title}</strong>
          <span className="spacer" />
          {mode === 'week' && (
            <select aria-label={meta.terms.assignee} value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">{meta.terms.allAssignees}</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              <option value="none">À affecter</option>
            </select>
          )}
          <div className="segmented" role="group" aria-label="Affichage">
            <button type="button" className={mode === 'week' ? 'on' : ''} aria-pressed={mode === 'week'} onClick={() => setMode('week')}>Semaine</button>
            <button type="button" className={mode === 'day' ? 'on' : ''} aria-pressed={mode === 'day'} onClick={() => setMode('day')}>{meta.terms.dayByAssignee}</button>
          </div>
        </div>
        <ErrorBox error={error} />

        <div className="cal-scroll" aria-busy={loading}>
          <div className="cal" style={{ gridTemplateColumns: `3.2rem repeat(${columns.length}, minmax(${mode === 'week' ? 118 : 170}px, 1fr))` }}>
            <div className="cal-corner" />
            {columns.map((col) => (
              <div key={col.key} className={`cal-head${mode === 'week' && col.key === todayKey ? ' cal-today' : ''}`}>
                {mode === 'week' ? <button type="button" className="link" onClick={() => { setDate(col.day); setMode('day'); }}>{col.label}</button> : col.label}
              </div>
            ))}

            <div className="cal-hours" style={{ height: hours.length * 60 * PX_PER_MIN }}>
              {hours.map((h) => <span key={h} style={{ top: (h - h0) * 60 * PX_PER_MIN }}>{pad(h)}:00</span>)}
            </div>
            {columns.map((col) => (
              <div
                key={col.key}
                className={`cal-col${em.can.create ? ' cal-col-create' : ''}`}
                style={{ height: hours.length * 60 * PX_PER_MIN, backgroundSize: `100% ${60 * PX_PER_MIN}px` }}
                onClick={(e) => createAt(e, col)}
                onDragOver={(e) => drag.current && e.preventDefault()}
                onDrop={(e) => onDrop(e, col)}
              >
                {ymd(col.day) === todayKey && nowTop >= 0 && nowTop <= hours.length * 60 * PX_PER_MIN && <div className="cal-now" style={{ top: nowTop }} />}
                {segmentsOf(col).map(({ ev, start, end, lane, lanes }) => {
                  const status = statusIndex[ev.status_rdv_id];
                  return (
                    <button
                      key={ev.id}
                      type="button"
                      className={`cal-ev cal-ev-${ev.status_code || 'none'}`}
                      style={{ top: start * PX_PER_MIN, height: (end - start) * PX_PER_MIN - 2, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)`, '--ev': ev.type_color || '#64748b' }}
                      draggable={em.can.update}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', String(ev.id));
                        e.dataTransfer.effectAllowed = 'move';
                        drag.current = { ev, offsetMin: (e.clientY - e.currentTarget.getBoundingClientRect().top) / PX_PER_MIN };
                      }}
                      onDragEnd={() => { drag.current = null; }}
                      onClick={(e) => { e.stopPropagation(); open(ev); }}
                      title={`${hm(ev._s)}–${hm(ev._e)} · ${ev.type_label} · ${ev.contact_label}${ev.city ? ` · ${ev.city}` : ''}${ev.assignee_label ? ` · ${ev.assignee_label}` : ' · à affecter'}${status ? ` · ${status.label}` : ''}`}
                    >
                      <span className="cal-ev-time">{hm(ev._s)}–{hm(ev._e)}</span>
                      <span className="cal-ev-name">{ev.contact_label}</span>
                      <span className="cal-ev-sub">{ev.type_label}{ev.city ? ` · ${ev.city}` : ''}</span>
                      {mode === 'week' && !assignee && <span className="cal-ev-sub">{ev.assignee_label || 'À affecter'}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <p className="muted small planning-help">
          {em.can.create ? 'Cliquez dans un créneau libre pour créer un rendez-vous. ' : ''}
          {em.can.update ? 'Glissez un rendez-vous pour le déplacer' + (mode === 'day' && canAssign ? ' ou le confier à un autre intervenant.' : '.') : ''}
          {' '}Hachuré : à confirmer. Barré : annulé.
        </p>
      </section>

      {form && (
        <RecordForm
          entity="appointments"
          record={form.record}
          defaults={form.defaults}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); reload(); }}
        />
      )}
    </div>
  );
}
