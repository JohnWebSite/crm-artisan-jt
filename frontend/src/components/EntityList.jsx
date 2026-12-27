import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import DateInput from './DateInput';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, buildQuery } from '../api';
import RecordForm from './RecordForm';
import { createPortal } from 'react-dom';
import { ErrorBox, FieldValue, Icon, Modal, MoneyInput, Popover, Spinner, fmtDateTime, useApp, useOptions, useStatusIndex, useToast } from './ui';
import { fmtEuro } from '../money';

const OP_LABELS = {
  contains: 'contient', ncontains: 'ne contient pas', eq: 'est égal à', ne: 'est différent de', starts: 'commence par', ends: 'finit par',
  gt: 'après / plus de', gte: 'à partir de', lt: 'avant / moins de', lte: 'jusqu’à', between: 'entre', in: 'est parmi', nin: 'n’est pas parmi',
  empty: 'est vide', notempty: 'n’est pas vide',
};
const NO_VALUE = new Set(['empty', 'notempty']);

/** Un filtre n'est envoyé au serveur que s'il est entièrement renseigné. */
function isComplete(f) {
  if (!f.field || !f.op) return false;
  if (NO_VALUE.has(f.op)) return true;
  if (f.op === 'between') return Array.isArray(f.value) && f.value[0] && f.value[1];
  if (Array.isArray(f.value)) return f.value.length > 0;
  return f.value !== '' && f.value != null;
}

const TEXT_OPS = new Set(['contains']);

/** Opérateur utilisé par le filtre rapide d'une colonne (null : colonne non filtrable ainsi). */
function quickOp(field) {
  if (!field.ops.length) return null;
  if (field.ops.some((o) => TEXT_OPS.has(o))) return 'contains';
  if (field.ops.includes('in')) return 'in';
  if (field.ops.includes('eq')) return 'eq';
  return null;
}

/** Liste à choix multiples d'un filtre de colonne ; le panneau est hors du tableau pour ne pas être rogné. */
function ColumnMulti({ label, choices, value, onChange }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const [search, setSearch] = useState('');
  const btn = useRef(null);
  const pop = useRef(null);
  const has = (v) => value.some((x) => String(x) === String(v));
  const picked = choices.filter((c) => has(c.value));

  const place = () => {
    if (!btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const w = Math.max(r.width, 208);
    const next = { top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), minWidth: w };
    setPos((p) => (p && p.top === next.top && p.left === next.left && p.minWidth === next.minWidth ? p : next));
  };
  // Replacé à chaque rendu : l'apparition de la barre « Filtre en cours » décale le tableau.
  useLayoutEffect(() => { if (open) place(); });
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => !btn.current?.contains(e.target) && !pop.current?.contains(e.target) && setOpen(false);
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    const onScroll = (e) => !pop.current?.contains(e.target) && place();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  const toggle = (v) => onChange(has(v) ? value.filter((x) => String(x) !== String(v)) : [...value, v]);
  const needle = search.trim().toLowerCase();
  const shown = needle ? choices.filter((c) => String(c.label).toLowerCase().includes(needle)) : choices;
  return (
    <span className={`colf${picked.length ? ' colf-on' : ''}`}>
      <button type="button" className="colf-multi" ref={btn} aria-label={label} aria-haspopup="listbox" aria-expanded={open} onClick={() => { setSearch(''); setOpen((o) => !o); }}>
        <span className="colf-multi-text">{picked.length === 0 ? '-' : picked.length === 1 ? picked[0].label : picked.map((c) => c.label).join(', ')}</span>
        {picked.length > 1 && <span className="colf-multi-count">{picked.length}</span>}
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
      </button>
      {open && createPortal(
        <div className="cm-pop" ref={pop} role="listbox" aria-multiselectable="true" aria-label={label} style={pos || { visibility: 'hidden', top: 0, left: 0 }}>
          {choices.length > 8 && <input type="text" className="cm-search" placeholder="Rechercher…" aria-label="Rechercher une valeur" autoFocus value={search} onChange={(e) => setSearch(e.target.value)} />}
          <div className="cm-list">
            {shown.map((c) => (
              <label key={c.value} className={`cm-opt${has(c.value) ? ' cm-on' : ''}`} role="option" aria-selected={has(c.value)}>
                <input type="checkbox" checked={has(c.value)} onChange={() => toggle(c.value)} />
                {c.color && <span className="cm-dot" style={{ background: c.color }} />}
                <span>{c.label}</span>
              </label>
            ))}
            {!shown.length && <div className="cm-empty">Aucune valeur</div>}
          </div>
          <div className="cm-foot">
            <button type="button" className="btn btn-small" disabled={!picked.length} onClick={() => onChange([])}>Effacer</button>
            <button type="button" className="btn btn-small btn-primary" onClick={() => setOpen(false)}>OK</button>
          </div>
        </div>,
        document.body,
      )}
    </span>
  );
}

