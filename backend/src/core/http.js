class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** Dernier middleware : transforme toute erreur en réponse JSON `{ error, ... }`. */
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
  }
  if (err && err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ error: 'Cette valeur est déjà utilisée.' });
  }
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Fichier trop volumineux (15 Mo maximum).' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Requête illisible.' });
  }
  console.error(`[erreur] ${req.method} ${req.originalUrl}`, err);
  res.status(500).json({ error: 'Erreur interne.' });
}

module.exports = { HttpError, errorHandler };
