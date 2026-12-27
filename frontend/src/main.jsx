import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import ClientPortal from './pages/ClientPortal';
import '@fontsource-variable/inter';
import './styles.css';

// Lien client d'un devis (/c/<jeton>) : page publique, sans session ni menu.
const portal = window.location.pathname.match(/^\/c\/([A-Za-z0-9_-]{43})\/?$/);

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {portal ? <ClientPortal token={portal[1]} /> : <App />}
  </StrictMode>
);