/**
 * Filtre rapide sous l'en-tête d'une colonne : texte, liste, oui/non, date ou montant selon le type.
 * La frappe est temporisée ; la croix efface le filtre de cette colonne.
 */
function ColumnFilter({ field, value, onChange, axes }) {
  const op = quickOp(field);
  const refOptions = useOptions(op === 'in' && field.type === 'ref' ? field.ref : null);
  const current = op === 'in' ? (Array.isArray(value) ? value[0] ?? '' : '') : value ?? '';
  const [draft, setDraft] = useState(current);
  const timer = useRef(null);
  useEffect(() => { setDraft(current); }, [current]);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!op) return null;
  const label = `Filtrer la colonne ${field.label}`;
  const clear = current !== '' && current != null && (
    <button type="button" className="colf-clear" aria-label={`Effacer le filtre ${field.label}`} title="Effacer" onClick={() => { clearTimeout(timer.current); setDraft(''); onChange(op, ''); }}>×</button>
  );

  if (op === 'in') {
    let choices = [];
    if (field.type === 'status') choices = (axes.find((a) => a.code === field.axis)?.statuses || []).map((s) => ({ value: s.id, label: s.label, color: s.color }));
    else if (field.type === 'select') choices = field.options;
    else choices = refOptions.map((o) => ({ value: o.id, label: o.label }));
    return <ColumnMulti label={label} choices={choices} value={Array.isArray(value) ? value : []} onChange={(list) => onChange('in', list)} />;
  }
  if (field.type === 'bool') {
    return (
      <span className={`colf${current !== '' ? ' colf-on' : ''}`}>
        <select aria-label={label} value={String(current)} onChange={(e) => onChange('eq', e.target.value)}>
          <option value="">-</option><option value="1">Oui</option><option value="0">Non</option>
        </select>
      </span>
    );
  }
  if (field.type === 'date' || field.type === 'datetime') {
    return <span className={`colf colf-date${current ? ' colf-on' : ''}`}><DateInput aria-label={label} placeholder="Date" value={current} onChange={(d) => onChange('eq', d)} /></span>;
  }
  if (field.type === 'money') {
    return <span className={`colf${current !== '' ? ' colf-on' : ''}`}><MoneyInput aria-label={label} value={current === '' ? null : current} onChange={(c) => onChange('eq', typeof c === 'number' ? c : '')} />{clear}</span>;
  }
  const numeric = op === 'eq';
  return (
    <span className={`colf${current !== '' ? ' colf-on' : ''}`}>
      <input type="text" inputMode={numeric ? 'numeric' : undefined} aria-label={label} value={draft}
        onChange={(e) => {
          const v = numeric ? e.target.value.replace(/[^\d-]/g, '') : e.target.value;
          setDraft(v);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => onChange(op, v.trim()), 350);
        }} />
      {(draft !== '' || current !== '') && clear}
    </span>
  );
}

/** Valeur d'un filtre en clair, pour le rappel « Filtre en cours ». */
function FilterText({ field, filter, axes }) {
  const refOptions = useOptions(field.type === 'ref' && Array.isArray(filter.value) ? field.ref : null);
  const one = (v) => {
    if (field.type === 'status') return axes.find((a) => a.code === field.axis)?.statuses.find((s) => String(s.id) === String(v))?.label ?? v;
    if (field.type === 'select') return field.options.find((o) => String(o.value) === String(v))?.label ?? v;
    if (field.type === 'ref') return refOptions.find((o) => String(o.id) === String(v))?.label ?? `n° ${v}`;
    if (field.type === 'bool') return Number(v) ? 'Oui' : 'Non';
    if (field.type === 'money') return fmtEuro(Number(v));
    if (field.type === 'date' || field.type === 'datetime') return fmtDateTime(v);
    return String(v);
  };
  if (NO_VALUE.has(filter.op)) return null;
  return <span className="fchip fchip-value">{(Array.isArray(filter.value) ? filter.value : [filter.value]).map(one).join(filter.op === 'between' ? ' et ' : ', ')}</span>;
}

