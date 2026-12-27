const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const config = require('./config');
const auth = require('./core/auth');
const crud = require('./core/crud');
const { HttpError, errorHandler } = require('./core/http');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback'); // derrière nginx : req.ip = adresse réelle du client

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'"
    );
    next();
  });
  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());

  const api = express.Router();
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  api.get('/health', (req, res) => res.json({ ok: true, env: config.env }));
  api.use('/auth', auth.router());
  api.use('/public', require('./modules/portal').publicRouter()); // espace client : sans session, protégé par le jeton du lien
  api.use(auth.authenticate); // tout ce qui suit exige une session valide
  api.use(require('./modules/portal').router());
  api.use(require('./modules/admin').router());
  api.use(require('./modules/attachments').router());
  api.use(require('./modules/planning').router());
  api.use(require('./modules/sales').router());
  api.use(require('./modules/salesMail').router());
  api.use(require('./modules/stats').router());
  api.use('/e', crud.router());
  api.use((req, res, next) => next(new HttpError(404, 'Route inconnue.')));
  app.use('/api', api);

  // Interface : fichiers statiques construits par Vite, avec repli sur index.html pour le routage côté navigateur.
  if (fs.existsSync(config.frontendDist)) {
    app.use(express.static(config.frontendDist, { index: false, maxAge: '1h' }));
    // Le titre de l'onglet porte le nom du CRM dès la page de connexion (deux profils partagent le même build).
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    const page = fs
      .readFileSync(path.join(config.frontendDist, 'index.html'), 'utf8')
      .replace(/<title>[^<]*<\/title>/, `<title>${esc(require('./profile').appName)}</title>`);
    app.get(/^(?!\/api\/).*/, (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.type('html').send(page);
    });
  }

  app.use(errorHandler);
  return app;
}

if (require.main === module) {
  createApp().listen(config.port, config.host, () => {
    console.log(`CRM (${config.env}) à l'écoute sur http://${config.host}:${config.port}`);
  });
}

module.exports = { createApp };
