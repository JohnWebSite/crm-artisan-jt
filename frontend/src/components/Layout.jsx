import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Icon, Modal, Popover, fmtDateTime, useApp, useToast } from './ui';

const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

export default function Layout({ children }) {
  const { user, settings, meta, can, logout } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const [q, setQ] = useState('');
  const [passwordOpen, setPasswordOpen] = useState(false);

  useEffect(() => setNavOpen(false), [location.pathname]);

  function search(e) {
    e.preventDefault();
    if (!q.trim()) return;
    navigate(`/fiches?q=${encodeURIComponent(q.trim())}`);
    setQ('');
  }

  return (
    <div className="shell">
      <a href="#contenu" className="skip">Aller au contenu</a>
      <aside className={`sidebar${navOpen ? ' sidebar-open' : ''}`}>
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden="true">{(settings['app.name'] || 'CRM').trim().charAt(0).toUpperCase()}</span>
          <span className="brand-name">{settings['app.name'] || 'CRM'}</span>
        </Link>
        <nav aria-label="Menu principal">
          {meta.menu.map((section, i) => (
            <div key={i} className="nav-section">
              {section.title && <p className="nav-title">{section.title}</p>}
              {section.items.map((item) => (
                <NavLink key={item.path} to={item.path} end={item.path === '/'} className={({ isActive }) => `nav-link${isActive ? ' nav-on' : ''}`}>
                  <Icon name={item.icon} /> {item.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-user">
          <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
          <span className="side-user-text"><strong>{user.name}</strong><span>{user.role.label}</span></span>
        </div>
      </aside>
      {navOpen && <div className="sidebar-veil" onClick={() => setNavOpen(false)} />}

      <div className="main">
        <header className="topbar">
          <button type="button" className="btn-icon burger" aria-label="Ouvrir le menu" onClick={() => setNavOpen(true)}><Icon name="menu" /></button>
          {can('contacts.read') && (
            <form className="search top-search" onSubmit={search} role="search">
              <Icon name="search" size={16} />
              <input type="search" placeholder={meta.terms.searchHint} aria-label="Rechercher" value={q} onChange={(e) => setQ(e.target.value)} />
            </form>
          )}
          <span className="spacer" />
          {can('contacts.read') && <Reminders />}
          <Popover label={<><span className="avatar" aria-hidden="true">{initials(user.name)}</span><span className="user-name">{user.name}</span></>} align="right" title="Mon compte">
            {(close) => (
              <div className="menu-list">
                <p className="muted small">{user.email}<br />{user.role.label}</p>
                <button type="button" className="link" onClick={() => { close(); setPasswordOpen(true); }}>Changer mon mot de passe</button>
                <button type="button" className="link" onClick={logout}>Se déconnecter</button>
              </div>
            )}
          </Popover>
        </header>
        <main id="contenu">{children}</main>
      </div>
      {passwordOpen && <PasswordModal onClose={() => setPasswordOpen(false)} />}
    </div>
  );
}

function Reminders() {
  const toast = useToast();
  const [items, setItems] = useState([]);
  const load = useCallback(() => api('/reminders').then(setItems).catch(() => {}), []);
  useEffect(() => {
    load();
    // Une interrogation par minute suffit pour des rappels ; elle s'arrête quand l'onglet est masqué.
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 60000);
    window.addEventListener('crm:reminders', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('crm:reminders', load);
    };
  }, [load]);
  const due = items.filter((r) => r.due).length;

  async function done(r) {
    await api(`/reminders/${r.id}/done`, { method: 'POST' }).catch((e) => toast(e.message, 'error'));
    load();
  }

  return (
    <Popover icon="bell" badge={due || null} align="right" title={due ? `${due} rappel(s) à traiter` : 'Mes rappels'}>
      {(close) => (
        <div className="menu-list reminders">
          <p className="menu-head">Mes rappels</p>
          {items.length === 0 && <p className="muted">Aucun rappel dans les 7 prochains jours.</p>}
          {items.map((r) => (
            <div key={r.id} className={`reminder-item${r.due ? ' reminder-due' : ''}`}>
              <Link to={`/fiches/${r.entity_id}`} onClick={close}>{r.record_label}</Link>
              <p className="small">{fmtDateTime(r.remind_at)}{r.due ? ' — à traiter' : ''}</p>
              <p className="pre small">{r.body}</p>
              <button type="button" className="btn btn-small" onClick={() => done(r)}>Traité</button>
            </div>
          ))}
        </div>
      )}
    </Popover>
  );
}

function PasswordModal({ onClose }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/password', { method: 'POST', body: { current, next } });
      toast('Mot de passe changé. Vos autres sessions ont été fermées.');
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Changer mon mot de passe"
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button type="submit" form="password-form" className="btn btn-primary" disabled={busy || !current || next.length < 10}>Changer</button>
        </>
      }
    >
      <form id="password-form" onSubmit={submit} className="form-grid form-single">
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div className="field">
          <label htmlFor="pw-current">Mot de passe actuel</label>
          <input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pw-next">Nouveau mot de passe</label>
          <input id="pw-next" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          <p className="help">10 caractères minimum.</p>
        </div>
      </form>
    </Modal>
  );
}
