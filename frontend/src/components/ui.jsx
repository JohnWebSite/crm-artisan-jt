import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { loadOptions } from '../api';
import { fmtEuro, parseEuro } from '../money';

// ── Contexte applicatif : utilisateur, méta-modèle, droits ──
export const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);

// ── Messages éphémères ──
const ToastContext = createContext(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((text, kind = 'ok') => {
    const id = Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// ── Formatage ──
export function fmtDateTime(v) {
  if (!v) return '';
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return String(v);
  return `${m[3]}/${m[2]}/${m[1]}${m[4] ? ` ${m[4]}:${m[5]}` : ''}`;
}

export function fmtPhone(v) {
  const s = String(v || '');
  return /^0\d{9}$/.test(s) ? s.replace(/(\d{2})(?=\d)/g, '$1 ') : s;
}

export function fmtSize(n) {
  if (n < 1024) return `${n} o`;
  if (n < 1048576) return `${Math.round(n / 1024)} Ko`;
  return `${(n / 1048576).toFixed(1).replace('.', ',')} Mo`;
}

// ── Petits composants ──
const ICONS = {
  chart: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  users: 'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 21a7 7 0 0 1 14 0',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  team: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8 0a3 3 0 1 0 0-6M3 20a6 6 0 0 1 12 0m2-6a5 5 0 0 1 4 6',
  tag: 'M3 12V4h8l10 10-8 8zM7.5 7.5h.01',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  settings: 'M4 6h10m4 0h2M4 12h4m4 0h8M4 18h12m4 0h0M14 4v4M8 10v4M16 16v4',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm5-2l5 5',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6L6 18',
  menu: 'M4 6h16M4 12h16M4 18h16',
  back: 'M15 5l-7 7 7 7',
  download: 'M12 4v11m0 0l-4-4m4 4l4-4M5 20h14',
  filter: 'M4 5h16l-6 8v6l-4-2v-4z',
  columns: 'M4 5h16v14H4zM10 5v14M15 5v14',
  bookmark: 'M7 4h10v17l-5-4-5 4z',
  trash: 'M5 7h14M10 7V4h4v3m-7 0l1 13h8l1-13',
  calendar: 'M5 5h14v15H5zM5 10h14M9 3v4M15 3v4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  next: 'M9 5l7 7-7 7',
  euro: 'M18 6.5A7 7 0 0 0 7 12a7 7 0 0 0 11 5.5M4 10h9M4 14h9',
  box: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  check: 'M5 12l5 5 9-10',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  edit: 'M4 20h4l10-10-4-4L4 16zM13 7l4 4',
  refresh: 'M20 11a8 8 0 0 0-14.5-4M4 4v4h4M4 13a8 8 0 0 0 14.5 4M20 20v-4h-4',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  phone: 'M6 3h4l1.5 5-2.5 1.5a11 11 0 0 0 5.5 5.5L16 12.5l5 1.5v4a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z',
};
export function Icon({ name, size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name] || ''} />
    </svg>
  );
}

/**
 * Saisie d'un montant en euros ; la valeur échangée avec le reste de l'application est en centimes entiers.
 * Le texte tapé est conservé tel quel pendant la saisie (« 12, » ne doit pas redevenir « 12 »).
 */
export function MoneyInput({ value, onChange, ...rest }) {
  const show = (c) => (c == null || c === '' || !Number.isFinite(Number(c)) ? '' : fmtEuro(c, { symbol: false }).replace(/\u202f/g, ' '));
  const [text, setText] = useState(() => show(value));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setText(show(value));
    }
  }, [value]);
  return (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      className={`num ${rest.className || ''}`}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const cents = e.target.value.trim() === '' ? null : parseEuro(e.target.value);
        last.current = cents ?? e.target.value;
        onChange(last.current);
      }}
      onBlur={() => typeof last.current === 'number' && setText(show(last.current))}
    />
  );
}

export function StatusPill({ status }) {
  if (!status) return <span className="muted">—</span>;
  return (
    <span className={`pill${status.active ? '' : ' pill-off'}`} style={{ '--pill': status.color }}>
      <i />
      {status.label}
    </span>
  );
}

