import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, clearOptions } from '../api';
import DateInput from './DateInput';
import { Modal, MoneyInput, fmtDateTime, useApp, useOptions, useToast, Icon } from './ui';

/** Champ de saisie adapté au type déclaré dans le méta-modèle. */
/** Référence à recherche : pour une entité trop nombreuse pour tenir dans une liste déroulante (les fiches). */
function RefSearch({ field, value, valueLabel, onChange, common }) {
  const [text, setText] = useState(valueLabel || '');
  const [items, setItems] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const timer = setTimeout(() => api(`/e/${field.ref}/options`, { query: { q: text } }).then(setItems).catch(() => setItems([])), 200);
    return () => clearTimeout(timer);
  }, [text, open, field.ref]);
  return (
    <div className="refsearch">
      <input
        {...common}
        type="search"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder="Rechercher par nom…"
        value={text}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          if (value != null && value !== '') onChange(null);
        }}
      />
      {open && items && (
        <ul className="refsearch-list" role="listbox">
          {items.slice(0, 30).map((o) => (
            <li key={o.id} role="option" aria-selected={o.id === value}>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); onChange(o.id); setText(o.label); setOpen(false); }}>
                {o.label} <span className="muted">n° {o.id}</span>
              </button>
            </li>
          ))}
          {items.length === 0 && <li className="muted refsearch-empty">Aucun résultat</li>}
        </ul>
      )}
    </div>
  );
}

