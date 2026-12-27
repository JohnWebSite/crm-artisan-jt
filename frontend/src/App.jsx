import { useCallback, useEffect, useMemo, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { api, setCsrf } from './api';
import EntityList from './components/EntityList';
import Layout from './components/Layout';
import { AppContext, Spinner, ToastProvider, useApp } from './components/ui';
import ContactDetail from './pages/ContactDetail';
import Dashboard from './pages/Dashboard';
import Login from './pages/Login';
import Pilotage from './pages/Pilotage';
import Planning from './pages/Planning';
import { RolesPage, SettingsPage, StatusesPage } from './pages/Admin';
import { SalesDetail, SalesListPage } from './pages/Sales';

function EntityPage({ entity: fixed }) {
  const params = useParams();
  const entity = fixed || params.entity;
  const { meta } = useApp();
  const em = meta.entities[entity];
  // Une entité dotée de sa propre page (les fiches) n'est pas accessible par l'adresse générique /admin/…
  if (!em || !em.can.read || (!fixed && em.hasDetailPage)) return <NotFound />;
  return (
    <div className="page">
      <header className="page-head"><h1>{em.label}</h1></header>
      <EntityList key={entity} entity={entity} />
    </div>
  );
}

function NotFound() {
  return (
    <div className="page">
      <header className="page-head"><h1>Page introuvable</h1></header>
      <p>Cette page n’existe pas, ou votre rôle n’y donne pas accès.</p>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState({ status: 'loading' });

  const load = useCallback(async () => {
    try {
      const me = await api('/auth/me');
      setCsrf(me.csrf);
      const meta = await api('/meta');
      document.title = me.settings['app.name'] || 'CRM';
      setSession({ status: 'ready', me, meta });
    } catch (e) {
      setSession(e.status === 401 ? { status: 'anon' } : { status: 'error', error: e });
    }
  }, []);

  useEffect(() => {
    load();
    const onUnauthorized = () => setSession({ status: 'anon' });
    window.addEventListener('crm:unauthorized', onUnauthorized);
    return () => window.removeEventListener('crm:unauthorized', onUnauthorized);
  }, [load]);

  const context = useMemo(() => {
    if (session.status !== 'ready') return null;
    const perms = new Set(session.me.permissions);
    return {
      user: session.me.user,
      settings: session.me.settings,
      meta: session.meta,
      can: (p) => perms.has(p),
      reload: load,
      logout: async () => {
        await api('/auth/logout', { method: 'POST' }).catch(() => {});
        setSession({ status: 'anon' });
      },
    };
  }, [session, load]);

  if (session.status === 'loading') return <Spinner />;
  if (session.status === 'error') {
    return (
      <div className="login-wrap">
        <div className="card login">
          <h1>Service indisponible</h1>
          <p>{session.error.message}</p>
          <button type="button" className="btn btn-primary" onClick={load}>Réessayer</button>
        </div>
      </div>
    );
  }

  return (
    <ToastProvider>
      {session.status === 'anon' ? (
        <Login onLoggedIn={load} />
      ) : (
        <AppContext.Provider value={context}>
          <BrowserRouter>
            <Layout>
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/fiches" element={<EntityPage entity="contacts" />} />
                <Route path="/fiches/:id" element={<ContactDetail />} />
                <Route path="/planning" element={<Planning />} />
                <Route path="/rendez-vous" element={<EntityPage entity="appointments" />} />
                <Route path="/devis" element={<SalesListPage kind="quotes" />} />
                <Route path="/devis/:id" element={<SalesDetail kind="quotes" />} />
                <Route path="/factures" element={<SalesListPage kind="invoices" />} />
                <Route path="/factures/:id" element={<SalesDetail kind="invoices" />} />
                <Route path="/pilotage" element={<Pilotage />} />
                <Route path="/admin/roles" element={<RolesPage />} />
                <Route path="/admin/statuts" element={<StatusesPage />} />
                <Route path="/admin/reglages" element={<SettingsPage />} />
                <Route path="/admin/:entity" element={<EntityPage />} />
                <Route path="/login" element={<Navigate to="/" replace />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Layout>
          </BrowserRouter>
        </AppContext.Provider>
      )}
    </ToastProvider>
  );
}