function loadState(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch {
    return {};
  }
}

function FilterValue({ field, filter, onChange, axes }) {
  const refOptions = useOptions(field.type === 'ref' ? field.ref : null);
  if (NO_VALUE.has(filter.op)) return null;
  const inputType = field.type === 'int' ? 'number' : field.type === 'date' || field.type === 'datetime' ? 'date' : 'text';
  if (field.type === 'money') {
    // Saisie en euros, filtre envoyé en centimes.
    if (filter.op === 'between') {
      const v = Array.isArray(filter.value) ? filter.value : ['', ''];
      return (
        <span className="filter-between">
          <MoneyInput aria-label="De" value={v[0]} onChange={(c) => onChange([c ?? '', v[1]])} />
          <span>et</span>
          <MoneyInput aria-label="À" value={v[1]} onChange={(c) => onChange([v[0], c ?? ''])} />
        </span>
      );
    }
    return <MoneyInput aria-label="Montant en euros" value={filter.value} onChange={(c) => onChange(typeof c === 'number' ? c : '')} />;
  }
  if (filter.op === 'between') {
    const v = Array.isArray(filter.value) ? filter.value : ['', ''];
    return (
      <span className="filter-between">
        {inputType === 'date' ? <DateInput aria-label="De" value={v[0]} onChange={(d) => onChange([d, v[1]])} /> : <input type={inputType} aria-label="De" value={v[0]} onChange={(e) => onChange([e.target.value, v[1]])} />}
        <span>et</span>
        {inputType === 'date' ? <DateInput aria-label="À" value={v[1]} onChange={(d) => onChange([v[0], d])} /> : <input type={inputType} aria-label="À" value={v[1]} onChange={(e) => onChange([v[0], e.target.value])} />}
      </span>
    );
  }
  if (field.type === 'bool') {
    return (
      <select aria-label="Valeur" value={filter.value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choisir…</option>
        <option value="1">Oui</option>
        <option value="0">Non</option>
      </select>
    );
  }
  if (filter.op === 'in' || filter.op === 'nin') {
    let choices = [];
    if (field.type === 'status') choices = (axes.find((a) => a.code === field.axis)?.statuses || []).map((s) => ({ value: s.id, label: s.label }));
    else if (field.type === 'select') choices = field.options;
    else choices = refOptions.map((o) => ({ value: o.id, label: o.label }));
    const selected = Array.isArray(filter.value) ? filter.value : [];
    const toggle = (val) => onChange(selected.includes(val) ? selected.filter((x) => x !== val) : [...selected, val]);
    return (
      <span className="chips" role="group" aria-label="Valeurs">
        {choices.map((c) => (
          <button type="button" key={c.value} className={`chip${selected.includes(c.value) ? ' chip-on' : ''}`} aria-pressed={selected.includes(c.value)} onClick={() => toggle(c.value)}>
            {c.label}
          </button>
        ))}
      </span>
    );
  }
  if (inputType === 'date') return <DateInput aria-label="Valeur" value={filter.value ?? ''} onChange={onChange} />;
  return <input type={inputType} aria-label="Valeur" value={filter.value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}

/**
 * Liste générique : recherche, filtres, tri, pagination, colonnes au choix, vues enregistrées,
 * export, création et modification. Tout vient du méta-modèle de l'entité.
 */
// Colonnes qui désignent une personne : une pastille à initiales, de couleur stable par ligne, précède le nom.
const PERSON_FIELDS = new Set(['last_name', 'name']);
const initialsOf = (row, field) => (field === 'last_name'
  ? `${String(row.first_name || '').charAt(0)}${String(row.last_name || '').charAt(0)}`
  : String(row[field]).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('')).toUpperCase();

export default function EntityList({ entity, onChanged, newAction }) {
  const { meta } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const em = meta.entities[entity];
  const statusIndex = useStatusIndex();
  const storageKey = `crm.list.${entity}`;
  const filterable = useMemo(() => em.fields.filter((f) => f.ops.length), [em]);
  const defaultColumns = useMemo(() => em.fields.filter((f) => f.list).map((f) => f.name), [em]);

  const [state, setState] = useState(() => {
    const s = loadState(storageKey);
    return {
      columns: Array.isArray(s.columns) && s.columns.length ? s.columns : defaultColumns,
      pageSize: s.pageSize || 25,
      sort: s.sort || null,
      dir: s.dir || 'desc',
      filters: Array.isArray(s.filters) ? s.filters : [],
      q: '',
    };
  });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showFilters, setShowFilters] = useState(false);
  const [editing, setEditing] = useState(undefined); // undefined : fermé ; null : création ; objet : modification
  const [viewing, setViewing] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [views, setViews] = useState([]);
  const [reloadKey, setReloadKey] = useState(0);

  const update = useCallback((patch) => {
    setState((s) => ({ ...s, ...patch }));
    setPage(1);
    setSelected(new Set());
  }, []);

  // Recherche globale (?q=) et filtre transmis par le tableau de bord (?f=).
  useEffect(() => {
    const q = searchParams.get('q');
    const f = searchParams.get('f');
    if (q == null && f == null) return;
    const patch = {};
    if (q != null) patch.q = q;
    if (f != null) {
      try {
        patch.filters = JSON.parse(f);
        setShowFilters(true);
      } catch { /* filtre illisible : ignoré */ }
    }
    update(patch);
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, update]);

  useEffect(() => {
    const { q, ...persisted } = state; // la recherche n'est pas mémorisée d'une visite à l'autre
    localStorage.setItem(storageKey, JSON.stringify(persisted));
  }, [state, storageKey]);

  const activeFilters = useMemo(() => state.filters.filter(isComplete).map(({ field, op, value }) => ({ field, op, value })), [state.filters]);
  const query = useMemo(
    () => ({ page, pageSize: state.pageSize, sort: state.sort, dir: state.dir, q: state.q, filters: activeFilters }),
    [page, state.pageSize, state.sort, state.dir, state.q, activeFilters]
  );
  const queryKey = JSON.stringify(query);

  const requestId = useRef(0);
  useEffect(() => {
    const id = ++requestId.current;
    setLoading(true);
    const timer = setTimeout(() => {
      api(`/e/${entity}`, { query: JSON.parse(queryKey) })
        .then((d) => {
          if (id !== requestId.current) return;
          setData(d);
          setError(null);
        })
        .catch((e) => id === requestId.current && setError(e))
        .finally(() => id === requestId.current && setLoading(false));
    }, 200);
    return () => clearTimeout(timer);
  }, [entity, queryKey, reloadKey]);

  const loadViews = useCallback(() => api('/views', { query: { entity } }).then(setViews).catch(() => {}), [entity]);
  useEffect(() => {
    loadViews();
  }, [loadViews]);

  const reload = () => {
    setReloadKey((k) => k + 1);
    setSelected(new Set());
    onChanged?.();
  };

  const columns = state.columns.map((n) => em.fields.find((f) => f.name === n)).filter(Boolean);
  const canBulk = em.hasDetailPage && em.can.update;
  const rows = data?.rows || [];
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / state.pageSize));

  function sortBy(name) {
    if (state.sort === name) update({ dir: state.dir === 'asc' ? 'desc' : 'asc' });
    else update({ sort: name, dir: 'asc' });
  }

  function openRow(row) {
    if (em.hasDetailPage) navigate(`${em.detailPath}/${row.id}`);
    else if (em.can.update) setEditing(row);
    else setViewing(row);
  }

  /** Pose, remplace ou retire le filtre rapide d'une colonne (les filtres du panneau ne sont pas touchés). */
  function setColumnFilter(name, op, value) {
    const others = state.filters.filter((f) => !(f.col && f.field === name));
    const empty = value === '' || value == null || (Array.isArray(value) && !value.length);
    update({ filters: empty ? others : [...others, { field: name, op, value, col: true }] });
  }

  function setFilter(i, patch) {
    update({ filters: state.filters.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  }

  async function bulk(patch) {
    try {
      const res = await api(`/e/${entity}/bulk`, { method: 'POST', body: { ids: [...selected], patch } });
      toast(`${res.updated} fiche(s) modifiée(s)${res.errors.length ? `, ${res.errors.length} refusée(s) : ${res.errors[0].error}` : '.'}`, res.errors.length ? 'error' : 'ok');
      reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function saveView(name, shared, close) {
    try {
      await api('/views', { method: 'POST', body: { entity, name, shared, config: { columns: state.columns, filters: activeFilters, sort: state.sort, dir: state.dir } } });
      toast('Vue enregistrée.');
      loadViews();
      close();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  const exportUrl = `/api/e/${entity}/export.csv${buildQuery({ sort: state.sort, dir: state.dir, q: state.q, filters: activeFilters })}`;

  return (
    <section className="card list">
      <div className="toolbar">
        <div className="search">
          <Icon name="search" size={16} />
          <input type="search" placeholder={`Rechercher dans ${em.label.toLowerCase()}…`} aria-label="Rechercher" value={state.q} onChange={(e) => update({ q: e.target.value })} />
        </div>
        {filterable.length > 0 && (
          <button type="button" className={`btn${showFilters ? ' btn-on' : ''}`} onClick={() => setShowFilters((s) => !s)} aria-expanded={showFilters}>
            <Icon name="filter" size={16} /> Filtres {activeFilters.length > 0 && <span className="badge">{activeFilters.length}</span>}
          </button>
        )}
        <Popover label="Colonnes" icon="columns">
          <div className="menu-list">
            {em.fields.filter((f) => !f.virtual).map((f) => (
              <label key={f.name} className="check">
                <input
                  type="checkbox"
                  checked={state.columns.includes(f.name)}
                  onChange={(e) =>
                    update({ columns: e.target.checked ? em.fields.map((x) => x.name).filter((n) => n === f.name || state.columns.includes(n)) : state.columns.filter((n) => n !== f.name) })
                  }
                />
                <span>{f.label}</span>
              </label>
            ))}
            <button type="button" className="btn btn-small" onClick={() => update({ columns: defaultColumns })}>Colonnes par défaut</button>
          </div>
        </Popover>
        <Popover label="Vues" icon="bookmark" badge={views.length || null}>
          {(close) => (
            <ViewsMenu
              views={views}
              onApply={(v) => { update({ ...v.config, q: '' }); setShowFilters((v.config.filters || []).length > 0); close(); }}
              onSave={(name, shared) => saveView(name, shared, close)}
              onDelete={async (v) => { await api(`/views/${v.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error')); loadViews(); }}
            />
          )}
        </Popover>
        <span className="spacer" />
        {em.can.export && <a className="btn btn-success" href={exportUrl}><Icon name="download" size={16} /> Exporter</a>}
        {em.can.create && <button type="button" className="btn btn-primary" onClick={() => setEditing(null)}><Icon name="plus" size={16} /> Nouveau</button>}
        {newAction && <button type="button" className="btn btn-primary" onClick={newAction.onClick}><Icon name="plus" size={16} /> {newAction.label}</button>}
      </div>

      {showFilters && (
        <div className="filters">
          {state.filters.map((flt, i) => {
            if (flt.col) return null; // filtre rapide : il se règle sous l'en-tête de sa colonne
            const field = filterable.find((f) => f.name === flt.field);
            return (
              <div className="filter-row" key={i}>
                <select aria-label="Champ" value={flt.field || ''} onChange={(e) => { const f = filterable.find((x) => x.name === e.target.value); setFilter(i, { field: f.name, op: f.ops[0], value: '' }); }}>
                  {filterable.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
                </select>
                {field && (
                  <>
                    <select aria-label="Condition" value={flt.op} onChange={(e) => setFilter(i, { op: e.target.value, value: '' })}>
                      {field.ops.map((op) => <option key={op} value={op}>{OP_LABELS[op]}</option>)}
                    </select>
                    <FilterValue field={field} filter={flt} axes={meta.axes} onChange={(value) => setFilter(i, { value })} />
                  </>
                )}
                <button type="button" className="btn-icon" aria-label="Retirer ce filtre" onClick={() => update({ filters: state.filters.filter((_, j) => j !== i) })}><Icon name="x" size={16} /></button>
              </div>
            );
          })}
          <div className="filter-actions">
            <button type="button" className="btn btn-small" onClick={() => update({ filters: [...state.filters, { field: filterable[0].name, op: filterable[0].ops[0], value: '' }] })}>
              <Icon name="plus" size={14} /> Ajouter un filtre
            </button>
            {state.filters.length > 0 && <button type="button" className="btn btn-small" onClick={() => update({ filters: [] })}>Tout effacer</button>}
          </div>
        </div>
      )}

      {canBulk && selected.size > 0 && <BulkBar em={em} axes={meta.axes} count={selected.size} onApply={bulk} onClear={() => setSelected(new Set())} />}

      <ErrorBox error={error} />
      {state.filters.some(isComplete) && (
        <div className="fbar" role="status">
          <span className="fbar-title"><Icon name="filter" size={15} /> Filtre en cours :</span>
          {state.filters.map((flt, i) => {
            const field = isComplete(flt) && em.fields.find((x) => x.name === flt.field);
            if (!field) return null;
            return (
              <span className="fbar-item" key={`${flt.field}-${flt.op}-${i}`}>
                <span className="fbar-and" aria-hidden="true">ET</span>
                <span className="fbar-group">
                  <span className="fchip fchip-field">{field.label}</span>
                  <span className="fbar-op">{flt.op === 'in' && flt.value.length === 1 ? 'égale à' : OP_LABELS[flt.op]}</span>
                  <FilterText field={field} filter={flt} axes={meta.axes} />
                  <button type="button" className="fbar-x" aria-label={`Retirer le filtre ${field.label}`} title="Retirer ce filtre" onClick={() => update({ filters: state.filters.filter((_, j) => j !== i) })}>×</button>
                </span>
              </span>
            );
          })}
          <span className="spacer" />
          <button type="button" className="btn btn-small" onClick={() => update({ filters: [] })}>Tout effacer</button>
        </div>
      )}

      <div className="table-wrap" aria-busy={loading}>
        <table className="grid grid-list">
          <thead>
            <tr>
              {canBulk && (
                <th className="col-check">
                  <input type="checkbox" aria-label="Tout sélectionner sur cette page" checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                    onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
                </th>
              )}
              {columns.map((f) => (
                <th key={f.name} className={`th-${f.type}`} aria-sort={state.sort === f.name ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  {f.type === 'json' ? f.label : (
                    <button type="button" className="th-sort" onClick={() => sortBy(f.name)}>
                      {f.label}
                      <span className={`sort-mark${state.sort === f.name ? ' sort-on' : ''}`} aria-hidden="true">{state.sort === f.name ? (state.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
                    </button>
                  )}
                </th>
              ))}
            </tr>
            <tr className="colf-row">
              {canBulk && <td />}
              {columns.map((f) => (
                <td key={f.name}>
                  <ColumnFilter field={f} axes={meta.axes} value={state.filters.find((x) => x.col && x.field === f.name)?.value} onChange={(op, value) => setColumnFilter(f.name, op, value)} />
                </td>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={`row-click${selected.has(row.id) ? ' row-selected' : ''}`} onClick={() => openRow(row)}>
                {canBulk && (
                  <td className="col-check" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Sélectionner la ligne ${row.id}`} checked={selected.has(row.id)}
                      onChange={(e) => setSelected((s) => { const n = new Set(s); e.target.checked ? n.add(row.id) : n.delete(row.id); return n; })} />
                  </td>
                )}
                {columns.map((f, i) => (
                  <td key={f.name} className={`td-${f.type}${i === 1 ? ' td-main' : ''}`}>
                    {i === 0 ? (
                      <button type="button" className={`cell-link${f.name === 'id' ? ' id-chip' : ''}`} onClick={(e) => { e.stopPropagation(); openRow(row); }}>
                        <FieldValue field={f} row={row} statusIndex={statusIndex} />
                      </button>
                    ) : i === 1 && PERSON_FIELDS.has(f.name) && row[f.name] ? (
                      <span className="cell-person">
                        <span className={`avatar avatar-row hue-${row.id % 6}`} aria-hidden="true">{initialsOf(row, f.name)}</span>
                        <FieldValue field={f} row={row} statusIndex={statusIndex} />
                      </span>
                    ) : (
                      <FieldValue field={f} row={row} statusIndex={statusIndex} />
                    )}
                  </td>
                ))}
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr><td className="empty" colSpan={columns.length + (canBulk ? 1 : 0)}>{state.q || activeFilters.length ? 'Aucun résultat pour ces critères.' : 'Aucun élément pour le moment.'}</td></tr>
            )}
          </tbody>
        </table>
        {loading && !data && <Spinner />}
      </div>

      <div className="pager">
        <span>{total === 0 ? 'Aucun enregistrement' : <>Enregistrement <strong>{(page - 1) * state.pageSize + 1} – {Math.min(page * state.pageSize, total)}</strong> sur <strong>{total}</strong></>}</span>
        <span className="spacer" />
        <label className="pager-size">
          Lignes par page
          <select value={state.pageSize} onChange={(e) => update({ pageSize: Number(e.target.value) })}>
            {[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <span className="pager-nav">
          <button type="button" className="sq sq-blue" disabled={page <= 1} onClick={() => setPage(1)} aria-label="Première page" title="Première page">«</button>
          <button type="button" className="sq sq-blue" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Page précédente" title="Page précédente"><Icon name="back" size={15} /></button>
          <span className="pager-page"><strong>{page}</strong> sur {pages}</span>
          <button type="button" className="sq sq-blue" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Page suivante" title="Page suivante"><Icon name="next" size={15} /></button>
          <button type="button" className="sq sq-blue" disabled={page >= pages} onClick={() => setPage(pages)} aria-label="Dernière page" title="Dernière page">»</button>
        </span>
      </div>

      {editing !== undefined && (
        <RecordForm
          entity={entity}
          record={editing}
          onClose={() => setEditing(undefined)}
          onSaved={(saved) => {
            setEditing(undefined);
            if (saved && !editing && em.hasDetailPage) navigate(`${em.detailPath}/${saved.id}`);
            else reload();
          }}
        />
      )}
      {viewing && (
        <Modal title={`${em.labelOne} n° ${viewing.id}`} onClose={() => setViewing(null)} wide>
          <dl className="detail-list">
            {em.fields.filter((f) => !f.virtual).map((f) => (
              <div key={f.name}>
                <dt>{f.label}</dt>
                <dd><FieldValue field={f} row={viewing} statusIndex={statusIndex} /></dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
    </section>
  );
}

function ViewsMenu({ views, onApply, onSave, onDelete }) {
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  return (
    <div className="menu-list views-menu">
      {views.length === 0 && <p className="muted">Aucune vue enregistrée.</p>}
      {views.map((v) => (
        <div key={v.id} className="view-item">
          <button type="button" className="link" onClick={() => onApply(v)}>{v.name}</button>
          {v.shared ? <span className="tag">partagée{v.mine ? '' : ` · ${v.owner}`}</span> : null}
          {v.mine ? <button type="button" className="btn-icon" aria-label={`Supprimer la vue ${v.name}`} onClick={() => onDelete(v)}><Icon name="trash" size={14} /></button> : null}
        </div>
      ))}
      <form className="view-save" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim(), shared); }}>
        <label htmlFor="view-name">Enregistrer l’affichage actuel</label>
        <input id="view-name" placeholder="Nom de la vue" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        <label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /><span>Partager avec tous</span></label>
        <button type="submit" className="btn btn-small btn-primary" disabled={!name.trim()}>Enregistrer</button>
      </form>
    </div>
  );
}

function BulkBar({ em, axes, count, onApply, onClear }) {
  const owner = em.fields.find((f) => f.name === 'owner_id' && f.canWrite);
  const owners = useOptions(owner ? 'users' : null);
  const statusFields = em.fields.filter((f) => f.type === 'status' && f.canWrite);
  return (
    <div className="bulk" role="region" aria-label="Actions sur la sélection">
      <strong>{count} sélectionnée(s)</strong>
      {statusFields.map((f) => (
        <select key={f.name} aria-label={`Changer : ${f.label}`} value="" onChange={(e) => e.target.value && onApply({ [f.name]: Number(e.target.value) })}>
          <option value="">{f.label} →</option>
          {(axes.find((a) => a.code === f.axis)?.statuses || []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      ))}
      {owner && (
        <select aria-label="Changer le responsable" value="" onChange={(e) => e.target.value && onApply({ owner_id: Number(e.target.value) })}>
          <option value="">Responsable →</option>
          {owners.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      )}
      <button type="button" className="btn btn-small" onClick={onClear}>Annuler la sélection</button>
    </div>
  );
}