export function FieldInput({ field, value, valueLabel, onChange, error, disabled }) {
  const id = `f-${field.name}`;
  const { meta } = useApp();
  const refOptions = useOptions(field.type === 'ref' && !field.search ? field.ref : null);
  const common = { id, disabled, 'aria-invalid': !!error, 'aria-describedby': error ? `${id}-err` : undefined };
  const v = value ?? '';
  let input;
  switch (field.type) {
    case 'textarea':
      input = <textarea {...common} rows={4} value={v} onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'bool':
      input = (
        <label className="check check-switch">
          <input {...common} type="checkbox" checked={!!Number(value)} onChange={(e) => onChange(e.target.checked ? 1 : 0)} />
          <span>{field.label}</span>
        </label>
      );
      break;
    case 'select':
      input = (
        <select {...common} value={v} onChange={(e) => onChange(e.target.value)}>
          {!field.required && <option value="">—</option>}
          {field.required && v === '' && <option value="">Choisir…</option>}
          {field.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
      break;
    case 'status': {
      const axis = meta.axes.find((a) => a.code === field.axis);
      input = (
        <select {...common} value={v} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
          {v === '' && <option value="">Statut de départ</option>}
          {(axis?.statuses || []).filter((s) => s.active || s.id === value).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      );
      break;
    }
    case 'ref':
      if (field.search) {
        input = <RefSearch field={field} value={value} valueLabel={valueLabel} onChange={onChange} common={common} />;
        break;
      }
      input = (
        <select {...common} value={v} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
          <option value="">{field.required ? 'Choisir…' : '—'}</option>
          {refOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      );
      break;
    case 'color':
      input = <input {...common} type="color" value={v || '#64748b'} onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'money':
      input = <span className="input-ic"><Icon name="euro" size={16} /><MoneyInput {...common} value={value} onChange={onChange} /></span>;
      break;
    case 'int':
      input = <input {...common} type="number" step="1" value={v} onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'date':
      input = <DateInput {...common} value={String(v).slice(0, 10)} onChange={onChange} />;
      break;
    case 'datetime':
      input = <DateInput {...common} withTime value={String(v).replace(' ', 'T').slice(0, 16)} onChange={onChange} />;
      break;
    case 'password':
      input = <span className="input-ic"><Icon name="lock" size={16} /><input {...common} type="password" autoComplete="new-password" value={v} onChange={(e) => onChange(e.target.value)} /></span>;
      break;
    default: {
      const icon = field.type === 'email' ? 'mail' : field.type === 'phone' ? 'phone' : null;
      input = (
        <input
          {...common}
          type={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
          value={v}
          onChange={(e) => onChange(e.target.value)}
        />
      );
      if (icon) input = <span className="input-ic"><Icon name={icon} size={16} />{input}</span>;
    }
  }
  return (
    <div className={`field${field.type === 'textarea' ? ' field-wide' : ''}`}>
      {field.type !== 'bool' && (
        <label htmlFor={id}>
          {field.label}
          {field.required && <span className="req" title="Obligatoire"> *</span>}
        </label>
      )}
      {input}
      {field.help && !error && <p className="help">{field.help}</p>}
      {error && <p className="field-error" id={`${id}-err`}>{error}</p>}
    </div>
  );
}

/** Champs modifiables d'une entité pour cet utilisateur, regroupés par section. */
export function editableFields(entityMeta, isEdit) {
  return entityMeta.fields.filter((f) => f.form && f.canWrite && !(isEdit && f.readonlyOnUpdate));
}

export function groupFields(fields) {
  const groups = [];
  for (const f of fields) {
    let g = groups.find((x) => x.title === (f.group || null));
    if (!g) groups.push((g = { title: f.group || null, fields: [] }));
    g.fields.push(f);
  }
  return groups;
}

/** Ne renvoie que les champs réellement modifiés : le serveur ne touche pas aux autres. */
export function changedValues(fields, initial, values) {
  const out = {};
  for (const f of fields) {
    const a = initial[f.name] ?? '';
    const b = values[f.name] ?? '';
    if (String(a) !== String(b)) out[f.name] = values[f.name] === '' ? null : values[f.name];
  }
  return out;
}

/**
 * Fenêtre de création ou de modification générique, construite à partir du méta-modèle.
 * À la création : `defaults` pré-remplit des champs (`defaultLabels` donne le libellé des références),
 * `locked` liste ceux qui sont imposés par le contexte et donc masqués (ex. la fiche, depuis la fiche).
 */
export default function RecordForm({ entity, record, defaults, defaultLabels, locked = [], onClose, onSaved }) {
  const { meta } = useApp();
  const toast = useToast();
  const em = meta.entities[entity];
  const isEdit = !!record;
  const lockedKey = locked.join(',');
  const fields = useMemo(() => editableFields(em, isEdit).filter((f) => !lockedKey.split(',').includes(f.name)), [em, isEdit, lockedKey]);
  const initial = useMemo(() => {
    const o = {};
    for (const f of fields) o[f.name] = record ? record[f.name] ?? '' : defaults?.[f.name] ?? f.default ?? '';
    return o;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fields, record]);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [warning, setWarning] = useState(null); // doublon de fiche ou créneau déjà pris : l'utilisateur peut passer outre
  const [busy, setBusy] = useState(false);

  async function save(force) {
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      let saved;
      if (isEdit) {
        const patch = changedValues(fields, initial, values);
        if (!Object.keys(patch).length) return onClose();
        saved = await api(`/e/${entity}/${record.id}`, { method: 'PATCH', body: patch, query: force ? { force: 1 } : null });
      } else {
        const body = {};
        for (const name of locked) if (defaults?.[name] != null) body[name] = defaults[name];
        for (const f of fields) if (values[f.name] !== '' && values[f.name] != null) body[f.name] = values[f.name];
        saved = await api(`/e/${entity}`, { method: 'POST', body, query: force ? { force: 1 } : null });
      }
      clearOptions(entity);
      toast(isEdit ? 'Modifications enregistrées.' : `${em.labelOne} créé(e).`);
      onSaved(saved);
    } catch (e) {
      if (e.status === 409 && (e.data.duplicates || e.data.conflicts)) setWarning(e.data);
      else {
        setErrors(e.data?.fields || {});
        setError(e);
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Supprimer « ${em.labelOne} » ? Cette action est tracée dans le journal.`)) return;
    setBusy(true);
    try {
      await api(`/e/${entity}/${record.id}`, { method: 'DELETE' });
      clearOptions(entity);
      toast('Suppression effectuée.');
      onSaved(null);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={isEdit ? `Modifier — ${em.labelOne}` : `Nouveau — ${em.labelOne}`}
      onClose={onClose}
      footer={
        <>
          {isEdit && em.can.delete && <button type="button" className="btn btn-danger-ghost" onClick={remove} disabled={busy}>Supprimer</button>}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button type="submit" form="record-form" className="btn btn-primary" disabled={busy}>{busy ? 'Enregistrement…' : 'Enregistrer'}</button>
        </>
      }
    >
      <form id="record-form" onSubmit={(e) => { e.preventDefault(); save(false); }} noValidate>
        {error && <div className="alert alert-error" role="alert">{error.message}</div>}
        {warning && (
          <div className="alert alert-warn" role="alert">
            <strong>{warning.error}</strong>
            <ul>
              {(warning.duplicates || []).map((d) => (
                <li key={d.id}>
                  <Link to={`/fiches/${d.id}`} onClick={onClose}>{d.name}</Link>
                  {d.city ? ` — ${d.city}` : ''}{d.owner ? ` (${d.owner})` : ''}
                </li>
              ))}
              {(warning.conflicts || []).map((c) => (
                <li key={c.id}>{fmtDateTime(c.starts_at)} → {fmtDateTime(c.ends_at).slice(-5)} — {c.label}</li>
              ))}
            </ul>
            <button type="button" className="btn" onClick={() => save(true)} disabled={busy}>Enregistrer quand même</button>
          </div>
        )}
        {groupFields(fields).map((g) => (
          <fieldset key={g.title || '_'} className="form-group">
            {g.title && <legend>{g.title}</legend>}
            <div className="form-grid">
              {g.fields.map((f) => (
                <FieldInput key={f.name} field={f} value={values[f.name]} valueLabel={record ? record[`${f.name}__label`] : defaultLabels?.[f.name]} error={errors[f.name]}
                  onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))} />
              ))}
            </div>
          </fieldset>
        ))}
      </form>
    </Modal>
  );
}