export function Spinner() {
  return <div className="spinner" role="status" aria-label="Chargement" />;
}

export function ErrorBox({ error }) {
  if (!error) return null;
  return <div className="alert alert-error" role="alert">{error.message || String(error)}</div>;
}

export function Modal({ title, onClose, children, footer, wide }) {
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const previous = document.activeElement;
    ref.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn-icon" onClick={onClose} aria-label="Fermer"><Icon name="x" /></button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

/** Bouton qui ouvre un petit panneau flottant ; se ferme au clic extérieur ou sur Échap. */
export function Popover({ label, icon, badge, children, align = 'left', title }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="popover" ref={ref}>
      <button type="button" className={`btn${label ? '' : ' btn-icon'}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title={title} aria-label={title}>
        {icon && <Icon name={icon} />}
        {label}
        {badge ? <span className="badge">{badge}</span> : null}
      </button>
      {open && <div className={`popover-panel popover-${align}`}>{typeof children === 'function' ? children(() => setOpen(false)) : children}</div>}
    </div>
  );
}

/** Options `[{ id, label }]` d'une entité de référence. */
/** Vocabulaire du profil métier (fiches ou stagiaires, rendez-vous ou séances…), fourni par le serveur. */
export const useTerms = () => useApp().meta.terms;

export function useOptions(entity) {
  const [options, setOptions] = useState([]);
  useEffect(() => {
    let alive = true;
    if (entity) loadOptions(entity).then((o) => alive && setOptions(o)).catch(() => alive && setOptions([]));
    return () => {
      alive = false;
    };
  }, [entity]);
  return options;
}

/** Statut par identifiant, tous axes confondus. */
export function useStatusIndex() {
  const { meta } = useApp();
  const index = {};
  for (const axis of meta.axes) for (const s of axis.statuses) index[s.id] = s;
  return index;
}

/** Affiche la valeur d'un champ en lecture (cellule de liste, détail). */
export function FieldValue({ field, row, statusIndex }) {
  const v = row[field.name];
  if (field.type === 'status') return <StatusPill status={statusIndex[v]} />;
  if (v == null || v === '') return <span className="muted">—</span>;
  switch (field.type) {
    case 'ref': {
      const label = row[`${field.name}__label`] ?? `n° ${v}`;
      if (field.ref !== 'users') return label;
      // Une personne : pastille à initiales devant le nom.
      return <span className="cell-user"><span className="avatar avatar-mini" aria-hidden="true">{String(label).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('')}</span>{label}</span>;
    }
    case 'bool':
      return v ? <span className="cell-yes">Oui</span> : <span className="muted">Non</span>;
    case 'datetime':
    case 'date': {
      const [day, time] = fmtDateTime(v).split(' ');
      return <span className="nowrap cell-date">{day}{time && <small>{time}</small>}</span>;
    }
    case 'phone':
      return <a className="nowrap cell-contact" href={`tel:${v}`} onClick={(e) => e.stopPropagation()}><Icon name="phone" size={13} />{fmtPhone(v)}</a>;
    case 'email':
      return <a className="cell-contact" href={`mailto:${v}`} onClick={(e) => e.stopPropagation()}><Icon name="mail" size={13} />{String(v)}</a>;
    case 'money':
      return <span className="nowrap num cell-money">{fmtEuro(v)}</span>;
    case 'select':
      return <span className="cell-chip">{field.options.find((o) => String(o.value) === String(v))?.label ?? v}</span>;
    case 'color':
      return <span className="swatch" style={{ background: v }} title={v} />;
    case 'json':
      return <DiffTable diff={v} />;
    default:
      return String(v);
  }
}

export function DiffTable({ diff }) {
  if (!Array.isArray(diff) || !diff.length) return <span className="muted">—</span>;
  return (
    <table className="diff">
      <tbody>
        {diff.map((d, i) => (
          <tr key={i}>
            <th>{d.label || d.field}</th>
            <td className="diff-from">{d.from ?? <span className="muted">vide</span>}</td>
            <td aria-hidden="true">→</td>
            <td>{d.to ?? <span className="muted">vide</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
