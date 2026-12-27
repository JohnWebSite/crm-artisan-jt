// Champ de date (ou date et heure) avec calendrier maison, à la place du sélecteur du navigateur.
// La valeur échangée garde le format natif : « AAAA-MM-JJ », ou « AAAA-MM-JJTHH:MM » avec `withTime`.
// On peut aussi taper la date : 17/09/2026, 17092026, 17/9/26, et « 14:30 » ou « 14h30 » pour l'heure.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ui';

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const DAYS = [['l', 'lundi'], ['ma', 'mardi'], ['me', 'mercredi'], ['j', 'jeudi'], ['v', 'vendredi'], ['s', 'samedi'], ['d', 'dimanche']];
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toDate = (day) => new Date(`${day}T12:00:00`);
const today = () => iso(new Date());
const addDays = (day, n) => { const d = toDate(day); d.setDate(d.getDate() + n); return iso(d); };
const addMonths = (day, n) => { const d = toDate(day); const target = d.getMonth() + n; d.setMonth(target); if (((target % 12) + 12) % 12 !== d.getMonth()) d.setDate(0); return iso(d); };
const dayOf = (value) => (/^\d{4}-\d{2}-\d{2}/.test(value || '') ? String(value).slice(0, 10) : '');
const timeOf = (value) => (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value || '') ? String(value).slice(11, 16) : '');
const show = (value, withTime) => {
  const d = dayOf(value);
  if (!d) return '';
  const fr = d.split('-').reverse().join('/');
  return withTime && timeOf(value) ? `${fr} ${timeOf(value)}` : fr;
};

/** Texte tapé → valeur, `''` si vide, `null` si incompréhensible. */
function parseText(text, withTime, fallbackTime) {
  const t = text.trim();
  if (!t) return '';
  const m = t.match(/^(\d{1,2})[/.\- ]?(\d{1,2})[/.\- ]?(\d{4}|\d{2})(?:[ T,à]+(\d{1,2})\s?[:hH]\s?(\d{2})?)?$/);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3].length === 2 ? `20${m[3]}` : m[3])];
  const date = new Date(y, mo - 1, d, 12);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  if (!withTime) return iso(date);
  const [h, mi] = m[4] != null ? [Number(m[4]), Number(m[5] || 0)] : fallbackTime.split(':').map(Number);
  if (h > 23 || mi > 59) return null;
  return `${iso(date)}T${pad(h)}:${pad(mi)}`;
}

