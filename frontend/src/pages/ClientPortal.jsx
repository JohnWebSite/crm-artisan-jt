// Espace client : page publique ouverte par le lien d'un devis. Pas de session, pas de menu : seulement ce devis.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { fmtEuro, fmtQty, fmtRate } from '../money';

const frDay = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const frDayTime = (d) => (d ? new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

/** Tracé d'une signature (traits en coordonnées 1000 × 300). */
export function SignatureSvg({ strokes, className = '' }) {
  return (
    <svg className={`sig-svg ${className}`} viewBox="0 0 1000 300" role="img" aria-label="Signature du client">
      {(strokes || []).map((s, i) => <polyline key={i} points={s.map((p) => p.join(',')).join(' ')} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />)}
    </svg>
  );
}

/** Cadre de signature au doigt, au stylet ou à la souris. `onChange(traits)` à chaque trait terminé. */
function SignaturePad({ strokes, onChange, disabled }) {
  const ref = useRef(null);
  const current = useRef(null);
  const [live, setLive] = useState(null);
  const point = (e) => {
    const r = ref.current.getBoundingClientRect();
    return [Math.max(0, Math.min(1000, Math.round(((e.clientX - r.left) / r.width) * 1000))), Math.max(0, Math.min(300, Math.round(((e.clientY - r.top) / r.height) * 300)))];
  };
  const down = (e) => {
    if (disabled) return;
    e.preventDefault();
    ref.current.setPointerCapture(e.pointerId);
    current.current = [point(e)];
    setLive(current.current);
  };
  const move = (e) => {
    if (!current.current) return;
    const p = point(e);
    const last = current.current[current.current.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 4) return;
    current.current = [...current.current, p];
    setLive(current.current);
  };
  const up = () => {
    if (!current.current) return;
    const done = current.current;
    current.current = null;
    setLive(null);
    if (done.length >= 2) onChange([...strokes, done]);
  };
  const all = live ? [...strokes, live] : strokes;
  return (
    <div className={`sig-pad${disabled ? ' sig-pad-off' : ''}`}>
      <svg ref={ref} viewBox="0 0 1000 300" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} role="img" aria-label="Cadre de signature : tracez votre signature">
        <line x1="60" y1="235" x2="940" y2="235" stroke="#c7d0dc" strokeWidth="2" strokeDasharray="8 8" />
        {all.map((s, i) => <polyline key={i} points={s.map((p) => p.join(',')).join(' ')} fill="none" stroke="#0f1f40" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />)}
      </svg>
      {!all.length && <span className="sig-hint">Signez ici, au doigt ou à la souris</span>}
      {strokes.length > 0 && !disabled && <button type="button" className="btn btn-small sig-clear" onClick={() => onChange([])}>Effacer</button>}
    </div>
  );
}

