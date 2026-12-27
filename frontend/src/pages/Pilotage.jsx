import { useEffect, useState } from 'react';
import { api } from '../api';
import { fmtEuro } from '../money';
import { Columns, Donut } from '../components/charts';
import { ErrorBox, Spinner, useTerms } from '../components/ui';
import { Tile } from './Dashboard';

const monthPart = (m, options) => new Date(`${m}-15T12:00:00`).toLocaleDateString('fr-FR', options);
/** Montant court pour l'étiquette d'une colonne : 950 €, 1,2 k€, 14 k€. */
function shortEuro(cents) {
  const euros = cents / 100;
  if (Math.abs(euros) < 1000) return `${Math.round(euros)}\u00a0€`;
  const k = euros / 1000;
  return `${(Math.abs(k) < 10 ? k.toFixed(1) : String(Math.round(k))).replace('.', ',').replace(/,0$/, '')}\u00a0k€`;
}
const AGING_COLORS = ['#0977c4', '#d97706', '#c2410c', '#b91c1c'];

/** Indicateurs de gestion sur douze mois : chiffre d'affaires, transformation des devis, paiements, charge. */
export default function Pilotage() {
  const t = useTerms();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { api('/stats/pilotage').then(setData).catch(setError); }, []);

  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!data) return <Spinner />;

  const billed = data.months.reduce((s, m) => s + m.billed_ht, 0);
  const cashed = data.months.reduce((s, m) => s + m.cashed_ttc, 0);
  const unpaid = data.aging.reduce((s, a) => s + a.ttc, 0);
  const late = data.aging.slice(1).reduce((s, a) => s + a.ttc, 0);
  const conv = data.conversion;
  const maxHours = Math.max(1, ...(data.load || []).map((l) => l.hours));
  const monthItems = (key, unit) => data.months.map((m, i) => ({
    key: m.month, label: monthPart(m.month, { month: 'short' }).replace('.', ''), sub: i === 0 || m.month.endsWith('-01') ? m.month.slice(0, 4) : null,
    value: m[key], display: m[key] ? shortEuro(m[key]) : '', strong: i === data.months.length - 1,
    tip: `${monthPart(m.month, { month: 'long', year: 'numeric' })} : ${fmtEuro(m[key])} ${unit}`,
  }));

  return (
    <div className="page">
      <header className="page-head">
        <h1>Pilotage</h1>
        <p className="head-note">Douze derniers mois · {monthPart(data.months[0].month, { month: 'long', year: 'numeric' })} à {monthPart(data.months[11].month, { month: 'long', year: 'numeric' })}</p>
      </header>

      <div className="tiles">
        <Tile tone="blue" icon="euro" label="Chiffre d’affaires" value={fmtEuro(billed)} sub="facturé hors taxes, avoirs déduits" />
        <Tile tone="green" icon="check" label="Transformation" value={conv.rate == null ? '—' : `${Math.round(conv.rate * 100)}\u00a0%`}
          sub={conv.decided ? `${conv.accepted} devis acceptés sur ${conv.decided} réponses` : 'aucun devis n’a encore reçu de réponse'} />
        <Tile tone="purple" icon="clock" label="Délai de paiement" value={data.payment_delay.days == null ? '—' : `${data.payment_delay.days}\u00a0j`}
          sub={data.payment_delay.n ? `en moyenne, sur ${data.payment_delay.n} facture${data.payment_delay.n > 1 ? 's' : ''} soldée${data.payment_delay.n > 1 ? 's' : ''}` : 'aucune facture soldée'} />
        <Tile tone="orange" icon="file" label="Devis moyen" value={data.average_accepted_ht == null ? '—' : fmtEuro(data.average_accepted_ht)} sub="accepté, hors taxes" />
      </div>

      <div className="dash-grid">
        <section className="card chart-card">
          <h2>Chiffre d’affaires facturé</h2>
          <p className="chart-note">{fmtEuro(billed)} hors taxes sur douze mois</p>
          <Columns label="Chiffre d’affaires facturé par mois" items={monthItems('billed_ht', 'HT facturés')} />
        </section>

        <section className="card chart-card">
          <h2>Encaissements</h2>
          <p className="chart-note">{fmtEuro(cashed)} TTC encaissés sur douze mois</p>
          <Columns label="Encaissements par mois" items={monthItems('cashed_ttc', 'TTC encaissés').map((i) => ({ ...i, color: '#15803d' }))} />
        </section>

        <section className="card chart-card">
          <h2>Devis par statut</h2>
          <p className="chart-note">{conv.waiting} devis en attente de réponse</p>
          <Donut unit="devis" items={data.quotes.map((q) => ({ id: q.code, label: q.label, value: q.n, color: q.color, to: '/devis' }))} />
        </section>

        <section className="card chart-card">
          <h2>Reste à encaisser</h2>
          <p className="chart-note">{fmtEuro(unpaid)} TTC dus, dont {fmtEuro(late)} en retard · hors retenues de garantie</p>
          <Columns label="Reste à encaisser selon le retard" items={data.aging.map((a, i) => ({
            key: a.label, label: a.label, value: a.ttc, display: a.ttc ? shortEuro(a.ttc) : '', color: AGING_COLORS[i],
            tip: `${a.label} : ${fmtEuro(a.ttc)} sur ${a.n} facture${a.n > 1 ? 's' : ''}`, to: '/factures',
          }))} />
        </section>

        {data.load && (
          <section className="card chart-card chart-wide">
            <h2>{t.loadByAssignee}</h2>
            <p className="chart-note">Heures planifiées, des 30 derniers jours aux 14 prochains (annulations exclues)</p>
            {data.load.length === 0 ? <p className="muted">{t.noAppointment} sur la période.</p> : (
              <ul className="hbars">
                {data.load.map((l) => (
                  <li key={l.id}>
                    <span className="hbar-name">{l.name}</span>
                    <span className="hbar-track"><span className="hbar-fill" style={{ width: `${(l.hours / maxHours) * 100}%` }} /></span>
                    <span className="hbar-value"><strong>{String(l.hours).replace('.', ',')} h</strong><small>{l.n} {t.appointmentsLower}</small></span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