export default function DateInput({ value, onChange, withTime = false, min, max, disabled, required, className = '', placeholder, ...rest }) {
  const day = dayOf(value);
  const time = timeOf(value);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => show(value, withTime));
  const [cursor, setCursor] = useState(day || today()); // jour qui porte le focus dans la grille
  const [months, setMonths] = useState(false);          // grille des 12 mois à la place des jours
  const [pos, setPos] = useState(null);
  const wrap = useRef(null);
  const pop = useRef(null);
  const moveFocus = useRef(false);
  const minDay = dayOf(min);
  const maxDay = dayOf(max);
  const outside = (d) => (minDay && d < minDay) || (maxDay && d > maxDay);

  useEffect(() => setText(show(value, withTime)), [value, withTime]);

  const place = useCallback(() => {
    if (!wrap.current || !pop.current) return;
    const r = wrap.current.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = pop.current;
    const below = r.bottom + 8 + h <= window.innerHeight - 8 || r.top - 8 - h < 8;
    setPos({ top: below ? r.bottom + 8 : r.top - 8 - h, left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), above: !below });
  }, []);
  useLayoutEffect(() => { if (open) place(); }, [open, months, cursor, place]);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!wrap.current?.contains(e.target) && !pop.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open, place]);
  useEffect(() => {
    if (open && moveFocus.current) { moveFocus.current = false; pop.current?.querySelector(`[data-day="${cursor}"]`)?.focus(); }
  }, [open, cursor]);

  const emit = (d, t) => onChange(d ? (withTime ? `${d}T${t || time || '09:00'}` : d) : '');
  function openAt() {
    if (disabled) return;
    setCursor(day || (minDay && today() < minDay ? minDay : maxDay && today() > maxDay ? maxDay : today()));
    setMonths(false);
    setOpen(true);
  }
  function commitText() {
    const parsed = parseText(text, withTime, time || '09:00');
    if (parsed === null || (parsed && outside(dayOf(parsed))) || (parsed === '' && required)) setText(show(value, withTime));
    else if (parsed !== (withTime && value ? String(value).replace(' ', 'T').slice(0, 16) : value || '')) onChange(parsed);
  }
  function pick(d) {
    if (outside(d)) return;
    emit(d);
    setCursor(d);
    if (!withTime) { setOpen(false); wrap.current?.querySelector('input')?.focus(); }
  }
  function gridKey(e) {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    let next = null;
    if (step) next = addDays(cursor, step);
    else if (e.key === 'PageUp') next = addMonths(cursor, -1);
    else if (e.key === 'PageDown') next = addMonths(cursor, 1);
    else if (e.key === 'Escape') { setOpen(false); wrap.current?.querySelector('input')?.focus(); e.stopPropagation(); return; }
    if (!next) return;
    e.preventDefault();
    moveFocus.current = true;
    setCursor(next);
  }

  const view = toDate(cursor);
  const first = new Date(view.getFullYear(), view.getMonth(), 1, 12);
  const cells = Array.from({ length: 42 }, (_, i) => new Date(view.getFullYear(), view.getMonth(), 1 - ((first.getDay() + 6) % 7) + i, 12));
  const now = today();
  const shortcuts = [['Aujourd’hui', now], ['Demain', addDays(now, 1)], ['Dans 7 jours', addDays(now, 7)]].filter(([, d]) => !outside(d));

  return (
    <span className={`date-input ${className}`} ref={wrap}>
      <input {...rest} type="text" inputMode="numeric" autoComplete="off" disabled={disabled} required={required} value={text}
        placeholder={placeholder || (withTime ? 'jj/mm/aaaa hh:mm' : 'jj/mm/aaaa')}
        onChange={(e) => setText(e.target.value)} onFocus={openAt} onClick={openAt} onBlur={(e) => { commitText(); if (!pop.current?.contains(e.relatedTarget)) setOpen(false); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && open) { e.preventDefault(); commitText(); setOpen(false); }
          else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) openAt(); setTimeout(() => pop.current?.querySelector('.dp-day[tabindex="0"]')?.focus(), 0); }
        }} />
      <button type="button" className="date-input-btn" tabIndex={-1} disabled={disabled} aria-label="Ouvrir le calendrier" onClick={() => (open ? setOpen(false) : openAt())}><Icon name="calendar" size={16} /></button>
      {open && createPortal(
        <div className={`dp-pop${pos?.above ? ' dp-pop-above' : ''}`} ref={pop} role="dialog" aria-label="Choisir une date" style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}
          onMouseDown={(e) => { if (e.target.tagName !== 'SELECT') e.preventDefault(); }} onKeyDown={gridKey}>
          <div className="dp-pop-head">
            <button type="button" className="dp-nav" aria-label="Année précédente" onClick={() => setCursor(addMonths(cursor, -12))}>«</button>
            <button type="button" className="dp-nav" aria-label="Mois précédent" onClick={() => setCursor(addMonths(cursor, -1))}>‹</button>
            <button type="button" className="dp-title" aria-expanded={months} onClick={() => setMonths((m) => !m)}>{MONTHS[view.getMonth()]} {view.getFullYear()}</button>
            <button type="button" className="dp-nav" aria-label="Mois suivant" onClick={() => setCursor(addMonths(cursor, 1))}>›</button>
            <button type="button" className="dp-nav" aria-label="Année suivante" onClick={() => setCursor(addMonths(cursor, 12))}>»</button>
          </div>
          {months ? (
            <div className="dp-months">
              {MONTHS.map((name, i) => (
                <button key={name} type="button" className={`dp-month${i === view.getMonth() ? ' dp-on' : ''}`}
                  onClick={() => { setCursor(addMonths(cursor, i - view.getMonth())); setMonths(false); }}>{name}</button>
              ))}
            </div>
          ) : (
            <div className="dp-grid" role="grid">
              {DAYS.map(([short, long]) => <span key={long} className="dp-dow" title={long}>{short}</span>)}
              {cells.map((c) => {
                const d = iso(c);
                const cls = ['dp-day', c.getMonth() !== view.getMonth() && 'dp-out', d === now && 'dp-now', d === day && 'dp-on', (c.getDay() === 0 || c.getDay() === 6) && 'dp-we'].filter(Boolean).join(' ');
                return (
                  <button key={d} type="button" className={cls} data-day={d} disabled={outside(d)} tabIndex={d === cursor ? 0 : -1}
                    aria-label={c.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} aria-pressed={d === day} onClick={() => pick(d)}>{c.getDate()}</button>
                );
              })}
            </div>
          )}
          {withTime && (
            <div className="dp-time">
              <Icon name="clock" size={15} />
              <span>Heure</span>
              <select aria-label="Heures" value={(time || '09:00').slice(0, 2)} onChange={(e) => emit(day || cursor, `${e.target.value}:${(time || '09:00').slice(3, 5)}`)}>
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={pad(h)}>{pad(h)}</option>)}
              </select>
              <b>:</b>
              <select aria-label="Minutes" value={(time || '09:00').slice(3, 5)} onChange={(e) => emit(day || cursor, `${(time || '09:00').slice(0, 2)}:${e.target.value}`)}>
                {[...new Set([...Array.from({ length: 12 }, (_, i) => pad(i * 5)), (time || '09:00').slice(3, 5)])].sort().map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
          )}
          <div className="dp-foot">
            {shortcuts.map(([label, d]) => <button key={label} type="button" className="dp-chip" onClick={() => pick(d)}>{label}</button>)}
            <span className="spacer" />
            {!required && value ? <button type="button" className="dp-link" onClick={() => { onChange(''); setOpen(false); }}>Effacer</button> : null}
            {withTime && <button type="button" className="dp-ok" onClick={() => setOpen(false)}>OK</button>}
          </div>
        </div>,
        document.body
      )}
    </span>
  );
}
