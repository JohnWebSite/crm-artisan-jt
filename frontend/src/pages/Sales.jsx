// Devis, factures et avoirs : listes, création, page d'édition, onglet de la fiche.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import DateInput from '../components/DateInput';
import EntityList from '../components/EntityList';
import { FieldInput } from '../components/RecordForm';
import { ErrorBox, Icon, Modal, MoneyInput, Spinner, StatusPill, fmtDateTime, useApp, useToast } from '../components/ui';
import { SignatureSvg } from './ClientPortal';
import { UNITS, VAT_RATES, fmtEuro, fmtQty, fmtRate, lineTotal, num, totals as computeTotals } from '../money';

const KIND = {
  quotes: { path: '/devis', one: 'devis', label: 'Devis', write: 'quotes.write', newLabel: 'Nouveau devis' },
  invoices: { path: '/factures', one: 'facture', label: 'Factures', write: 'invoices.write', newLabel: 'Nouvelle facture' },
};
const CONTACT_FIELD = { name: 'contact_id', label: 'Client (fiche)', type: 'ref', ref: 'contacts', search: true, required: true };

function docTitle(kind, doc) {
  if (kind === 'quotes') return `${doc.parent_id ? 'Avenant' : 'Devis'} ${doc.number || `n° ${doc.id}`}`;
  const what = doc.kind === 'credit' ? 'Avoir' : doc.is_deposit ? 'Facture d’acompte' : doc.situation_no ? `Situation n° ${doc.situation_no} —` : 'Facture';
  return doc.number ? `${what} ${doc.number}` : `${what.replace(/ —$/, '')} — brouillon`;
}

const pill = (row) => (row.status_label ? { label: row.status_label, color: row.status_color, active: true } : null);

/** Crée un brouillon pour une fiche, puis ouvre sa page. */
function useCreate() {
  const navigate = useNavigate();
  const toast = useToast();
  return useCallback(async (kind, contactId, title) => {
    try {
      const d = await api(`/sales/${kind}`, { method: 'POST', body: { contact_id: contactId, title: title || null, lines: [] } });
      navigate(`${KIND[kind].path}/${d.doc.id}`);
      return true;
    } catch (e) {
      toast(e.message, 'error');
      return false;
    }
  }, [navigate, toast]);
}

