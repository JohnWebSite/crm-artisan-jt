// Graphiques du tableau de bord, en SVG/HTML sans bibliothèque.
// Règles communes : les valeurs sont toujours lisibles sans survol (étiquettes, légende ou tableau pour lecteur
// d'écran), le survol et le focus clavier donnent le détail, les couleurs des statuts sont celles de l'application.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

const pct = (n, total) => (total > 0 ? `${Math.round((n / total) * 100)} %` : '0 %');
const plural = (n, word) => `${n} ${word}${n > 1 && !/[sxz]$/.test(word) ? 's' : ''}`;

/** Répartition d'un tout : anneau, total au centre, légende chiffrée (chaque ligne mène à la liste filtrée). */
export function Donut({ items, unit = 'fiche' }) {
  const [active, setActive] = useState(null);
  const total = items.reduce((s, i) => s + i.value, 0);
  const R = 46;
  const C = 2 * Math.PI * R;
  const GAP = 2; // filet blanc entre deux parts
  let offset = 0;
  const arcs = items.filter((i) => i.value > 0).map((i) => {
    const len = (i.value / total) * C;
    const arc = { ...i, dash: Math.max(len - GAP, 0.5), offset };
    offset += len;
    return arc;
  });
  const shown = active != null ? items.find((i) => i.id === active) : null;
  return (
    <div className="donut">
      <div className="donut-ring">
        <svg viewBox="0 0 120 120" role="img" aria-label={`Répartition : ${items.map((i) => `${i.label} ${i.value}`).join(', ')}`}>
          <circle cx="60" cy="60" r={R} fill="none" stroke="var(--track)" strokeWidth="14" />
          {arcs.map((a) => (
            <circle key={a.id} cx="60" cy="60" r={R} fill="none" stroke={a.color} strokeWidth={active === a.id ? 18 : 14}
              strokeDasharray={`${a.dash} ${C - a.dash}`} strokeDashoffset={-a.offset} transform="rotate(-90 60 60)"
              className="donut-arc" opacity={active != null && active !== a.id ? 0.35 : 1}
              onPointerEnter={() => setActive(a.id)} onPointerLeave={() => setActive(null)} />
          ))}
        </svg>
        <div className="donut-center" aria-hidden="true">
          <strong>{shown ? shown.value : total}</strong>
          <span>{shown ? `${shown.label} · ${pct(shown.value, total)}` : plural(total, unit).replace(/^\d+ /, '')}</span>
        </div>
      </div>
      <ul className="chart-legend">
        {items.map((i) => (
          <li key={i.id}>
            <Link to={i.to} onPointerEnter={() => setActive(i.id)} onPointerLeave={() => setActive(null)} onFocus={() => setActive(i.id)} onBlur={() => setActive(null)}
              title={`Voir les ${plural(2, unit).slice(2)} « ${i.label} »`}>
              <i style={{ background: i.color }} />
              <span className="chart-legend-name">{i.label}</span>
              <strong>{i.value}</strong>
              <span className="chart-legend-pct">{pct(i.value, total)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Colonnes : une par catégorie ou par jour, valeur au-dessus, libellé dessous. `items` : { key, label, sub?, value, color?, to?, tip, strong? }. */
export function Columns({ items, label }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="cols" aria-label={label}>
      {items.map((i) => {
        const body = (
          <>
            <span className="col-plot">
              <span className="col-value">{i.display ?? (i.value > 0 ? i.value : '')}</span>
              <span className="col-bar" style={{ height: `${(Math.max(0, i.value) / max) * 100}%`, background: i.color || 'var(--primary)' }} />
            </span>
            <span className={`col-label${i.strong ? ' col-label-strong' : ''}`}>{i.label}{i.sub && <small>{i.sub}</small>}</span>
          </>
        );
        return (
          <li key={i.key} data-tip={i.tip}>
            {i.to ? <Link to={i.to} aria-label={i.tip}>{body}</Link> : <span tabIndex={0} aria-label={i.tip}>{body}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function useWidth(ref, initial = 480) {
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** Évolution jour par jour : courbe et aire, repère vertical au survol. `points` : { key, label, long, value }. */
export function Trend({ points, unit = 'fiche', label }) {
  const ref = useRef(null);
  const W = useWidth(ref);
  const [hover, setHover] = useState(null);
  const H = 170;
  const m = { top: 14, right: 26, bottom: 24, left: 26 };
  const max = Math.max(...points.map((p) => p.value), 1);
  const top = max <= 4 ? 4 : Math.ceil(max / 4) * 4; // graduations entières
  const x = (i) => m.left + (i * (W - m.left - m.right)) / Math.max(1, points.length - 1);
  const y = (v) => m.top + (1 - v / top) * (H - m.top - m.bottom);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
  const step = points.length > 8 && W < 420 ? 3 : points.length > 8 ? 2 : 1;
  const last = points.length - 1;
  const at = hover ?? null;

  function move(e) {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - box.left - m.left) / (W - m.left - m.right)) * last);
    setHover(Math.max(0, Math.min(last, i)));
  }
  function key(e) {
    if (e.key === 'ArrowRight') setHover((h) => Math.min(last, (h ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? last + 1) - 1));
    else return;
    e.preventDefault();
  }

  return (
    <div className="trend" ref={ref}>
      <svg width={W} height={H} role="img" aria-label={`${label}. Utilisez les flèches gauche et droite pour lire chaque jour.`} tabIndex={0}
        onPointerMove={move} onPointerLeave={() => setHover(null)} onKeyDown={key} onBlur={() => setHover(null)}>
        {[0, top / 2, top].map((t) => (
          <g key={t}>
            <line x1={m.left} x2={W - m.right} y1={y(t)} y2={y(t)} className={t === 0 ? 'trend-base' : 'trend-grid'} />
            <text x={m.left - 8} y={y(t) + 4} textAnchor="end" className="trend-tick">{t}</text>
          </g>
        ))}
        {points.map((p, i) => ((last - i) % step === 0 ? <text key={p.key} x={x(i)} y={H - 6} textAnchor="middle" className="trend-tick">{p.label}</text> : null))}
        <path d={area} className="trend-area" />
        <path d={line} className="trend-line" />
        {at != null && <line x1={x(at)} x2={x(at)} y1={m.top} y2={y(0)} className="trend-cross" />}
        <circle cx={x(at ?? last)} cy={y(points[at ?? last].value)} r="4.5" className="trend-dot" />
        {at == null && <text x={x(last)} y={y(points[last].value) - 10} textAnchor="middle" className="trend-last">{points[last].value}</text>}
      </svg>
      {at != null && (
        <div className="chart-tip" style={{ left: Math.max(60, Math.min(W - 60, x(at))), top: Math.max(0, y(points[at].value) - 52) }}>
          <strong>{plural(points[at].value, unit)}</strong>
          <span>{points[at].long}</span>
        </div>
      )}
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>{points.map((p) => <tr key={p.key}><th scope="row">{p.long}</th><td>{p.value}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
