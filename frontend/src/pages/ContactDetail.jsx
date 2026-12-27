import { useCallback, useEffect, useMemo, useState } from 'react';
import DateInput from '../components/DateInput';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import RecordForm, { FieldInput, changedValues, editableFields, groupFields } from '../components/RecordForm';
import { DiffTable, ErrorBox, Icon, Spinner, StatusPill, fmtDateTime, fmtPhone, fmtSize, useApp, useOptions, useStatusIndex, useToast } from '../components/ui';
import { ContactSales } from './Sales';

const ACTION_LABELS = { create: 'Création', update: 'Modification', delete: 'Suppression', comment: 'Commentaire', document: 'Document' };

export default function ContactDetail() {
  const { id } = useParams();
  const { meta, can } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const em = meta.entities.contacts;
  const [record, setRecord] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('comments');
  const [historyKey, setHistoryKey] = useState(0);

  const load = useCallback(() => api(`/e/contacts/${id}`).then(setRecord).catch(setError), [id]);
  useEffect(() => {
    setRecord(null);
    setError(null);
    load();
  }, [load]);

  if (error) return <div className="page"><p><Link to="/fiches">← Retour aux fiches</Link></p><ErrorBox error={error} /></div>;
  if (!record) return <Spinner />;

  const applySaved = (saved) => {
    if (saved.__outOfScope) {
      toast('Fiche transmise : elle ne fait plus partie de votre périmètre.');
      return navigate('/fiches');
    }
    setRecord(saved);
    setHistoryKey((k) => k + 1);
  };

  async function patch(body, message) {
    try {
      applySaved(await api(`/e/contacts/${id}`, { method: 'PATCH', body }));
      toast(message);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function remove() {
    if (!window.confirm('Supprimer cette fiche ? Elle disparaîtra des listes ; la suppression est tracée dans le journal.')) return;
    try {
      await api(`/e/contacts/${id}`, { method: 'DELETE' });
      toast('Fiche supprimée.');
      navigate('/fiches');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  const name = [record.civility, record.first_name, record.last_name].filter(Boolean).join(' ');
  const statusFields = em.fields.filter((f) => f.type === 'status');

  return (
    <div className="page">
      <header className="page-head detail-head">
        <Link to="/fiches" className="btn btn-icon" aria-label="Retour aux fiches"><Icon name="back" /></Link>
        <div className="detail-title">
          <h1>{name}</h1>
          <p className="muted">
            <span className="id-badge">ID : {record.id}</span>
            {record.city && <span>{[record.zip, record.city].filter(Boolean).join(' ')}</span>}
            {record.phone && <a className="tel" href={`tel:${record.phone}`}><Icon name="phone" size={14} /> {fmtPhone(record.phone)}</a>}
          </p>
        </div>
        <span className="spacer" />
        {statusFields.map((f) => (
          <StatusSelect key={f.name} field={f} axis={meta.axes.find((a) => a.code === f.axis)} value={record[f.name]} disabled={!em.can.update || !f.canWrite}
            onChange={(v) => patch({ [f.name]: v }, `${f.label} mis à jour.`)} />
        ))}
        {em.can.delete && <button type="button" className="btn btn-danger-ghost" onClick={remove}><Icon name="trash" size={16} /> Supprimer</button>}
      </header>

      <div className="detail">
        <InfoForm em={em} record={record} onSaved={(saved) => { applySaved(saved); toast('Fiche enregistrée.'); }} />
        <section className="card">
          <div className="tabs" role="tablist">
            {[['comments', 'Commentaires', 'bell'], meta.entities.appointments.can.read && ['appointments', meta.terms.appointments, 'calendar'], can('sales.read') && ['sales', 'Devis et factures', 'euro'], ['documents', 'Documents', 'file'], ['history', 'Historique', 'clock']].filter(Boolean).map(([key, label, icon]) => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} className={`tab${tab === key ? ' tab-on' : ''}`} onClick={() => setTab(key)}><Icon name={icon} size={15} /> {label}</button>
            ))}
          </div>
          <div className="tab-body" role="tabpanel">
            {tab === 'comments' && <Comments id={record.id} canWrite={can('comments.write')} onChanged={() => setHistoryKey((k) => k + 1)} />}
            {tab === 'appointments' && <Appointments contact={record} onChanged={() => { load(); setHistoryKey((k) => k + 1); }} />}
            {tab === 'sales' && <ContactSales contact={record} />}
            {tab === 'documents' && <Documents id={record.id} canWrite={can('documents.write')} canDelete={can('documents.delete')} />}
            {tab === 'history' && <History id={record.id} reloadKey={historyKey} />}
          </div>
        </section>
      </div>
    </div>
  );
}

/** Sélecteur de statut : ne propose que les passages autorisés quand l'axe est verrouillé. */
function StatusSelect({ field, axis, value, onChange, disabled }) {
  const current = axis.statuses.find((s) => s.id === value);
  const allowed = (s) => s.id === value || (s.active && (!axis.strict || value == null || axis.transitions.some(([f, t]) => f === value && t === s.id)));
  return (
    <label className="status-select" style={{ '--pill': current?.color || '#64748b' }}>
      <span>{field.label}</span>
      <select value={value ?? ''} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
        {value == null && <option value="">—</option>}
        {axis.statuses.filter(allowed).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
    </label>
  );
}

function InfoForm({ em, record, onSaved }) {
  const canEdit = em.can.update;
  const fields = useMemo(() => editableFields(em, true), [em]);
  const initial = useMemo(() => Object.fromEntries(fields.map((f) => [f.name, record[f.name] ?? ''])), [fields, record]);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setValues(initial), [initial]);
  const patch = changedValues(fields, initial, values);
  const dirty = Object.keys(patch).length > 0;

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      onSaved(await api(`/e/contacts/${record.id}`, { method: 'PATCH', body: patch }));
    } catch (err) {
      setErrors(err.data?.fields || {});
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card info-form" onSubmit={save} noValidate>
      <ErrorBox error={error} />
      {groupFields(fields).map((g) => (
        <fieldset key={g.title || '_'} className="form-group">
          {g.title && <legend>{g.title}</legend>}
          <div className="form-grid">
            {g.fields.map((f) => (
              <FieldInput key={f.name} field={f} value={values[f.name]} error={errors[f.name]} disabled={!canEdit} onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))} />
            ))}
          </div>
        </fieldset>
      ))}
      <p className="muted small">Créée le {fmtDateTime(record.created_at)} · modifiée le {fmtDateTime(record.updated_at)}</p>
      {canEdit && (
        <div className="form-actions">
          {dirty && <button type="button" className="btn" onClick={() => setValues(initial)}>Annuler</button>}
          <button type="submit" className="btn btn-primary" disabled={!dirty || busy}>{busy ? 'Enregistrement…' : 'Enregistrer'}</button>
        </div>
      )}
    </form>
  );
}