// ───────────────────────────── Listes ─────────────────────────────
export function SalesListPage({ kind }) {
  const { meta, can } = useApp();
  const [creating, setCreating] = useState(false);
  const em = meta.entities[kind];
  if (!em || !em.can.read) return <div className="page"><header className="page-head"><h1>Page introuvable</h1></header><p>Votre rôle ne donne pas accès à cette page.</p></div>;
  return (
    <div className="page">
      <header className="page-head"><h1>{KIND[kind].label}</h1></header>
      <EntityList key={kind} entity={kind} newAction={can(KIND[kind].write) ? { label: KIND[kind].newLabel, onClick: () => setCreating(true) } : null} />
      {creating && <NewDocModal kind={kind} onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewDocModal({ kind, onClose }) {
  const create = useCreate();
  const [contactId, setContactId] = useState(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    if (!(await create(kind, contactId, title.trim()))) setBusy(false);
  }
  return (
    <Modal title={KIND[kind].newLabel} onClose={onClose}>
      <form onSubmit={submit} className="form-grid form-single">
        <FieldInput field={CONTACT_FIELD} value={contactId} onChange={setContactId} />
        <div className="field">
          <label htmlFor="new-doc-title">Objet</label>
          <input id="new-doc-title" value={title} maxLength={190} placeholder="Ex. : Remplacement du chauffe-eau" onChange={(e) => setTitle(e.target.value)} />
        </div>
        {kind === 'invoices' && <p className="help">Pour facturer un devis accepté, ouvrez plutôt ce devis et choisissez « Créer la facture ».</p>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button type="submit" className="btn btn-primary" disabled={!contactId || busy}>Créer le brouillon</button>
        </div>
      </form>
    </Modal>
  );
}

// ───────────────────────────── Page d'un document ─────────────────────────────
const toForm = (d) => ({
  title: d.doc.title || '',
  notes: d.doc.notes || '',
  issue_date: d.doc.issue_date || '',
  valid_until: d.doc.valid_until || '',
  due_date: d.doc.due_date || '',
  retention_pct: Number(d.doc.retention_pct) ? fmtQty(d.doc.retention_pct) : '',
  retention_due: d.doc.retention_due || '',
  lines: d.lines.filter((l) => !l.deposit_of_id).map((l) => ({ ...l, key: `l${l.id}`, quantity: fmtQty(l.quantity), discount_pct: Number(l.discount_pct) ? fmtQty(l.discount_pct) : '', description: l.description || '', unit: l.unit || '' })),
});
const toBody = (form) => ({
  title: form.title,
  notes: form.notes,
  issue_date: form.issue_date || null,
  valid_until: form.valid_until || null,
  due_date: form.due_date || null,
  retention_pct: form.retention_pct === '' ? 0 : num(form.retention_pct),
  retention_due: form.retention_due || null,
  lines: form.lines.map((l) => ({
    product_id: l.product_id || null, label: l.label, description: l.description, quantity: num(l.quantity), unit: l.unit || null,
    unit_price_cents: l.unit_price_cents, discount_pct: l.discount_pct === '' ? 0 : num(l.discount_pct), vat_rate: Number(l.vat_rate),
  })),
});

let lineSeq = 0;

export function SalesDetail({ kind }) {
  const { id } = useParams();
  const { settings } = useApp();
  const navigate = useNavigate();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(null); // action qui demande une saisie (règlement, acompte, e-mail)
  const [mailTick, setMailTick] = useState(0); // relit l'historique des e-mails après un envoi

  const apply = useCallback((d) => {
    const f = toForm(d);
    setData(d);
    setForm(f);
    setSaved(JSON.stringify(toBody(f)));
    setError(null);
  }, []);

  useEffect(() => {
    setData(null);
    api(`/sales/${kind}/${id}`).then(apply).catch(setError);
  }, [kind, id, apply]);

  const dirty = !!form && !!data?.editable && JSON.stringify(toBody(form)) !== saved;
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const exempt = !!data?.parties.vat_exempt;
  const deductions = useMemo(() => (data ? data.lines.filter((l) => l.deposit_of_id) : []), [data]);
  const live = useMemo(() => (form ? computeTotals([...form.lines, ...deductions].map((l) => ({ ...l, vat_rate: exempt ? 0 : l.vat_rate }))) : null), [form, exempt, deductions]);

  if (error && !data) return <div className="page"><ErrorBox error={error} /><p><Link to={KIND[kind].path}>Retour à la liste</Link></p></div>;
  if (!data || !form) return <Spinner />;

  const { doc, status, links, editable } = data;
  const isQuote = kind === 'quotes';
  const locked = !!data.lines_locked; // facture de situation : les lignes découlent de l'avancement saisi
  const totals = editable && !locked ? live : data.totals;
  const title = docTitle(kind, doc);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setLine = (key, patch) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  const defaultVat = Number(settings['sales.vat_default'] ?? 2000);

  function addLine(product) {
    const line = product
      ? { product_id: product.id, label: product.label, description: product.description || '', quantity: '1', unit: product.unit || '', unit_price_cents: product.price_ht_cents, discount_pct: '', vat_rate: product.vat_rate }
      : { product_id: null, label: '', description: '', quantity: '1', unit: 'u', unit_price_cents: 0, discount_pct: '', vat_rate: defaultVat };
    setForm((f) => ({ ...f, lines: [...f.lines, { ...line, key: `n${++lineSeq}` }] }));
  }
  function moveLine(i, delta) {
    setForm((f) => {
      const lines = [...f.lines];
      const j = i + delta;
      if (j < 0 || j >= lines.length) return f;
      [lines[i], lines[j]] = [lines[j], lines[i]];
      return { ...f, lines };
    });
  }

  async function save(silent) {
    setBusy(true);
    try {
      apply(await api(`/sales/${kind}/${id}`, { method: 'PUT', body: toBody(form) }));
      if (!silent) toast('Enregistré.');
      return true;
    } catch (e) {
      setError(e);
      toast(e.message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function run(action, extra) {
    if (action.confirm && !window.confirm(`${action.label} ?\n\n${action.confirm}`)) return;
    if (dirty && !(await save(true))) return; // une action porte toujours sur ce qui est affiché
    setBusy(true);
    try {
      const d = await api(`/sales/${kind}/${id}/action`, { method: 'POST', body: { action: action.code, ...extra } });
      toast('C’est fait.');
      if (d.goto) navigate(`${KIND[d.goto.kind].path}/${d.goto.id}`);
      else apply(d);
      return true;
    } catch (e) {
      if (e.data?.goto) navigate(`${KIND[e.data.goto.kind].path}/${e.data.goto.id}`);
      toast(e.message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** E-mail : sur un brouillon de devis, on le marque d'abord comme envoyé (`first`), puis le message s'ouvre. */
  async function askEmail(a) {
    if (a.first && !(await run({ code: a.first, label: a.label, confirm: a.confirm }))) return;
    setAsking({ input: 'email' });
  }

  async function remove() {
    if (!window.confirm(`Supprimer « ${title} » ? La suppression est tracée dans le journal.`)) return;
    try {
      await api(`/e/${kind}/${id}`, { method: 'DELETE' });
      toast('Supprimé.');
      navigate(KIND[kind].path);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  const party = data.parties.client;
  return (
    <div className="page">
      <header className="page-head detail-head">
        <Link to={KIND[kind].path} className="btn btn-icon" aria-label="Retour à la liste"><Icon name="back" /></Link>
        <div className="detail-title">
          <h1>{title}</h1>
          <p className="muted">
            <Link to={`/fiches/${data.contact.id}`}>{data.contact.label}</Link>
            {data.contact.city && <> · {data.contact.city}</>}
            {doc.owner_name && <> · établi par {doc.owner_name}</>}
          </p>
        </div>
        <StatusPill status={status && { ...status, active: true }} />
        <span className="spacer" />
        <a className="btn" href={`/api/sales/${kind}/${id}/pdf`} target="_blank" rel="noreferrer" onClick={(e) => { if (dirty) { e.preventDefault(); toast('Enregistrez d’abord vos modifications : le PDF reprend la version enregistrée.', 'error'); } }}>
          <Icon name="file" size={16} /> PDF
        </a>
        {data.actions.map((a) => (
          <button key={a.code} type="button" className={`btn${a.style === 'primary' ? ' btn-primary' : ''}`} disabled={busy} onClick={() => (a.input === 'email' ? askEmail(a) : a.input ? setAsking(a) : run(a))}>{a.input === 'email' && <Icon name="mail" size={16} />}{a.input === 'email' ? ' ' : ''}{a.label}</button>
        ))}
        {data.deletable && <button type="button" className="btn btn-danger-ghost" disabled={busy} onClick={remove}><Icon name="trash" size={16} /> Supprimer</button>}
      </header>

      {!editable && data.frozen && (
        <p className="alert alert-info">
          {isQuote ? (doc.parent_id ? 'Cet avenant est figé depuis son envoi. Pour le corriger, rouvrez-le.' : 'Ce devis est figé depuis son envoi. Pour le corriger, rouvrez-le ou dupliquez-le.') : 'Ce document est émis : il ne se modifie plus. Une erreur se corrige par un avoir.'}
        </p>
      )}
      <ErrorBox error={error} />

      <div className="sales-layout">
        <section className="card">
          <div className="form-grid">
            <div className="field field-wide">
              <label htmlFor="doc-title">Objet</label>
              {editable ? <input id="doc-title" value={form.title} maxLength={190} onChange={(e) => set({ title: e.target.value })} /> : <p className="read">{doc.title || '—'}</p>}
            </div>
            {isQuote ? (
              <>
                <DateField id="doc-issue" label="Date du devis" value={form.issue_date} editable={editable} onChange={(v) => set({ issue_date: v })} />
                <DateField id="doc-valid" label="Valable jusqu’au" value={form.valid_until} editable={editable} onChange={(v) => set({ valid_until: v })} />
                {!doc.parent_id && <RetentionField value={form.retention_pct} editable={editable} onChange={(v) => set({ retention_pct: v })} />}
              </>
            ) : (
              <>
                <DateField id="doc-issue" label="Date d’émission" value={doc.issue_date} editable={false} empty="à l’émission" />
                {doc.kind === 'invoice' && <DateField id="doc-due" label="Échéance" value={form.due_date} editable={editable} empty="calculée à l’émission" onChange={(v) => set({ due_date: v })} />}
                {doc.kind === 'invoice' && !doc.is_deposit && (
                  <>
                    <RetentionField value={form.retention_pct} editable={editable} onChange={(v) => set({ retention_pct: v })} />
                    {num(form.retention_pct) > 0 && (
                      <DateField id="doc-retention-due" label="Retenue exigible le" value={editable ? form.retention_due : doc.retention_due} editable={editable} empty="un an après l’émission" onChange={(v) => set({ retention_due: v })} />
                    )}
                  </>
                )}
                {doc.paid_at && <DateField id="doc-paid" label="Payée le" value={doc.paid_at} editable={false} />}
              </>
            )}
          </div>

          <h2 className="section-title">Lignes</h2>
          {editable && !locked ? (
            <>
              <LinesEditor lines={form.lines} exempt={exempt} onChange={setLine} onMove={moveLine} onAdd={addLine}
                onRemove={(key) => setForm((f) => ({ ...f, lines: f.lines.filter((l) => l.key !== key) }))} />
              {deductions.length > 0 && (
                <>
                  <h3 className="section-title">Acomptes déduits</h3>
                  <LinesTable lines={deductions} exempt={exempt} />
                  <p className="help">Ces lignes sont calculées à partir des factures d’acompte émises sur le devis ; elles ne se modifient pas ici.</p>
                </>
              )}
            </>
          ) : (
            <>
              <LinesTable lines={data.lines} exempt={exempt} />
              {editable && locked && <p className="help">Les lignes d’une situation découlent de l’avancement saisi. Pour le corriger, supprimez ce brouillon et préparez de nouveau la situation depuis le devis.</p>}
            </>
          )}

          <div className="sales-foot">
            <div className="field sales-notes">
              <label htmlFor="doc-notes">Notes imprimées sur le document</label>
              {editable ? <textarea id="doc-notes" rows={3} value={form.notes} maxLength={5000} onChange={(e) => set({ notes: e.target.value })} /> : <p className="read pre">{doc.notes || '—'}</p>}
            </div>
            <Totals totals={totals} exempt={exempt} />
          </div>

          {editable && (
            <div className="form-actions">
              {dirty && <span className="muted small">Modifications non enregistrées</span>}
              <button type="button" className="btn btn-primary" disabled={!dirty || busy} onClick={() => save(false)}>Enregistrer</button>
            </div>
          )}
        </section>

        <aside className="sales-side">
          <section className="card">
            <h2>Client</h2>
            <p className="pre">
              <strong>{party.name}</strong>
              {party.attention ? `\nÀ l’attention de ${party.attention}` : ''}
              {party.address ? `\n${party.address}` : ''}
              {party.zip || party.city ? `\n${[party.zip, party.city].filter(Boolean).join(' ')}` : ''}
            </p>
            {!party.address && editable && <p className="help">Adresse absente : complétez la <Link to={`/fiches/${data.contact.id}`}>fiche</Link> avant d’envoyer.</p>}
            {data.frozen && <p className="help">Coordonnées figées telles qu’elles étaient à {isQuote ? 'l’envoi' : 'l’émission'}.</p>}
          </section>
          {!data.parties.seller.name && (
            <section className="card">
              <h2>Votre entreprise</h2>
              <p className="help">La raison sociale, l’adresse et le SIRET ne sont pas encore renseignés. Ils se saisissent dans Administration → Réglages et sont obligatoires pour émettre une facture.</p>
            </section>
          )}
          {data.payments && <Payments data={data} busy={busy} onRemove={(pay) => run({ code: 'unpay', label: `Supprimer le règlement de ${fmtEuro(pay.amount_cents)}`, confirm: 'Le reste dû de la facture sera recalculé. La suppression est tracée dans le journal.' }, { payment_id: pay.id })} />}
          {data.amendment && (
            <section className="card">
              <h2>Avenant n° {data.amendment.no}</h2>
              <p>au devis <Link to={`/devis/${links.parent.id}`}>{data.amendment.parent_number}</Link></p>
              <dl className="kv">
                <div><dt>Marché avant l’avenant</dt><dd>{fmtEuro(data.amendment.before_ht)} HT</dd></div>
                <div><dt>Cet avenant</dt><dd>{fmtEuro(doc.total_ht_cents)} HT</dd></div>
                <div className="kv-main"><dt>Marché après</dt><dd>{fmtEuro(data.amendment.after_ht)} HT</dd></div>
              </dl>
              <p className="help">Une fois accepté, ses lignes sont facturées avec le devis d’origine (situations ou facture). Une moins-value se saisit avec un prix négatif.</p>
            </section>
          )}
          {links.amendments?.length > 0 && (
            <section className="card">
              <h2>Avenants</h2>
              <ul className="simple-list">
                {links.amendments.map((a) => (
                  <li key={a.id}>
                    <Link to={`/devis/${a.id}`}>Avenant n° {a.amendment_no}</Link>
                    <StatusPill status={pill(a)} />
                    <p className="small muted">{fmtEuro(a.total_ht_cents)} HT{a.title ? ` · ${a.title}` : ''}</p>
                  </li>
                ))}
              </ul>
              {data.market && (
                <dl className="kv kv-sum">
                  <div><dt>Devis d’origine</dt><dd>{fmtEuro(data.market.base_ht)} HT</dd></div>
                  <div className="kv-main"><dt>Marché, avenants acceptés compris</dt><dd>{fmtEuro(data.market.total_ht)} HT</dd></div>
                </dl>
              )}
            </section>
          )}
          {data.retention && !data.payments && (
            <section className="card">
              <h2>Retenue de garantie</h2>
              <dl className="kv">
                <div><dt>Retenue ({fmtQty(data.retention.pct)} %)</dt><dd>{fmtEuro(data.retention.cents)}</dd></div>
                <div className="kv-main"><dt>À payer hors retenue</dt><dd>{fmtEuro(data.retention.payable_now)}</dd></div>
              </dl>
            </section>
          )}
          {data.deposits?.taken > 0 && (
            <section className="card">
              <h2>Acomptes</h2>
              <dl className="kv">
                <div><dt>{data.market ? 'Total du marché' : 'Total du devis'}</dt><dd>{fmtEuro(data.deposits.total)}</dd></div>
                <div><dt>Acomptes facturés</dt><dd>{fmtEuro(data.deposits.taken)}</dd></div>
                <div className="kv-main"><dt>Reste à facturer</dt><dd>{fmtEuro(data.deposits.room)}</dd></div>
              </dl>
            </section>
          )}
          {data.situation && data.situation.quote_ht > 0 && (
            <section className="card">
              <h2>Avancement du marché</h2>
              <Meter value={data.situation.cumul_ht} max={data.situation.quote_ht} label="Avancement facturé après cette situation" />
              <dl className="kv">
                <div><dt>Cette situation</dt><dd>{fmtEuro(data.situation.this_ht)} HT</dd></div>
                <div><dt>Cumul facturé</dt><dd>{fmtEuro(data.situation.cumul_ht)} HT</dd></div>
                <div><dt>Montant du marché</dt><dd>{fmtEuro(data.situation.quote_ht)} HT</dd></div>
              </dl>
            </section>
          )}
          {data.progress?.billed_ht > 0 && (
            <section className="card">
              <h2>Avancement facturé</h2>
              <Meter value={data.progress.billed_ht} max={data.progress.total_ht} label="Part du marché déjà facturée en situations" />
              <ul className="simple-list">
                {data.progress.lines.map((l) => <li key={l.id}><span>{l.label}{l.amendment_no ? <span className="tag"> avenant {l.amendment_no}</span> : null}</span><strong className="num">{fmtQty(l.pct)} %</strong></li>)}
              </ul>
            </section>
          )}
          <LinkedDocs links={links} />
          {data.portal && <ClientLink id={id} portal={data.portal} status={data.status} onChange={apply} />}
          <Emails kind={kind} id={id} tick={mailTick} />
          <section className="card">
            <h2>Suivi</h2>
            <dl className="kv">
              <div><dt>Créé le</dt><dd>{fmtDateTime(doc.created_at)}</dd></div>
              {doc.accepted_at && <div><dt>Accepté le</dt><dd>{fmtDateTime(doc.accepted_at)}</dd></div>}
              {doc.paid_at && <div><dt>Payée le</dt><dd>{fmtDateTime(doc.paid_at)}</dd></div>}
              <div><dt>N° interne</dt><dd>{doc.id}</dd></div>
            </dl>
          </section>
        </aside>
      </div>

      {asking?.input === 'payment' && (
        <PaymentModal doc={doc} retention={data.retention} methods={data.methods} onClose={() => setAsking(null)} onConfirm={(extra) => { const a = asking; setAsking(null); run(a, extra); }} />
      )}
      {asking?.input === 'retention' && (
        <RetentionDateModal doc={doc} onClose={() => setAsking(null)} onConfirm={(extra) => { const a = asking; setAsking(null); run(a, extra); }} />
      )}
      {asking?.input === 'situation' && (
        <SituationModal progress={data.progress} onClose={() => setAsking(null)} onConfirm={(extra) => { const a = asking; setAsking(null); run(a, extra); }} />
      )}
      {asking?.input === 'email' && (
        <EmailModal kind={kind} id={id} onClose={() => setAsking(null)} onSent={() => { setAsking(null); setMailTick((n) => n + 1); }} />
      )}
      {asking?.input === 'deposit' && (
        <DepositModal total={doc.total_ttc_cents} deposits={data.deposits} onClose={() => setAsking(null)} onConfirm={(extra) => { const a = asking; setAsking(null); run(a, extra); }} />
      )}
    </div>
  );
}

/** Retenue de garantie : pourcentage (5 % au plus) retenu sur chaque facture et exigible plus tard. */
function RetentionField({ value, editable, onChange }) {
  const pct = value === '' ? 0 : num(value);
  const bad = !Number.isFinite(pct) || pct < 0 || pct > 5;
  if (!editable) {
    if (!(pct > 0)) return null;
    return <div className="field"><span className="field-label">Retenue de garantie</span><p className="read">{fmtQty(pct)} %</p></div>;
  }
  return (
    <div className="field">
      <label htmlFor="doc-retention">Retenue de garantie (%)</label>
      <input id="doc-retention" className="num" inputMode="decimal" placeholder="0" value={value} aria-invalid={bad} aria-describedby="doc-retention-help" onChange={(e) => onChange(e.target.value)} />
      <p className={bad ? 'field-error' : 'help'} id="doc-retention-help">{bad ? 'Entre 0 et 5 %.' : '5 % au plus. Laissez vide s’il n’y en a pas.'}</p>
    </div>
  );
}

function DateField({ id, label, value, editable, onChange, empty = '—' }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {editable ? <DateInput id={id} value={value || ''} onChange={onChange} /> : <p className="read" id={id}>{value ? fmtDateTime(value) : <span className="muted">{empty}</span>}</p>}
    </div>
  );
}

function Totals({ totals, exempt }) {
  return (
    <dl className="totals" aria-label="Totaux">
      <div><dt>Total HT</dt><dd>{fmtEuro(totals.ht)}</dd></div>
      {!exempt && totals.byRate.filter((r) => r.rate > 0 || totals.byRate.length > 1).map((r) => (
        <div key={r.rate} className="totals-vat"><dt>TVA {fmtRate(r.rate)}</dt><dd>{fmtEuro(r.vat)}</dd></div>
      ))}
      <div className="totals-main"><dt>{exempt ? 'Net à payer' : 'Total TTC'}</dt><dd>{fmtEuro(totals.ttc)}</dd></div>
      {exempt && <p className="help">TVA non applicable, art. 293 B du CGI.</p>}
    </dl>
  );
}

function LinesTable({ lines, exempt }) {
  const hasDiscount = lines.some((l) => Number(l.discount_pct) > 0);
  if (!lines.length) return <p className="muted">Aucune ligne.</p>;
  return (
    <div className="table-wrap">
      <table className="grid lines-read">
        <thead>
          <tr>
            <th>Désignation</th><th className="num">Qté</th><th>Unité</th><th className="num">P.U. HT</th>
            {hasDiscount && <th className="num">Remise</th>}
            {!exempt && <th className="num">TVA</th>}
            <th className="num">Total HT</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id}>
              <td><strong>{l.label}</strong>{l.description && <p className="small muted pre">{l.description}</p>}</td>
              <td className="num">{fmtQty(l.quantity)}</td>
              <td>{l.unit}</td>
              <td className="num">{fmtEuro(l.unit_price_cents)}</td>
              {hasDiscount && <td className="num">{Number(l.discount_pct) > 0 ? `${fmtQty(l.discount_pct)} %` : ''}</td>}
              {!exempt && <td className="num">{fmtRate(l.vat_rate)}</td>}
              <td className="num">{fmtEuro(l.total_ht_cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LinesEditor({ lines, exempt, onChange, onMove, onAdd, onRemove }) {
  const [products, setProducts] = useState([]);
  useEffect(() => {
    api('/e/products', { query: { pageSize: 200, sort: 'label', dir: 'asc' } }).then((d) => setProducts(d.rows.filter((p) => p.active))).catch(() => {});
  }, []);
  return (
    <>
      <div className={`lines${exempt ? ' lines-novat' : ''}`}>
        {lines.map((l, i) => {
          const n = i + 1;
          const badQty = !(num(l.quantity) > 0);
          return (
            <div className="line" key={l.key} role="group" aria-label={`Ligne ${n}`}>
              <div className="line-label">
                <input aria-label={`Désignation, ligne ${n}`} value={l.label} maxLength={255} placeholder={`Désignation de la ligne ${n}`} onChange={(e) => onChange(l.key, { label: e.target.value })} />
                <div className="line-tools">
                  <button type="button" className="btn-icon" aria-label={`Monter la ligne ${n}`} disabled={i === 0} onClick={() => onMove(i, -1)}><Icon name="up" size={16} /></button>
                  <button type="button" className="btn-icon" aria-label={`Descendre la ligne ${n}`} disabled={i === lines.length - 1} onClick={() => onMove(i, 1)}><Icon name="down" size={16} /></button>
                  <button type="button" className="btn-icon" aria-label={`Supprimer la ligne ${n}`} onClick={() => onRemove(l.key)}><Icon name="trash" size={16} /></button>
                </div>
                <textarea aria-label={`Description, ligne ${n}`} rows={l.description ? 2 : 1} value={l.description} maxLength={2000} placeholder="Description (facultative)" onChange={(e) => onChange(l.key, { description: e.target.value })} />
              </div>
              <label><span className="line-lab">Qté</span>
                <input className="num" inputMode="decimal" aria-label={`Quantité, ligne ${n}`} aria-invalid={badQty} value={l.quantity} onChange={(e) => onChange(l.key, { quantity: e.target.value })} />
              </label>
              <label><span className="line-lab">Unité</span>
                <select aria-label={`Unité, ligne ${n}`} value={l.unit} onChange={(e) => onChange(l.key, { unit: e.target.value })}>
                  <option value="">—</option>
                  {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </label>
              <label><span className="line-lab">P.U. HT (€)</span>
                <MoneyInput aria-label={`Prix unitaire hors taxes, ligne ${n}`} aria-invalid={typeof l.unit_price_cents !== 'number'} value={l.unit_price_cents} onChange={(c) => onChange(l.key, { unit_price_cents: c })} />
              </label>
              <label><span className="line-lab">Remise %</span>
                <input className="num" inputMode="decimal" aria-label={`Remise en pour cent, ligne ${n}`} value={l.discount_pct} placeholder="0" onChange={(e) => onChange(l.key, { discount_pct: e.target.value })} />
              </label>
              {!exempt && (
                <label><span className="line-lab">TVA</span>
                  <select aria-label={`TVA, ligne ${n}`} value={l.vat_rate} onChange={(e) => onChange(l.key, { vat_rate: Number(e.target.value) })}>
                    {VAT_RATES.map((r) => <option key={r} value={r}>{fmtRate(r)}</option>)}
                  </select>
                </label>
              )}
              <div className="line-total"><span className="line-lab">Total HT</span><strong className="num">{fmtEuro(lineTotal(l))}</strong></div>
            </div>
          );
        })}
        {lines.length === 0 && <p className="muted lines-empty">Aucune ligne pour le moment.</p>}
      </div>
      <div className="lines-add">
        <button type="button" className="btn" onClick={() => onAdd(null)}><Icon name="plus" size={16} /> Ligne libre</button>
        {products.length > 0 && (
          <select aria-label="Ajouter un article du catalogue" value="" onChange={(e) => { const p = products.find((x) => x.id === Number(e.target.value)); if (p) onAdd(p); }}>
            <option value="">Ajouter depuis le catalogue…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.label} — {fmtEuro(p.price_ht_cents)} / {p.unit}</option>)}
          </select>
        )}
      </div>
    </>
  );
}

function LinkedDocs({ links }) {
  const items = [];
  if (links.parent) items.push({ key: 'p', to: `/devis/${links.parent.id}`, label: `Devis ${links.parent.number}`, note: 'devis d’origine de cet avenant' });
  if (links.quote) items.push({ key: 'q', to: `/devis/${links.quote.id}`, label: `Devis ${links.quote.number}`, note: 'à l’origine de cette facture' });
  if (links.credit_of) items.push({ key: 'o', to: `/factures/${links.credit_of.id}`, label: `Facture ${links.credit_of.number}`, note: 'corrigée par cet avoir' });
  for (const i of [...(links.invoices || []), ...(links.credits || [])]) {
    items.push({ key: `i${i.id}`, to: `/factures/${i.id}`, label: `${i.kind === 'credit' ? 'Avoir' : i.is_deposit ? 'Acompte' : i.situation_no ? `Situation n° ${i.situation_no} —` : 'Facture'} ${i.number || '(brouillon)'}`, amount: i.total_ttc_cents, status: pill(i) });
  }
  if (!items.length) return null;
  return (
    <section className="card">
      <h2>Documents liés</h2>
      <ul className="simple-list">
        {items.map((it) => (
          <li key={it.key}>
            <Link to={it.to}>{it.label}</Link>
            {it.status ? <StatusPill status={it.status} /> : null}
            <p className="small muted">{it.note || `${fmtEuro(it.amount)} TTC`}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const MAIL_STATUS = { sent: 'Envoyé', test: 'Essai', failed: 'Échec' };

/** E-mails déjà partis pour ce document (rien n'est affiché tant qu'il n'y en a aucun). */
/** Espace client du devis : lien à transmettre, et signature une fois le devis accepté en ligne. */
function ClientLink({ id, portal, status, onChange }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!portal.enabled) return null;
  const url = portal.token ? `${window.location.origin}/c/${portal.token}` : null;
  async function create(renew) {
    setBusy(true);
    try {
      onChange(await api(`/sales/quotes/${id}/link`, { method: 'POST', body: { renew } }));
      toast(renew ? 'Nouveau lien créé : l’ancien ne fonctionne plus.' : 'Lien client créé.');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast('Lien copié.');
    } catch {
      toast('Copie impossible : sélectionnez le lien à la main.', 'error');
    }
  }
  const draft = status?.code === 'brouillon';
  return (
    <section className="card">
      <h2>Espace client</h2>
      {portal.signed && (
        <div className="portal-signed">
          <p><span className="tag mail-sent">Signé en ligne</span> par <strong>{portal.signed.name}</strong></p>
          <p className="small muted">le {fmtDateTime(portal.signed.at)}</p>
          <SignatureSvg strokes={portal.signed.strokes} />
        </div>
      )}
      {url ? (
        <>
          <p className="small muted">{draft ? 'Le devis est en brouillon : le lien affiche un message d’attente.' : 'Le client consulte, signe et suit ses factures depuis ce lien.'}</p>
          <input type="text" readOnly className="portal-url" value={url} aria-label="Lien client" onFocus={(e) => e.target.select()} />
          <div className="portal-url-actions">
            <button type="button" className="btn btn-small btn-primary" onClick={copy}>Copier</button>
            <a className="btn btn-small" href={url} target="_blank" rel="noopener">Ouvrir</a>
            <button type="button" className="btn btn-small" disabled={busy || draft} onClick={() => create(true)} title="L’ancien lien cessera de fonctionner">Renouveler</button>
          </div>
        </>
      ) : draft ? (
        <p className="small muted">Le lien client se crée une fois le devis envoyé.</p>
      ) : (
        <CreateLink busy={busy} onCreate={() => create(false)} />
      )}
    </section>
  );
}
function CreateLink({ busy, onCreate }) {
  const { can } = useApp();
  if (!can('quotes.write') && !can('sales.send')) return <p className="small muted">Le lien client est réservé aux personnes qui gèrent ce devis.</p>;
  return (
    <>
      <p className="small muted">Créez un lien pour que le client consulte et signe ce devis en ligne.</p>
      <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={onCreate}>Créer le lien client</button>
    </>
  );
}

function Emails({ kind, id, tick }) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let alive = true;
    api(`/sales/${kind}/${id}/email`).then((d) => alive && setRows(d.history || [])).catch(() => alive && setRows([]));
    return () => { alive = false; };
  }, [kind, id, tick]);
  if (!rows.length) return null;
  return (
    <section className="card">
      <h2>E-mails</h2>
      <ul className="simple-list mails">
        {rows.map((m) => (
          <li key={m.id}>
            <span>{fmtDateTime(m.created_at)}{m.author ? ` · ${m.author}` : ''}</span>
            <span className={`tag mail-${m.status}`}>{MAIL_STATUS[m.status]}</span>
            <p className="small muted">
              {m.status === 'test' && m.sent_to !== m.to_addr ? <>Parti vers {m.sent_to} (prévu : {m.to_addr})</> : <>À {m.to_addr}</>}
              {m.cc ? ` · copie : ${m.cc}` : ''}
            </p>
            <p className="small">{m.subject}</p>
            {m.status === 'failed' && m.error && <p className="small due">{m.error}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Le message est toujours relu avant de partir : destinataire, objet et texte sont proposés, tout reste modifiable. */
function EmailModal({ kind, id, onClose, onSent }) {
  const toast = useToast();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({ to: '', cc: '', subject: '', body: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/sales/${kind}/${id}/email`).then((d) => { setInfo(d); if (d.draft) setForm({ to: d.draft.to, cc: d.draft.cc, subject: d.draft.subject, body: d.draft.body }); }).catch(setError);
  }, [kind, id]);
  const set = (name) => (e) => setForm((f) => ({ ...f, [name]: e.target.value }));
  const title = info?.draft?.reminder ? 'Relancer par e-mail' : 'Envoyer par e-mail';

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const d = await api(`/sales/${kind}/${id}/email`, { method: 'POST', body: form });
      toast(d.message);
      onSent();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const mail = info?.mail;
  const ready = !!info?.can_send && !!mail?.ready;
  return (
    <Modal title={title} onClose={onClose} wide>
      {error && <ErrorBox error={error} />}
      {!info && !error && <Spinner />}
      {info && !info.can_send && <p className="alert alert-warn">{info.blocked || 'Votre rôle ne permet pas d’envoyer ce document par e-mail.'}</p>}
      {info?.can_send && !mail.ready && <p className="alert alert-warn">{mail.problem}</p>}
      {ready && mail.mode === 'test' && (
        <p className="alert alert-info">
          <strong>Mode test.</strong> Le message partira vers <strong>{mail.test_recipient}</strong>, pas vers le client. Le mode réel s’active dans Administration → Réglages.
        </p>
      )}
      {info?.can_send && (
        <form className="form-grid form-single" onSubmit={submit}>
          <div className="field">
            <label htmlFor="mail-to">Destinataire</label>
            <input id="mail-to" type="text" inputMode="email" autoComplete="off" required value={form.to} onChange={set('to')} aria-describedby="mail-to-help" />
            <p className="help" id="mail-to-help">{form.to ? 'Plusieurs adresses possibles, séparées par une virgule.' : 'La fiche du client n’a pas d’adresse e-mail : saisissez-la ici.'}</p>
          </div>
          <div className="field">
            <label htmlFor="mail-cc">Copie (facultative)</label>
            <input id="mail-cc" type="text" inputMode="email" autoComplete="off" value={form.cc} onChange={set('cc')} />
          </div>
          <div className="field">
            <label htmlFor="mail-subject">Objet</label>
            <input id="mail-subject" required maxLength={200} value={form.subject} onChange={set('subject')} />
          </div>
          <div className="field">
            <label htmlFor="mail-body">Message</label>
            <textarea id="mail-body" rows={11} required maxLength={10000} value={form.body} onChange={set('body')} />
          </div>
          <p className="help"><Icon name="file" size={14} /> Pièce jointe : <a href={`/api/sales/${kind}/${id}/pdf`} target="_blank" rel="noreferrer">{info.draft.attachment}</a></p>
          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose}>Annuler</button>
            <button type="submit" className="btn btn-primary" disabled={!ready || busy}>{busy ? 'Envoi…' : mail.mode === 'test' ? 'Envoyer (essai)' : 'Envoyer'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Règlements d'une facture émise : ce qui est dû, ce qui a été reçu, ce qui reste. */
function Payments({ data, busy, onRemove }) {
  const { doc, payments, credited } = data;
  const balance = doc.balance_cents ?? 0;
  return (
    <section className="card">
      <h2>Règlements</h2>
      {payments.length === 0 ? <p className="muted">Aucun règlement enregistré.</p> : (
        <ul className="simple-list payments">
          {payments.map((p) => (
            <li key={p.id}>
              <span>{fmtDateTime(p.paid_on)} · {p.method_label}</span>
              <span className="nowrap">
                <strong className="num">{fmtEuro(p.amount_cents)}</strong>
                {data.can_unpay && <button type="button" className="btn-icon" disabled={busy} aria-label={`Supprimer le règlement de ${fmtEuro(p.amount_cents)} du ${fmtDateTime(p.paid_on)}`} onClick={() => onRemove(p)}><Icon name="trash" size={14} /></button>}
              </span>
              {p.reference && <p className="small muted">{p.reference}</p>}
            </li>
          ))}
        </ul>
      )}
      <dl className="kv kv-sum">
        <div><dt>Total TTC</dt><dd>{fmtEuro(doc.total_ttc_cents)}</dd></div>
        {credited > 0 && <div><dt>Avoirs</dt><dd>{fmtEuro(-credited)}</dd></div>}
        <div><dt>Déjà réglé</dt><dd>{fmtEuro(-doc.paid_cents)}</dd></div>
        <div className="kv-main"><dt>{balance < 0 ? 'Trop-perçu à rembourser' : 'Reste dû'}</dt><dd className={balance > 0 ? 'due' : ''}>{fmtEuro(Math.abs(balance))}</dd></div>
        {data.retention && data.retention.held > 0 && (
          <>
            <div><dt>dont retenue de garantie ({fmtQty(data.retention.pct)} %)</dt><dd>{fmtEuro(data.retention.held)}</dd></div>
            <div><dt>Retenue exigible le</dt><dd>{data.retention.due ? fmtDateTime(data.retention.due) : '—'}</dd></div>
            <div className="kv-main"><dt>À payer maintenant</dt><dd>{fmtEuro(data.retention.payable_now)}</dd></div>
          </>
        )}
      </dl>
    </section>
  );
}

function PaymentModal({ doc, retention, methods, onClose, onConfirm }) {
  const today = localToday();
  // Par défaut : ce qui est à payer maintenant (hors retenue de garantie), ou la retenue s'il ne reste qu'elle.
  const [amount, setAmount] = useState(retention && retention.payable_now > 0 ? retention.payable_now : doc.balance_cents);
  const [date, setDate] = useState(today);
  const [method, setMethod] = useState('virement');
  const [reference, setReference] = useState('');
  const valid = Number.isInteger(amount) && amount > 0 && amount <= doc.balance_cents;
  return (
    <Modal title="Enregistrer un règlement" onClose={onClose}>
      <form className="form-grid form-single" onSubmit={(e) => { e.preventDefault(); if (valid) onConfirm({ amount_cents: amount, date, method, reference }); }}>
        <div className="field">
          <label htmlFor="pay-amount">Montant reçu (€)</label>
          <MoneyInput id="pay-amount" value={amount} onChange={setAmount} aria-invalid={!valid} aria-describedby="pay-amount-help" />
          <p className="help" id="pay-amount-help">
            Reste dû : {fmtEuro(doc.balance_cents)}{retention && retention.held > 0 ? ` (dont ${fmtEuro(retention.held)} de retenue de garantie)` : ''}.{' '}
            {Number.isInteger(amount) && amount > doc.balance_cents ? <span className="due">Le montant dépasse le reste dû.</span>
              : valid && amount < doc.balance_cents ? `Après ce règlement, il restera ${fmtEuro(doc.balance_cents - amount)}.` : valid ? 'La facture sera soldée.' : ''}
          </p>
        </div>
        <div className="field">
          <label htmlFor="pay-date">Date du règlement</label>
          <DateInput id="pay-date" required min={doc.issue_date || undefined} max={today} value={date} onChange={setDate} />
        </div>
        <div className="field">
          <label htmlFor="pay-method">Mode de règlement</label>
          <select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value)}>
            {(methods || []).map((m) => <option key={m.value} value={m.value}>{m.label.charAt(0).toUpperCase() + m.label.slice(1)}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="pay-ref">Référence (facultative)</label>
          <input id="pay-ref" value={reference} maxLength={120} placeholder="N° de chèque, libellé du virement…" onChange={(e) => setReference(e.target.value)} />
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button type="submit" className="btn btn-primary" disabled={!valid}>Enregistrer le règlement</button>
        </div>
      </form>
    </Modal>
  );
}

/** Barre d'avancement accessible (valeur et pourcentage lisibles sans la couleur). */
function Meter({ value, max, label }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 1000) / 10)) : 0;
  return (
    <div className="meter" role="img" aria-label={`${label} : ${fmtQty(pct)} %`}>
      <div className="meter-track"><div className="meter-fill" style={{ width: `${pct}%` }} /></div>
      <strong>{fmtQty(pct)} %</strong>
    </div>
  );
}

/** Avancement cumulé voulu pour chaque ligne du devis. La situation facturera la différence avec le déjà facturé. */
function SituationModal({ progress, onClose, onConfirm }) {
  const [values, setValues] = useState(() => Object.fromEntries(progress.lines.map((l) => [l.id, fmtQty(l.pct)])));
  const [all, setAll] = useState('');
  const rows = progress.lines.map((l) => {
    const pct = num(values[l.id]);
    const okPct = Number.isFinite(pct) && pct >= l.pct && pct <= 100;
    return { ...l, value: pct, ok: okPct, amount: okPct ? Math.round((l.total_ht_cents * pct) / 100) - Math.round((l.total_ht_cents * l.pct) / 100) : 0 };
  });
  const valid = rows.every((r) => r.ok) && rows.some((r) => r.value > r.pct);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const cumul = progress.billed_ht + total;
  function applyAll() {
    const pct = num(all);
    if (!Number.isFinite(pct)) return;
    // Une ligne déjà plus avancée que la valeur demandée garde son avancement : on ne « défacture » pas.
    setValues(Object.fromEntries(progress.lines.map((l) => [l.id, fmtQty(Math.min(100, Math.max(l.pct, pct)))])));
  }
  return (
    <Modal title="Facture de situation" onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); if (valid) onConfirm({ progress: Object.fromEntries(rows.map((r) => [r.id, r.value])) }); }}>
        <p className="help">Indiquez l’avancement <strong>cumulé</strong> de chaque ligne (par exemple 60 si la ligne est faite à 60 %). La facture portera seulement ce qui n’a pas encore été facturé ; les acomptes émis sont déduits au prorata.</p>
        <div className="situation-all">
          <label htmlFor="sit-all">Même avancement pour toutes les lignes (%)</label>
          <input id="sit-all" className="num" inputMode="decimal" value={all} onChange={(e) => setAll(e.target.value)} />
          <button type="button" className="btn btn-small" onClick={applyAll} disabled={!Number.isFinite(num(all))}>Appliquer</button>
        </div>
        <div className="table-wrap">
          <table className="grid situation-grid">
            <thead>
              <tr><th>Ligne du devis</th><th className="num">Montant HT</th><th className="num">Déjà facturé</th><th className="num">Avancement cumulé (%)</th><th className="num">Cette situation</th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id}>
                  <td className="situation-label">{r.label}{r.amendment_no ? <span className="tag"> avenant {r.amendment_no}</span> : null}</td>
                  <td className="num" data-label="Montant HT">{fmtEuro(r.total_ht_cents)}</td>
                  <td className="num" data-label="Déjà facturé">{fmtQty(r.pct)} %</td>
                  <td className="num" data-label="Avancement cumulé (%)">
                    <input className="num" inputMode="decimal" aria-label={`Avancement cumulé en pour cent, ligne ${i + 1} : ${r.label}`} aria-invalid={!r.ok} value={values[r.id]} disabled={r.pct >= 100}
                      onChange={(e) => setValues((v) => ({ ...v, [r.id]: e.target.value }))} />
                  </td>
                  <td className="num" data-label="Cette situation">{r.amount ? fmtEuro(r.amount) : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.some((r) => !r.ok) && <p className="field-error">L’avancement d’une ligne doit être compris entre son « déjà facturé » et 100 %.</p>}
        <p className="situation-sum">
          Cette situation : <strong>{fmtEuro(total)} HT</strong> avant déduction des acomptes
          {progress.total_ht > 0 && <> · cumul facturé : {fmtEuro(cumul)} sur {fmtEuro(progress.total_ht)} HT ({fmtQty(Math.round((cumul / progress.total_ht) * 1000) / 10)} %)</>}
        </p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button type="submit" className="btn btn-primary" disabled={!valid}>Préparer la facture de situation</button>
        </div>
      </form>
    </Modal>
  );
}

function RetentionDateModal({ doc, onClose, onConfirm }) {
  const [date, setDate] = useState(doc.retention_due || '');
  return (
    <Modal title="Retenue de garantie" onClose={onClose}>
      <form className="form-grid form-single" onSubmit={(e) => { e.preventDefault(); if (date) onConfirm({ date }); }}>
        <div className="field">
          <label htmlFor="ret-date">Date d’exigibilité de la retenue</label>
          <DateInput id="ret-date" required min={doc.issue_date || undefined} value={date} onChange={setDate} aria-describedby="ret-help" />
          <p className="help" id="ret-help">En principe un an après la réception des travaux. Retenue : {fmtEuro(doc.retention_cents)}. Si le client la règle plus tôt, enregistrez simplement le règlement.</p>
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button type="submit" className="btn btn-primary" disabled={!date}>Enregistrer la date</button>
        </div>
      </form>
    </Modal>
  );
}

function DepositModal({ total, deposits, onClose, onConfirm }) {
  const [mode, setMode] = useState('percent');
  const [percent, setPercent] = useState('30');
  const [amount, setAmount] = useState(null);
  const room = deposits?.room ?? total;
  const pct = num(percent);
  const estimate = mode === 'percent' ? (Number.isFinite(pct) ? Math.round((total * pct) / 100) : null) : amount;
  const valid = Number.isInteger(estimate) && estimate > 0 && estimate < room && (mode === 'amount' || (pct > 0 && pct < 100));
  return (
    <Modal title="Facture d’acompte" onClose={onClose}>
      <form className="form-grid form-single" onSubmit={(e) => { e.preventDefault(); if (valid) onConfirm(mode === 'percent' ? { percent: pct } : { amount_cents: amount }); }}>
        <fieldset className="radio-row">
          <legend>Calcul de l’acompte</legend>
          <label className="check"><input type="radio" name="dep-mode" checked={mode === 'percent'} onChange={() => setMode('percent')} /><span>En pourcentage du devis</span></label>
          <label className="check"><input type="radio" name="dep-mode" checked={mode === 'amount'} onChange={() => setMode('amount')} /><span>Montant TTC</span></label>
        </fieldset>
        {mode === 'percent' ? (
          <div className="field">
            <label htmlFor="dep-percent">Pourcentage (%)</label>
            <input id="dep-percent" className="num" inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} aria-describedby="dep-help" />
          </div>
        ) : (
          <div className="field">
            <label htmlFor="dep-amount">Montant TTC (€)</label>
            <MoneyInput id="dep-amount" value={amount} onChange={setAmount} aria-describedby="dep-help" />
          </div>
        )}
        <p className="help" id="dep-help">
          Devis : {fmtEuro(total)} TTC{deposits?.taken > 0 ? ` · déjà en acompte : ${fmtEuro(deposits.taken)}` : ''}.{' '}
          {Number.isInteger(estimate) && estimate >= room ? <span className="due">L’acompte doit rester inférieur à {fmtEuro(room)}.</span>
            : valid ? `Acompte d’environ ${fmtEuro(estimate)} TTC ; il restera ${fmtEuro(room - estimate)} à facturer.` : ''}
        </p>
        <p className="help">La facture d’acompte est créée en brouillon : vous pourrez la relire avant de l’émettre. Elle sera déduite automatiquement de la facture de solde.</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button type="submit" className="btn btn-primary" disabled={!valid}>Préparer la facture d’acompte</button>
        </div>
      </form>
    </Modal>
  );
}

// ───────────────────────────── Onglet de la fiche ─────────────────────────────
export function ContactSales({ contact }) {
  const { can } = useApp();
  const create = useCreate();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api(`/sales/contact/${contact.id}`).then(setData).catch(setError);
  }, [contact.id]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Spinner />;
  const block = (kind, rows, label) => (
    <>
      <div className="tab-head">
        <h3>{label}</h3>
        {can(KIND[kind].write) && <button type="button" className="btn btn-small" onClick={() => create(kind, contact.id, null)}><Icon name="plus" size={14} /> {KIND[kind].newLabel}</button>}
      </div>
      {rows.length === 0 ? <p className="muted">Aucun {KIND[kind].one === 'devis' ? 'devis' : 'document'} pour cette fiche.</p> : (
        <ul className="simple-list">
          {rows.map((r) => (
            <li key={r.id}>
              <Link to={`${KIND[kind].path}/${r.id}`}>{docTitle(kind, r)}</Link>
              <StatusPill status={pill(r)} />
              <p className="small muted">
                {[r.title, r.issue_date && fmtDateTime(r.issue_date), `${fmtEuro(r.total_ttc_cents)} TTC`, r.balance_cents > 0 && r.balance_cents !== r.total_ttc_cents && `reste dû ${fmtEuro(r.balance_cents)}`, r.due_date && ['emise', 'partielle'].includes(r.status_code) && `échéance ${fmtDateTime(r.due_date)}`].filter(Boolean).join(' · ')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
  return (
    <div className="contact-sales">
      {block('quotes', data.quotes, 'Devis')}
      {block('invoices', data.invoices, 'Factures et avoirs')}
    </div>
  );
}
