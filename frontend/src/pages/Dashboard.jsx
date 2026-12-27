import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { fmtEuro } from '../money';
import { Columns, Donut, Trend } from '../components/charts';
import { ErrorBox, Icon, Spinner, StatusPill, fmtDateTime, useApp, useStatusIndex } from '../components/ui';

/** Morceau de date en français à partir d'un jour « AAAA-MM-JJ » (sans décalage de fuseau). */
const dayPart = (day, options) => new Date(`${day}T12:00:00`).toLocaleDateString('fr-FR', options);

export default function Dashboard() {
  const { user, meta } = useApp();
  const t = meta.terms;
  const statusIndex = useStatusIndex();
  const [data, setData] = useState(null);
  const [reminders, setReminders] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    api('/dashboard').then(setData).catch(setError);
    api('/reminders').then(setReminders).catch(() => {});
  }, []);

  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!data) return <Spinner />;

  const scopeLabel = { all: t.allContacts, team: t.teamContacts, own: t.ownContacts }[user.role.scope];

  return (
    <div className="page">
      <header className="page-head">
        <h1>Tableau de bord</h1>
        <p className="head-note">Bonjour {user.name.split(' ')[0]} · {new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}{data.allowed ? ` · ${scopeLabel}` : ''}</p>
      </header>
      {!data.allowed ? (
        <>
          <p>Votre rôle ne donne pas accès aux fiches. Utilisez le menu pour accéder à vos écrans.</p>
          <SalesTiles sales={data.sales} />
        </>
      ) : (
        <>
          <div className="tiles">
            <Tile to="/fiches" tone="blue" icon="users" label={t.contacts} value={data.totals.total} sub="au total" />
            <Tile tone="purple" icon="calendar" label="Sur 7 jours" value={data.totals.week} sub={t.contactsCreated} />
            <Tile tone="green" icon="plus" label="Aujourd’hui" value={data.totals.today} sub={t.contactsCreated} />
            <Tile tone="orange" icon="bell" label="Rappels" value={reminders.filter((r) => r.due).length} sub="à traiter" />
          </div>

          <SalesTiles sales={data.sales} />

          <div className="dash-grid">
            {data.axes.map((axis, n) => {
              const link = (c) => `/fiches?f=${encodeURIComponent(JSON.stringify([{ field: axis.field, op: 'in', value: [c.id] }]))}`;
              const total = axis.counts.reduce((s, c) => s + c.n, 0);
              return (
                <section key={axis.code} className="card chart-card">
                  <h2>{axis.label}</h2>
                  {n === 0 ? (
                    <Donut unit={t.contact} items={axis.counts.map((c) => ({ id: c.id, label: c.label, value: c.n, color: c.color, to: link(c) }))} />
                  ) : (
                    <Columns label={axis.label} items={axis.counts.map((c) => ({
                      key: c.id, label: c.label, value: c.n, color: c.color, to: link(c),
                      tip: `${c.label} : ${c.n} ${c.n > 1 ? t.contactsLower : t.contact} (${total ? Math.round((c.n / total) * 100) : 0} %)`,
                    }))} />
                  )}
                </section>
              );
            })}

            {data.upcoming && (
              <section className="card chart-card">
                <h2>{t.nextAppointments}</h2>
                <p className="chart-note">{data.upcoming_by_day.reduce((s, d) => s + d.n, 0)} {t.appointmentsLower} sur les 7 prochains jours</p>
                <Columns label={`${t.appointments} à venir par jour`} items={data.upcoming_by_day.map((d, i) => ({
                  key: d.day, label: dayPart(d.day, { weekday: 'short' }), sub: dayPart(d.day, { day: 'numeric' }), value: d.n, strong: i === 0,
                  tip: `${dayPart(d.day, { weekday: 'long', day: 'numeric', month: 'long' })} : ${d.n} ${t.appointmentsLower}`,
                }))} />
                {data.upcoming.length === 0 ? <p className="muted">{t.noAppointment} à venir.</p> : (
                  <ul className="simple-list">
                    {data.upcoming.slice(0, 4).map((r) => (
                      <li key={r.id}>
                        <Link to={`/fiches/${r.contact_id}`}>{r.contact_label}</Link>
                        <span className="nowrap">{fmtDateTime(r.starts_at)}</span>
                        <p className="small muted">{r.type_label}{r.city ? ` · ${r.city}` : ''} · {r.assignee_label || 'à affecter'}</p>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="small"><Link to="/planning">Ouvrir le planning</Link></p>
              </section>
            )}

            <section className="card chart-card">
              <h2>{t.lastContacts}</h2>
              <p className="chart-note">{data.created_by_day.reduce((s, d) => s + d.n, 0)} {t.contactsCreated} sur les 14 derniers jours</p>
              <Trend unit={t.contact} label={`${t.contacts} par jour sur les 14 derniers jours`} points={data.created_by_day.map((d) => ({
                key: d.day, label: dayPart(d.day, { day: 'numeric', month: 'numeric' }), long: dayPart(d.day, { weekday: 'long', day: 'numeric', month: 'long' }), value: d.n,
              }))} />
              <ul className="simple-list">
                {data.recent.slice(0, 4).map((c) => (
                  <li key={c.id}>
                    <Link to={`/fiches/${c.id}`}>{[c.first_name, c.last_name].filter(Boolean).join(' ')}</Link>
                    <StatusPill status={statusIndex[c.status_suivi_id]} />
                    <p className="small muted">{c.city || 'Ville non renseignée'} · {fmtDateTime(c.created_at)}</p>
                  </li>
                ))}
              </ul>
            </section>

            <section className="card">
              <h2>Mes rappels</h2>
              {reminders.length === 0 ? <p className="muted">Aucun rappel dans les 7 prochains jours.</p> : (
                <ul className="simple-list">
                  {reminders.slice(0, 8).map((r) => (
                    <li key={r.id}>
                      <Link to={`/fiches/${r.entity_id}`}>{r.record_label}</Link>
                      <span className={r.due ? 'due' : 'muted'}>{fmtDateTime(r.remind_at)}</span>
                      <p className="small pre">{r.body}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

/** Tuile chiffrée : bandeau de couleur, valeur, précision. Cliquable si `to` est donné. */
export function Tile({ to, tone, icon, label, value, sub }) {
  const body = (
    <>
      <span className="tile-head"><Icon name={icon} size={16} /> {label}</span>
      <span className="tile-value">{value}</span>
      <span className="tile-label">{sub}</span>
    </>
  );
  return to ? <Link to={to} className={`card tile tone-${tone}`}>{body}</Link> : <div className={`card tile tone-${tone}`}>{body}</div>;
}

/** Chiffres de vente, dans le périmètre de l'utilisateur (absents si son rôle ne voit pas les devis et factures). */
function SalesTiles({ sales }) {
  if (!sales) return null;
  const s = (n) => (n > 1 ? 's' : '');
  return (
    <div className="tiles tiles-sales">
      <Tile to="/devis" tone="teal" icon="file" label="Devis en attente" value={fmtEuro(sales.quotes.ttc)} sub={`${sales.quotes.n} devis en attente de réponse`} />
      <Tile to="/factures" tone="red" icon="euro" label="À encaisser" value={fmtEuro(sales.unpaid.ttc)}
        sub={<>{sales.unpaid.n} facture{s(sales.unpaid.n)}{sales.unpaid.late > 0 && <strong className="due"> · {sales.unpaid.late} en retard</strong>}</>} />
      <Tile to="/factures" tone="cyan" icon="check" label="Facturé ce mois-ci" value={fmtEuro(sales.month_ht)} sub="hors taxes, avoirs déduits" />
      {sales.retention?.n > 0 && (
        <Tile to="/factures" tone="orange" icon="shield" label="Retenues de garantie" value={fmtEuro(sales.retention.ttc)}
          sub={<>{sales.retention.n} facture{s(sales.retention.n)}{sales.retention.due > 0 && <strong className="due"> · {sales.retention.due} exigible{s(sales.retention.due)}</strong>}</>} />
      )}
    </div>
  );
}