export default function ClientPortal({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [strokes, setStrokes] = useState([]);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState(null);
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState('');
  const base = `/public/quote/${token}`;

  useEffect(() => {
    api(base).then((d) => { setData(d); document.title = `${d.doc.amendment ? 'Avenant' : 'Devis'} ${d.doc.number || ''} · ${d.seller.name || ''}`; }).catch(setError);
  }, [base]);

  async function send(path, body) {
    setBusy(true);
    setFormError(null);
    try {
      setData(await api(`${base}/${path}`, { method: 'POST', body }));
      setRefusing(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setFormError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="portal"><main className="portal-main"><section className="card portal-card portal-msg">
        <h1>{error.status === 404 ? 'Lien non valable' : 'Devis indisponible'}</h1>
        <p>{error.message}</p>
      </section></main></div>
    );
  }
  if (!data) return <div className="portal"><main className="portal-main"><p className="muted">Chargement…</p></main></div>;

  const { seller, client, doc, lines, totals, status } = data;
  const kindLabel = doc.amendment ? 'Avenant' : 'Devis';
  const hasDiscount = lines.some((l) => Number(l.discount_pct) > 0);
  const ready = name.trim().length >= 3 && agree && strokes.length > 0;

  return (
    <div className="portal">
      <header className="portal-top">
        <div className="portal-brand"><span className="brand-mark" aria-hidden="true">{(seller.name || 'E').trim().charAt(0).toUpperCase()}</span><strong>{seller.name || 'Votre artisan'}</strong></div>
        <p className="portal-contact">{[seller.phone, seller.email].filter(Boolean).join(' · ')}</p>
      </header>

      <main className="portal-main">
        {status.code === 'accepte' && (
          <section className="portal-banner portal-ok" role="status">
            <strong>{kindLabel} accepté{data.signed ? ` · signé en ligne le ${frDayTime(data.signed.at)}` : data.accepted_at ? ` le ${frDayTime(data.accepted_at)}` : ''}</strong>
            <span>Merci pour votre confiance. Nous revenons vers vous pour planifier l’intervention.</span>
          </section>
        )}
        {status.code === 'refuse' && <section className="portal-banner portal-no" role="status"><strong>{kindLabel} refusé</strong><span>Si c’est une erreur, contactez-nous : nous pouvons vous transmettre un nouveau devis.</span></section>}
        {data.expired && <section className="portal-banner portal-warn" role="status"><strong>La validité de ce devis est dépassée</strong><span>Contactez-nous pour l’actualiser avant de le signer.</span></section>}

        <section className="card portal-card">
          <div className="portal-head">
            <div>
              <p className="portal-kind">{kindLabel}{doc.number ? ` n° ${doc.number}` : ''}</p>
              <h1>{doc.title || 'Votre devis'}</h1>
              <p className="muted">{doc.issue_date ? `Établi le ${frDay(doc.issue_date)}` : ''}{doc.valid_until ? ` · valable jusqu’au ${frDay(doc.valid_until)}` : ''}</p>
              {doc.amendment && <p className="muted">Avenant n° {doc.amendment.no} au devis {doc.amendment.parent_number}</p>}
            </div>
            <a className="btn" href={`/api${base}/pdf`} target="_blank" rel="noopener">Télécharger le PDF</a>
          </div>

          <div className="portal-parties">
            <div><h2>Entreprise</h2><p><strong>{seller.name}</strong></p><p className="pre">{seller.address}</p></div>
            <div><h2>Client</h2><p><strong>{client.name}</strong></p>{client.attention && <p>À l’attention de {client.attention}</p>}<p>{client.address}</p><p>{[client.zip, client.city].filter(Boolean).join(' ')}</p></div>
          </div>

          <div className="table-wrap">
            <table className="grid portal-lines">
              <thead><tr><th>Désignation</th><th className="num">Qté</th><th className="num">P.U. HT</th>{hasDiscount && <th className="num">Remise</th>}{!data.vat_exempt && <th className="num">TVA</th>}<th className="num">Total HT</th></tr></thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={i}>
                    <td><strong>{l.label}</strong>{l.description && <p className="small muted pre">{l.description}</p>}</td>
                    <td className="num nowrap">{fmtQty(l.quantity)} {l.unit}</td>
                    <td className="num nowrap">{fmtEuro(l.unit_price_cents)}</td>
                    {hasDiscount && <td className="num nowrap">{Number(l.discount_pct) > 0 ? `${fmtQty(l.discount_pct)} %` : ''}</td>}
                    {!data.vat_exempt && <td className="num nowrap">{fmtRate(l.vat_rate)}</td>}
                    <td className="num nowrap">{fmtEuro(l.total_ht_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <dl className="portal-totals">
            <div><dt>Total HT</dt><dd>{fmtEuro(totals.ht)}</dd></div>
            {data.vat_exempt ? <div className="muted"><dt>TVA non applicable, art. 293 B du CGI</dt><dd /></div>
              : totals.byRate.map((r) => <div key={r.rate} className="muted"><dt>TVA {fmtRate(r.rate)}</dt><dd>{fmtEuro(r.vat)}</dd></div>)}
            <div className="portal-ttc"><dt>Total TTC</dt><dd>{fmtEuro(totals.ttc)}</dd></div>
          </dl>
          {doc.retention_pct > 0 && <p className="small muted">Retenue de garantie : {fmtQty(doc.retention_pct)} % du montant de chaque facture, payable un an après la réception des travaux.</p>}
          {doc.notes && <p className="portal-notes pre">{doc.notes}</p>}
        </section>

        {data.can_sign && (
          <section className="card portal-card" aria-labelledby="sign-title">
            <h2 id="sign-title" className="portal-h2">Accepter ce devis</h2>
            <p className="muted">Votre signature vaut bon pour accord sur {fmtEuro(totals.ttc)} TTC. Vous pourrez ensuite télécharger le devis signé en PDF depuis cette page.</p>
            {formError && <div className="alert alert-error" role="alert">{formError}</div>}
            <div className="field">
              <label htmlFor="sig-name">Nom et prénom du signataire</label>
              <input id="sig-name" type="text" autoComplete="name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <SignaturePad strokes={strokes} onChange={setStrokes} disabled={busy} />
            <label className="portal-agree"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> <span>Bon pour accord : j’accepte ce devis et ses conditions.</span></label>
            <div className="portal-actions">
              <button type="button" className="btn btn-primary" disabled={!ready || busy} onClick={() => send('sign', { name, agree, strokes })}>{busy ? 'Envoi…' : 'Signer et accepter'}</button>
              {!refusing && <button type="button" className="btn-link" onClick={() => setRefusing(true)}>Je ne donne pas suite</button>}
            </div>
            {refusing && (
              <div className="portal-refuse">
                <label htmlFor="refuse-reason">Un mot pour nous aider à comprendre (facultatif)</label>
                <textarea id="refuse-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="portal-actions">
                  <button type="button" className="btn btn-danger-ghost" disabled={busy} onClick={() => send('refuse', { reason })}>Refuser le devis</button>
                  <button type="button" className="btn" onClick={() => setRefusing(false)}>Annuler</button>
                </div>
              </div>
            )}
          </section>
        )}

        {data.signed && (
          <section className="card portal-card">
            <h2 className="portal-h2">Signature</h2>
            <p>Signé en ligne par <strong>{data.signed.name}</strong> le {frDayTime(data.signed.at)}.</p>
            <SignatureSvg strokes={data.signed.strokes} className="sig-shown" />
          </section>
        )}

        {data.deposit && (
          <section className="card portal-card">
            <h2 className="portal-h2">Acompte à régler</h2>
            <p className="portal-amount">{fmtEuro(data.deposit.cents)} <small>TTC, soit {data.deposit.pct} % du devis</small></p>
            {data.payment_info ? <p className="pre">{data.payment_info}</p> : <p className="muted">Nous vous transmettons la facture d’acompte et les modalités de règlement.</p>}
          </section>
        )}

        {data.invoices.length > 0 && (
          <section className="card portal-card">
            <h2 className="portal-h2">Vos factures</h2>
            <ul className="portal-invoices">
              {data.invoices.map((i) => (
                <li key={i.id}>
                  <div><strong>{i.label} {i.number}</strong><span className="muted">du {frDay(i.issue_date)} · {i.status_label}</span></div>
                  <div className="num"><strong>{fmtEuro(i.total_ttc_cents)}</strong>{i.kind === 'invoice' && i.balance_cents > 0 && <span className="due">reste {fmtEuro(i.balance_cents)}</span>}</div>
                  <a className="btn btn-small" href={`/api${base}/invoice/${i.id}/pdf`} target="_blank" rel="noopener">PDF</a>
                </li>
              ))}
            </ul>
            {data.payment_info && data.invoices.some((i) => i.balance_cents > 0) && <p className="small muted pre">{data.payment_info}</p>}
          </section>
        )}
      </main>
      <footer className="portal-foot">Page personnelle et confidentielle, transmise par {seller.name || 'votre artisan'}. Ne la partagez pas.</footer>
    </div>
  );
}
