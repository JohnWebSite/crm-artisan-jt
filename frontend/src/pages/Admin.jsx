import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import EntityList from '../components/EntityList';
import RecordForm from '../components/RecordForm';
import { ErrorBox, Icon, Spinner, StatusPill, useApp, useToast } from '../components/ui';

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

// ───────────────────────────── Rôles et droits ─────────────────────────────
export function RolesPage() {
  const { can, reload } = useApp();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => api('/roles-permissions').then((d) => { setData(d); setDraft(Object.fromEntries(d.roles.map((r) => [r.id, r.permissions]))); }).catch(setError),
    []
  );
  useEffect(() => {
    load();
  }, [load]);

  if (!can('roles.manage')) return <div className="page"><p>Votre rôle ne donne pas accès à cette page.</p></div>;
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!data) return <Spinner />;

  const changed = data.roles.filter((r) => !sameSet(r.permissions, draft[r.id] || []));
  const groups = [...new Set(data.catalog.map((p) => p.group))];
  const toggle = (roleId, code) => setDraft((d) => ({ ...d, [roleId]: d[roleId].includes(code) ? d[roleId].filter((c) => c !== code) : [...d[roleId], code] }));

  async function save() {
    setBusy(true);
    try {
      for (const r of changed) await api(`/roles/${r.id}/permissions`, { method: 'PUT', body: { permissions: draft[r.id] } });
      toast('Droits enregistrés.');
      await load();
      reload(); // mes propres droits ont peut-être changé
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <header className="page-head"><h1>Rôles et droits</h1></header>
      <EntityList entity="roles" onChanged={load} />
      <section className="card">
        <div className="card-head">
          <div>
            <h2>Droits par rôle</h2>
            <p className="muted">Le périmètre d’un rôle (ses fiches, son équipe, toutes) se règle dans la liste ci-dessus.</p>
          </div>
          <button type="button" className="btn btn-primary" disabled={!changed.length || busy} onClick={save}>Enregistrer les droits</button>
        </div>
        <div className="table-wrap">
          <table className="grid matrix">
            <thead>
              <tr><th>Droit</th>{data.roles.map((r) => <th key={r.id}>{r.label}</th>)}</tr>
            </thead>
            <tbody>
              {groups.map((g) => [
                <tr key={g} className="group-row"><th colSpan={data.roles.length + 1}>{g}</th></tr>,
                ...data.catalog.filter((p) => p.group === g).map((p) => (
                  <tr key={p.code}>
                    <td>{p.label}</td>
                    {data.roles.map((r) => (
                      <td key={r.id} className="center">
                        <input type="checkbox" aria-label={`${p.label} — ${r.label}`} checked={(draft[r.id] || []).includes(p.code)} disabled={r.code === 'admin'} onChange={() => toggle(r.id, p.code)} />
                      </td>
                    ))}
                  </tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ───────────────────────────── Statuts et transitions ─────────────────────────────
/** Texte noir ou blanc selon la clarté de la couleur du statut. */
function inkOn(hex) {
  const m = /^#?([0-9a-f]{6})/i.exec(hex || '');
  if (!m) return '#10203a';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#10203a' : '#fff';
}
const yesNo = (v) => (v ? 'Oui' : 'Non');

export function StatusesPage() {
  const { meta, can, reload } = useApp();
  const toast = useToast();
  const [axisId, setAxisId] = useState(meta.axes[0]?.id);
  const [filter, setFilter] = useState({ id: '', label: '', code: '', initial: '', active: '' });
  const [form, setForm] = useState(null); // { record } ou { defaults }
  const [busy, setBusy] = useState(false);
  if (!can('refs.manage')) return <div className="page"><p>Votre rôle ne donne pas accès à cette page.</p></div>;

  const axis = meta.axes.find((a) => a.id === axisId) || meta.axes[0];
  const has = (value, needle) => String(value).toLowerCase().includes(needle.trim().toLowerCase());
  const rows = axis.statuses.filter((s) =>
    (!filter.id || String(s.id) === filter.id.trim())
    && has(s.label, filter.label) && has(s.code, filter.code)
    && (filter.initial === '' || String(s.is_initial ? 1 : 0) === filter.initial)
    && (filter.active === '' || String(s.active ? 1 : 0) === filter.active));
  const filtered = Object.values(filter).some(Boolean);
  const setF = (name) => (e) => setFilter((f) => ({ ...f, [name]: e.target.value }));

  async function refresh() {
    setBusy(true);
    await reload();
    setBusy(false);
  }
  async function remove(s) {
    if (!window.confirm(`Supprimer le statut « ${s.label} » ? La suppression est tracée dans le journal.`)) return;
    try {
      await api(`/e/statuses/${s.id}`, { method: 'DELETE' });
      toast('Statut supprimé.');
      reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  return (
    <div className="page">
      <header className="page-head"><h1>Statuts</h1></header>
      <section className="card">
        <h2 className="card-title">Gestion des statuts</h2>
        <div className="utabs" role="tablist" aria-label="Axes de statut">
          {meta.axes.map((a) => (
            <button key={a.id} type="button" role="tab" aria-selected={a.id === axis.id} className={`utab${a.id === axis.id ? ' utab-on' : ''}`}
              onClick={() => { setAxisId(a.id); setFilter({ id: '', label: '', code: '', initial: '', active: '' }); }}>
              <Icon name="list" size={16} /> {a.label}
            </button>
          ))}
        </div>

        <h3 className="sgrid-title">{axis.label}</h3>
        <p className="help">Le libellé et la couleur se changent librement ; les automatismes s’appuient sur le code, figé après création.</p>
        <div className="sgrid">
          <div className="sgrid-bar">
            <button type="button" className="sq sq-blue" onClick={refresh} disabled={busy} title="Actualiser" aria-label="Actualiser"><Icon name="refresh" size={15} /></button>
            <button type="button" className="sq sq-blue" onClick={() => setFilter({ id: '', label: '', code: '', initial: '', active: '' })} disabled={!filtered} title="Effacer les filtres" aria-label="Effacer les filtres"><Icon name="x" size={15} /></button>
            <button type="button" className="sq sq-green" onClick={() => setForm({ defaults: { axis_id: axis.id, position: (Math.max(0, ...axis.statuses.map((s) => s.position)) || 0) + 10 } })} title="Ajouter un statut" aria-label="Ajouter un statut"><Icon name="plus" size={15} /></button>
            <span className="spacer" />
            <span className="sgrid-count">{rows.length ? `Enregistrement 1 – ${rows.length} sur ${axis.statuses.length}` : `Aucun enregistrement sur ${axis.statuses.length}`}</span>
          </div>
          <div className="table-wrap" aria-busy={busy}>
            <table className="grid sgrid-table">
              <thead>
                <tr>
                  <th>ID</th><th>Nom statut</th><th>Code</th><th>Couleur</th><th>Ordre</th><th>Statut de départ</th><th>Actif</th><th><span className="sr-only">Actions</span></th>
                </tr>
                <tr className="sgrid-filters">
                  <td><input aria-label="Filtrer par ID" inputMode="numeric" value={filter.id} onChange={setF('id')} /></td>
                  <td><input aria-label="Filtrer par nom" value={filter.label} onChange={setF('label')} /></td>
                  <td><input aria-label="Filtrer par code" value={filter.code} onChange={setF('code')} /></td>
                  <td />
                  <td />
                  <td><select aria-label="Filtrer par statut de départ" value={filter.initial} onChange={setF('initial')}><option value="">-</option><option value="1">Oui</option><option value="0">Non</option></select></td>
                  <td><select aria-label="Filtrer par actif" value={filter.active} onChange={setF('active')}><option value="">-</option><option value="1">Oui</option><option value="0">Non</option></select></td>
                  <td />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={8} className="empty">Aucun statut ne correspond.</td></tr>}
                {rows.map((s) => (
                  <tr key={s.id} className={s.active ? '' : 'sgrid-off'}>
                    <td>{s.id}</td>
                    <td className="sgrid-name">{s.label}</td>
                    <td><code>{s.code}</code></td>
                    <td><span className="status-chip" style={{ background: s.color, color: inkOn(s.color) }}>{s.label}</span></td>
                    <td>{s.position}</td>
                    <td>{yesNo(s.is_initial)}</td>
                    <td>{yesNo(s.active)}</td>
                    <td className="sgrid-actions">
                      <button type="button" className="sq sq-green" onClick={() => setForm({ record: s })} title="Modifier" aria-label={`Modifier ${s.label}`}><Icon name="edit" size={15} /></button>
                      <button type="button" className="sq sq-red" onClick={() => remove(s)} title="Supprimer" aria-label={`Supprimer ${s.label}`}><Icon name="trash" size={15} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <Transitions key={`${axis.id}-${axis.statuses.map((s) => s.id).join('.')}`} axis={axis} onSaved={reload} />

      {form && (
        <RecordForm entity="statuses" record={form.record} defaults={form.defaults} defaultLabels={{ axis_id: axis.label }} locked={form.record ? [] : ['axis_id']}
          onClose={() => setForm(null)} onSaved={() => { setForm(null); toast('Statut enregistré.'); reload(); }} />
      )}
    </div>
  );
}

function Transitions({ axis, onSaved }) {
  const toast = useToast();
  const [strict, setStrict] = useState(!!axis.strict);
  const [pairs, setPairs] = useState(() => new Set(axis.transitions.map((p) => p.join('>'))));
  const [busy, setBusy] = useState(false);
  const statuses = axis.statuses.filter((s) => s.active);
  const toggle = (key) => setPairs((p) => { const n = new Set(p); n.has(key) ? n.delete(key) : n.add(key); return n; });

  async function save() {
    setBusy(true);
    try {
      await api(`/status-axes/${axis.id}`, { method: 'PUT', body: { strict, transitions: [...pairs].map((k) => k.split('>').map(Number)) } });
      toast(`Passages de l’axe « ${axis.label} » enregistrés.`);
      onSaved();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>Passages autorisés — {axis.label}</h2>
          <label className="check">
            <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
            <span>Limiter les changements de statut aux passages cochés</span>
          </label>
        </div>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>Enregistrer</button>
      </div>
      {strict ? (
        <div className="table-wrap">
          <table className="grid matrix">
            <thead>
              <tr><th>De ↓ vers →</th>{statuses.map((s) => <th key={s.id}><StatusPill status={s} /></th>)}</tr>
            </thead>
            <tbody>
              {statuses.map((from) => (
                <tr key={from.id}>
                  <td><StatusPill status={from} /></td>
                  {statuses.map((to) => (
                    <td key={to.id} className="center">
                      {from.id === to.id ? <span className="muted">—</span> : (
                        <input type="checkbox" aria-label={`De ${from.label} vers ${to.label}`} checked={pairs.has(`${from.id}>${to.id}`)} onChange={() => toggle(`${from.id}>${to.id}`)} />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">Tous les changements de statut sont permis sur cet axe.</p>
      )}
    </section>
  );
}

// ───────────────────────────── Réglages ─────────────────────────────
const GROUP_HELP = {
  'E-mail': 'Tant que le mode test est actif, aucun message ne part vers un client : tout est redirigé vers l’adresse d’essai. Le mot de passe est chiffré et n’est jamais réaffiché.',
  'Modèles d’e-mail': 'Variables : {type} {type_min} {numero} {objet} {date} {total_ttc} {reste_du} {echeance} {validite} {client} {entreprise} {expediteur}. Une ligne dont la variable est vide disparaît du message. Le texte reste modifiable avant chaque envoi.',
};

export function SettingsPage() {
  const { can, reload } = useApp();
  const toast = useToast();
  const [items, setItems] = useState(null);
  const [values, setValues] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [group, setGroup] = useState(null);

  const load = useCallback(() => api('/settings').then((d) => { setItems(d); setValues(Object.fromEntries(d.map((s) => [s.key, s.value]))); }).catch(setError), []);
  useEffect(() => {
    load();
  }, [load]);

  if (!can('settings.manage')) return <div className="page"><p>Votre rôle ne donne pas accès à cette page.</p></div>;
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!items) return <Spinner />;

  const dirty = items.some((s) => String(values[s.key]) !== String(s.value));

  async function testMail() {
    setBusy(true);
    try {
      toast((await api('/mail/test', { method: 'POST' })).message);
    } catch (err) {
      toast(err.data?.detail ? `${err.message} (${err.data.detail})` : err.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const groups = [...new Set(items.map((s) => s.group))];

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: values });
      toast('Réglages enregistrés.');
      await load();
      reload();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const current = groups.includes(group) ? group : groups[0];
  const changed = (g) => items.some((s) => s.group === g && String(values[s.key]) !== String(s.value));

  return (
    <div className="page">
      <header className="page-head"><h1>Réglages</h1></header>
      <form className="card settings" onSubmit={save}>
        <h2 className="card-title">Gestion des réglages</h2>
        <div className="utabs" role="tablist" aria-label="Groupes de réglages">
          {groups.map((g) => (
            <button key={g} type="button" role="tab" aria-selected={g === current} className={`utab${g === current ? ' utab-on' : ''}`} onClick={() => setGroup(g)}>
              <Icon name="settings" size={16} /> {g}{changed(g) && <span className="utab-dot" title="Modifications non enregistrées"><span className="sr-only"> (modifié)</span></span>}
            </button>
          ))}
        </div>
        {groups.filter((g) => g === current).map((g) => (
          <fieldset key={g} className="settings-group">
            <legend className="sgrid-title">{g}</legend>
            {GROUP_HELP[g] && <p className="help group-help">{GROUP_HELP[g]}</p>}
            <div className="form-grid form-single">
              {items.filter((s) => s.group === g).map((s) =>
                s.type === 'flag' ? (
                  <label key={s.key} className="check check-switch">
                    <input type="checkbox" checked={values[s.key] === '1'} onChange={(e) => setValues((v) => ({ ...v, [s.key]: e.target.checked ? '1' : '0' }))} />
                    <span>{s.label}</span>
                  </label>
                ) : s.type === 'textarea' ? (
                  <div key={s.key} className="field">
                    <label htmlFor={`set-${s.key}`}>{s.label}</label>
                    <textarea id={`set-${s.key}`} rows={s.key.startsWith('mail.') ? 9 : 3} value={values[s.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [s.key]: e.target.value }))} />
                  </div>
                ) : s.type === 'secret' ? (
                  <div key={s.key} className="field">
                    <label htmlFor={`set-${s.key}`}>{s.label}</label>
                    <input id={`set-${s.key}`} type="password" autoComplete="new-password" value={values[s.key] ?? ''} placeholder={s.is_set ? 'Enregistré — laisser vide pour le conserver' : ''} onChange={(e) => setValues((v) => ({ ...v, [s.key]: e.target.value }))} />
                  </div>
                ) : s.type === 'choice' ? (
                  <div key={s.key} className="field">
                    <label htmlFor={`set-${s.key}`}>{s.label}</label>
                    <select id={`set-${s.key}`} value={values[s.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [s.key]: e.target.value }))}>
                      {s.options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </div>
                ) : (
                  <div key={s.key} className="field">
                    <label htmlFor={`set-${s.key}`}>{s.label}</label>
                    <input id={`set-${s.key}`} type={s.type === 'int' ? 'number' : 'text'} min={s.min} max={s.max} value={values[s.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [s.key]: e.target.value }))} />
                  </div>
                )
              )}
              {g === 'E-mail' && (
                <div className="field">
                  <button type="button" className="btn" disabled={busy || dirty} onClick={testMail}><Icon name="mail" size={16} /> Envoyer un e-mail d’essai</button>
                  <p className="help">{dirty ? 'Enregistrez d’abord vos modifications.' : 'Envoie un message simple à l’adresse d’essai (à défaut, à votre propre adresse) pour vérifier le serveur d’envoi.'}</p>
                </div>
              )}
            </div>
          </fieldset>
        ))}
        <div className="form-actions settings-actions">
          {dirty && <span className="muted small">Des modifications ne sont pas enregistrées{groups.filter(changed).length > 1 || !changed(current) ? ` (${groups.filter(changed).join(', ')})` : ''}.</span>}
          {dirty && <button type="button" className="btn" disabled={busy} onClick={() => setValues(Object.fromEntries(items.map((s) => [s.key, s.value])))}>Annuler</button>}
          <button type="submit" className="btn btn-primary" disabled={!dirty || busy}>Enregistrer</button>
        </div>
      </form>
    </div>
  );
}
