import { Icon } from '../components/ui';
import { useEffect, useState } from 'react';
import { api } from '../api';

export default function Login({ onLoggedIn }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/login', { method: 'POST', body: { email, password } });
      await onLoggedIn();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  const [demo, setDemo] = useState(false);
  async function openDemo() {
    setBusy(true);
    setError(null);
    try {
      await api('/auth/demo', { method: 'POST' });
      window.history.replaceState(null, '', window.location.pathname);
      await onLoggedIn();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  useEffect(() => {
    api('/auth/demo').then((d) => {
      setDemo(d.enabled);
      // Lien direct « ?demo » (portfolio) : on entre sans passer par le formulaire.
      if (d.enabled && new URLSearchParams(window.location.search).has('demo')) openDemo();
    }).catch(() => {});
  }, []);

  return (
    <div className="login-wrap">
      <span className="login-orb orb-1" aria-hidden="true" /><span className="login-orb orb-2" aria-hidden="true" /><span className="login-orb orb-3" aria-hidden="true" /><span className="login-orb orb-4" aria-hidden="true" />
      <form className="login" onSubmit={submit}>
        <div className="login-head">
          <span className="login-logo" aria-hidden="true"><span className="brand-mark">C</span><span>CRM Artisan</span></span>
          <h1>Bienvenue</h1>
          <p className="muted">Connectez-vous à votre espace</p>
        </div>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div className="field">
          <label htmlFor="login-email"><Icon name="mail" size={15} /> E-mail</label>
          <input id="login-email" type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="login-password"><Icon name="lock" size={15} /> Mot de passe</label>
          <input id="login-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Connexion…' : <>Se connecter <Icon name="arrow" size={17} /></>}</button>
        {demo && (
          <div className="login-demo">
            <span>ou</span>
            <button type="button" className="btn btn-block" disabled={busy} onClick={openDemo}>Découvrir la démonstration</button>
            <p className="muted">Accès en lecture seule, données fictives.</p>
          </div>
        )}
      </form>
    </div>
  );
}