function Comments({ id, canWrite, onChanged }) {
  const toast = useToast();
  const [items, setItems] = useState(null);
  const [body, setBody] = useState('');
  const [remindAt, setRemindAt] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api('/comments', { query: { entity: 'contacts', entity_id: id } }).then(setItems).catch((e) => toast(e.message, 'error')), [id, toast]);
  useEffect(() => {
    load();
  }, [load]);

  async function add(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/comments', { method: 'POST', body: { entity: 'contacts', entity_id: id, body, remind_at: remindAt || null } });
      setBody('');
      setRemindAt('');
      await load();
      onChanged();
      window.dispatchEvent(new Event('crm:reminders'));
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function done(c) {
    await api(`/reminders/${c.id}/done`, { method: 'POST' }).catch((e) => toast(e.message, 'error'));
    load();
    window.dispatchEvent(new Event('crm:reminders'));
  }

  return (
    <>
      {canWrite && (
        <form className="comment-form composer" onSubmit={add}>
          <label htmlFor="comment-body" className="sr-only">Nouveau commentaire</label>
          <textarea id="comment-body" rows={3} placeholder="Écrire un commentaire…" value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} />
          <div className="comment-actions composer-bar">
            <label htmlFor="comment-remind" className={`composer-remind${remindAt ? ' composer-remind-on' : ''}`}><Icon name="bell" size={15} /> Me le rappeler le</label>
            <DateInput id="comment-remind" withTime value={remindAt} onChange={setRemindAt} />
            <span className="spacer" />
            <span className="composer-count">{body.length > 0 ? `${body.length} / 5000` : ''}</span>
            <button type="submit" className="btn btn-primary" disabled={busy || !body.trim()}><Icon name="plus" size={15} /> Ajouter</button>
          </div>
        </form>
      )}
      {!items ? <Spinner /> : items.length === 0 ? <p className="empty">Aucun commentaire.</p> : (
        <ul className="timeline">
          {items.map((c) => (
            <li key={c.id}>
              <p className="timeline-meta"><strong>{c.author}</strong> · {fmtDateTime(c.created_at)}</p>
              <p className="pre">{c.body}</p>
              {c.remind_at && (
                <p className={`reminder${c.remind_done_at ? ' reminder-done' : ''}`}>
                  <Icon name="bell" size={14} /> Rappel pour {c.remind_user} le {fmtDateTime(c.remind_at)}
                  {c.remind_done_at ? ' — traité' : <button type="button" className="btn btn-small" onClick={() => done(c)}>Marquer comme traité</button>}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Appointments({ contact, onChanged }) {
  const { meta } = useApp();
  const toast = useToast();
  const statusIndex = useStatusIndex();
  const em = meta.entities.appointments;
  const [rows, setRows] = useState(null);
  const [form, setForm] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    api('/e/appointments', { query: { pageSize: 100, sort: 'starts_at', dir: 'desc', filters: [{ field: 'contact_id', op: 'in', value: [contact.id] }] } })
      .then((d) => setRows(d.rows))
      .catch((e) => toast(e.message, 'error'));
  }, [contact.id, reloadKey, toast]);
  const now = new Date();
  const isPast = (r) => new Date(r.ends_at.replace(' ', 'T')) < now;

  return (
    <>
      {em.can.create && (
        <div className="upload">
          <button type="button" className="btn btn-primary" onClick={() => setForm({ defaults: { contact_id: contact.id }, locked: ['contact_id'] })}>
            <Icon name="plus" size={16} /> {meta.terms.newAppointment}
          </button>
        </div>
      )}
      {!rows ? <Spinner /> : rows.length === 0 ? <p className="empty">{meta.terms.noAppointment}.</p> : (
        <ul className="doc-list">
          {rows.map((r) => (
            <li key={r.id} className={isPast(r) ? 'rdv-past' : ''}>
              <Icon name="calendar" />
              <div>
                <p className="doc-name">{fmtDateTime(r.starts_at)} → {fmtDateTime(r.ends_at).slice(-5)}</p>
                <p className="muted small">{r.type_id__label} · {r.assignee_id__label || 'à affecter'}</p>
                {r.notes && <p className="small pre">{r.notes}</p>}
              </div>
              <span className="spacer" />
              <StatusPill status={statusIndex[r.status_rdv_id]} />
              {em.can.update && <button type="button" className="btn btn-small" onClick={() => setForm({ record: r })}>Modifier</button>}
            </li>
          ))}
        </ul>
      )}
      {form && (
        <RecordForm
          entity="appointments"
          record={form.record}
          defaults={form.defaults}
          locked={form.locked}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); setReloadKey((k) => k + 1); onChanged(); }}
        />
      )}
    </>
  );
}

function Documents({ id, canWrite, canDelete }) {
  const toast = useToast();
  const types = useOptions('document_types');
  const [items, setItems] = useState(null);
  const [typeId, setTypeId] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api('/documents', { query: { entity: 'contacts', entity_id: id } }).then(setItems).catch((e) => toast(e.message, 'error')), [id, toast]);
  useEffect(() => {
    load();
  }, [load]);

  async function upload(e) {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    setBusy(true);
    for (const file of files) {
      const form = new FormData();
      form.append('entity', 'contacts');
      form.append('entity_id', id);
      if (typeId) form.append('type_id', typeId);
      form.append('file', file);
      try {
        await api('/documents', { method: 'POST', form });
      } catch (err) {
        toast(`${file.name} : ${err.message}`, 'error');
      }
    }
    setBusy(false);
    load();
  }

  async function remove(d) {
    if (!window.confirm(`Supprimer « ${d.original_name} » ?`)) return;
    await api(`/documents/${d.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
    load();
  }

  const viewable = (d) => ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(d.mime);

  return (
    <>
      {canWrite && (
        <div className="upload">
          <label htmlFor="doc-type">Type</label>
          <select id="doc-type" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">Non classé</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          <label className={`btn btn-primary${busy ? ' btn-disabled' : ''}`}>
            <Icon name="plus" size={16} /> {busy ? 'Envoi…' : 'Ajouter des fichiers'}
            <input type="file" multiple hidden disabled={busy} onChange={upload} />
          </label>
          <span className="muted small">PDF, images, Word, Excel — 15 Mo maximum par fichier</span>
        </div>
      )}
      {!items ? <Spinner /> : items.length === 0 ? <p className="empty">Aucun document.</p> : (
        <ul className="doc-list">
          {items.map((d) => (
            <li key={d.id}>
              <Icon name="file" />
              <div>
                <p className="doc-name">{d.original_name}</p>
                <p className="muted small">{d.type_label || 'Non classé'} · {fmtSize(d.size)} · {d.uploaded_by}, {fmtDateTime(d.created_at)}</p>
              </div>
              <span className="spacer" />
              {viewable(d) && <a className="btn btn-small" href={`/api/documents/${d.id}/download?inline=1`} target="_blank" rel="noreferrer">Voir</a>}
              <a className="btn btn-small" href={`/api/documents/${d.id}/download`}>Télécharger</a>
              {canDelete && <button type="button" className="btn-icon" aria-label={`Supprimer ${d.original_name}`} onClick={() => remove(d)}><Icon name="trash" size={16} /></button>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function History({ id, reloadKey }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api(`/e/contacts/${id}/history`).then(setItems).catch(setError);
  }, [id, reloadKey]);
  if (error) return <ErrorBox error={error} />;
  if (!items) return <Spinner />;
  return (
    <ul className="timeline">
      {items.map((h) => (
        <li key={h.id}>
          <p className="timeline-meta"><strong>{h.user || 'Système'}</strong> · {fmtDateTime(h.at)} · {ACTION_LABELS[h.action] || h.action}</p>
          {h.diff ? <DiffTable diff={h.diff} /> : <p>{h.summary}</p>}
        </li>
      ))}
    </ul>
  );
}
