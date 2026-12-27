// Profil « formation » : le même socle, pour un organisme de formation professionnelle.
// Les fiches deviennent des stagiaires, les rendez-vous des séances, les intervenants des formateurs ;
// deux entités s'ajoutent par simple déclaration : les sessions de formation et les inscriptions.
const path = require('path');

const opts = (pairs) => pairs.map(([value, label]) => ({ value, label }));
const MODES = opts([['presentiel', 'Présentiel'], ['distanciel', 'À distance'], ['mixte', 'Mixte']]);
const SESSION_STATES = opts([['planifiee', 'Planifiée'], ['ouverte', 'Inscriptions ouvertes'], ['complete', 'Complète'], ['terminee', 'Terminée'], ['annulee', 'Annulée']]);
const FUNDINGS = opts([['entreprise', 'Entreprise'], ['opco', 'OPCO'], ['cpf', 'CPF'], ['france_travail', 'France Travail'], ['personnel', 'Personnel']]);
const ENROLL_STATES = opts([['preinscrit', 'Préinscrit'], ['confirme', 'Confirmé'], ['present', 'A suivi la formation'], ['abandon', 'Abandon'], ['certifie', 'Certifié']]);

module.exports = {
  appName: 'CRM Formation',
  terms: {
    contacts: 'Stagiaires', contact: 'stagiaire', contactsCreated: 'stagiaires créés', lastContacts: 'Derniers stagiaires',
    appointments: 'Séances', appointment: 'séance', nextAppointments: 'Prochaines séances',
    assignee: 'Formateur', assignees: 'formateurs', searchHint: 'Nom, téléphone, e-mail, ville, n° de stagiaire…',
    contactsLower: 'stagiaires', allContacts: 'Tous les stagiaires', teamContacts: 'Stagiaires de votre équipe', ownContacts: 'Vos stagiaires',
    appointmentsLower: 'séances', newAppointment: 'Nouvelle séance', noAppointment: 'Aucune séance',
    allAssignees: 'Tous les formateurs', dayByAssignee: 'Jour par formateur', loadByAssignee: 'Charge par formateur',
  },
  menu: { '/fiches': 'Stagiaires', '/rendez-vous': 'Séances', '/admin/appointment_types': 'Types de séance', '/admin/products': 'Catalogue de formations' },
  extraMenu: [
    { label: 'Sessions', path: '/admin/training_sessions', icon: 'calendar', perm: 'appointments.read', after: '/fiches' },
    { label: 'Inscriptions', path: '/admin/enrollments', icon: 'list', perm: 'contacts.read', after: '/admin/training_sessions' },
  ],
  relabel: {
    contacts: {
      label: 'Stagiaires', labelOne: 'Stagiaire',
      groups: { 'Adresse du chantier': 'Adresse', Demande: 'Projet de formation' },
      fields: {
        company: { label: 'Employeur' },
        need: { label: 'Projet et objectifs' },
        owner_id: { label: 'Conseiller' },
        source: { options: opts(['Site web', 'Téléphone', 'CPF', 'OPCO', 'France Travail', 'Entreprise cliente', 'Recommandation'].map((s) => [s, s])) },
      },
    },
    appointments: { label: 'Séances', labelOne: 'Séance', fields: { assignee_id: { label: 'Formateur' }, contact_id: { label: 'Stagiaire' } } },
    appointment_types: { label: 'Types de séance' },
    products: { label: 'Catalogue de formations', labelOne: 'Formation', fields: { label: { label: 'Intitulé' }, description: { label: 'Programme (repris sur le devis)' } } },
  },
  migrationsDir: path.join(__dirname, 'migrations'),

  entities: ({ db, HttpError }) => ({
    training_sessions: {
      table: 'training_sessions',
      label: 'Sessions de formation',
      labelOne: 'Session',
      softDelete: true,
      perms: { read: 'appointments.read', create: 'appointments.create', update: 'appointments.update', delete: 'appointments.delete', export: 'appointments.read' },
      labelSql: (a) => `CONCAT(${a}.title, ' — ', DATE_FORMAT(${a}.starts_on, '%d/%m/%Y'))`,
      defaultSort: { field: 'starts_on', dir: 'desc' },
      fields: [
        { name: 'id', label: 'N°', type: 'int', readonly: true, list: true },
        { name: 'title', label: 'Intitulé', type: 'text', required: true, searchable: true, list: true, max: 190, group: 'Session' },
        { name: 'product_id', label: 'Formation du catalogue', type: 'ref', ref: 'products', list: true, group: 'Session' },
        { name: 'starts_on', label: 'Début', type: 'date', required: true, list: true, group: 'Session' },
        { name: 'ends_on', label: 'Fin', type: 'date', required: true, list: true, group: 'Session' },
        { name: 'trainer_id', label: 'Formateur', type: 'ref', ref: 'users', list: true, group: 'Organisation' },
        { name: 'mode', label: 'Modalité', type: 'select', required: true, list: true, default: 'presentiel', options: MODES, group: 'Organisation' },
        { name: 'location', label: 'Lieu', type: 'text', searchable: true, list: true, max: 190, group: 'Organisation' },
        { name: 'seats', label: 'Places', type: 'int', required: true, list: true, default: 8, group: 'Organisation' },
        { name: 'state', label: 'État', type: 'select', required: true, list: true, default: 'planifiee', options: SESSION_STATES, group: 'Organisation' },
        { name: 'notes', label: 'Notes', type: 'textarea', group: 'Organisation' },
        { name: 'created_at', label: 'Créée le', type: 'datetime', readonly: true },
      ],
      hooks: {
        async beforeCreate(data) { checkSession(data, data, HttpError); },
        async beforeUpdate(patch, before) { checkSession({ ...before, ...patch }, patch, HttpError); },
        async beforeDelete(before, ctx, conn) {
          const used = await db.one('SELECT COUNT(*) AS n FROM enrollments WHERE session_id = ? AND deleted_at IS NULL', [before.id], conn);
          if (used.n) throw new HttpError(422, `Cette session compte ${used.n} inscription${used.n > 1 ? 's' : ''} : retirez-les d’abord.`);
        },
      },
    },
    enrollments: {
      table: 'enrollments',
      label: 'Inscriptions',
      labelOne: 'Inscription',
      softDelete: true,
      perms: { read: 'contacts.read', create: 'contacts.update', update: 'contacts.update', delete: 'contacts.update', export: 'contacts.export' },
      labelSql: (a) => `CONCAT('Inscription n° ', ${a}.id)`,
      defaultSort: { field: 'id', dir: 'desc' },
      fields: [
        { name: 'id', label: 'N°', type: 'int', readonly: true, list: true },
        { name: 'session_id', label: 'Session', type: 'ref', ref: 'training_sessions', required: true, list: true },
        { name: 'contact_id', label: 'Stagiaire', type: 'ref', ref: 'contacts', required: true, list: true },
        { name: 'funding', label: 'Financement', type: 'select', required: true, list: true, default: 'entreprise', options: FUNDINGS },
        { name: 'state', label: 'État', type: 'select', required: true, list: true, default: 'preinscrit', options: ENROLL_STATES },
        { name: 'notes', label: 'Notes', type: 'textarea' },
        { name: 'created_at', label: 'Inscrit le', type: 'datetime', readonly: true, list: true },
      ],
      hooks: {
        // Règles de gestion : pas de doublon, pas d'inscription au-delà du nombre de places, ni sur une session close.
        async beforeCreate(data, ctx, conn) {
          const session = await db.one('SELECT seats, state FROM training_sessions WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [data.session_id], conn);
          if (!session) throw new HttpError(422, 'Certains champs sont invalides.', { fields: { session_id: 'Session introuvable' } });
          if (['terminee', 'annulee'].includes(session.state)) throw new HttpError(422, 'Cette session est terminée ou annulée : elle n’accepte plus d’inscription.');
          const same = await db.one('SELECT COUNT(*) AS n FROM enrollments WHERE session_id = ? AND contact_id = ? AND deleted_at IS NULL', [data.session_id, data.contact_id], conn);
          if (same.n) throw new HttpError(422, 'Ce stagiaire est déjà inscrit à cette session.');
          const taken = await db.one("SELECT COUNT(*) AS n FROM enrollments WHERE session_id = ? AND deleted_at IS NULL AND state <> 'abandon'", [data.session_id], conn);
          if (taken.n >= session.seats) throw new HttpError(422, `Session complète : ${session.seats} place${session.seats > 1 ? 's' : ''}, toutes prises.`);
        },
      },
    },
  }),

  seed: {
    roleLabels: { commercial: 'Conseiller formation', technicien: 'Formateur' },
    statusLabels: {
      etape: { label: 'Étape du dossier', statuses: { prospect: 'Prospect', devis: 'Proposition envoyée', facture: 'Inscrit', archive: 'Archivé' } },
      suivi: { statuses: { rdv_pris: 'Entretien planifié' } },
      rdv: { label: 'Statut de la séance', statuses: { confirme: 'Confirmée', realise: 'Réalisée', absent: 'Stagiaire absent', annule: 'Annulée' } },
    },
    products: [
      ['EXC-PERF', 'Excel : perfectionnement', 'Tableaux croisés dynamiques, fonctions avancées, automatisation.', 'jour', 45000, 2000],
      ['MGT-EQ', 'Manager une équipe', 'Posture, délégation, entretiens et gestion des tensions.', 'jour', 62000, 2000],
      ['SST-INI', 'Sauveteur secouriste du travail', 'Formation initiale, certificat SST délivré.', 'forfait', 28000, 2000],
      ['HAB-ELEC', 'Habilitation électrique B0-H0', 'Personnel non électricien, théorie et pratique.', 'jour', 39000, 2000],
      ['ANG-PRO', 'Anglais professionnel', 'Cours individuels, niveau évalué à l’entrée.', 'h', 6500, 2000],
      ['BIL-COMP', 'Bilan de compétences', 'Vingt-quatre heures réparties sur huit semaines.', 'forfait', 180000, 2000],
      ['POS', 'Entretien de positionnement', 'Évaluation du niveau et du besoin avant l’entrée en formation.', 'forfait', 0, 2000],
    ],
    rdvTypes: [['positionnement', 'Entretien de positionnement', '#2563eb', 45], ['seance', 'Séance de formation', '#15803d', 210], ['evaluation', 'Évaluation', '#d97706', 90], ['bilan', 'Bilan de fin de formation', '#7c3aed', 60]],
    docTypes: [['convention', 'Convention de formation'], ['programme', 'Programme'], ['emargement', 'Feuille d’émargement'], ['attestation', 'Attestation de fin de formation'], ['facture', 'Facture'], ['autre', 'Autre']],
    demo: {
      teams: ['Pôle bureautique', 'Pôle management'],
      sources: ['Site web', 'Téléphone', 'CPF', 'OPCO', 'France Travail', 'Entreprise cliente', 'Recommandation'],
      needs: ['Monter en compétence sur Excel', 'Prise de poste de manager', 'Recyclage SST à prévoir', 'Habilitation électrique avant un chantier', 'Anglais pour un poste à l’international', 'Reconversion : bilan de compétences'],
      titles: ['Parcours Excel', 'Formation management', 'Session SST', 'Habilitation électrique', 'Cours d’anglais', 'Bilan de compétences', 'Parcours sur mesure'],
      company: {
        'company.name': 'Centre Exemple Formation', 'company.address': '8 avenue des Exemples\n31000 Toulouse', 'company.siret': '000 000 000 00000',
        'company.vat_number': 'FR00 000000000', 'company.phone': '05 00 00 00 00', 'company.email': 'contact@centre-exemple.test',
        'company.legal': 'SAS au capital de 20 000 € — RCS Toulouse 000 000 000 — Déclaration d’activité n° 00 00 00000 00 (ne vaut pas agrément de l’État)',
      },
    },
    // Sessions et inscriptions d'exemple, autour de la date du jour.
    async demoExtra(db) {
      if ((await db.one('SELECT COUNT(*) AS n FROM training_sessions')).n > 0) return;
      const products = await db.q("SELECT id, label FROM products WHERE ref <> 'POS' ORDER BY id");
      const trainers = await db.q("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'technicien' ORDER BY u.id");
      const contacts = await db.q('SELECT id FROM contacts WHERE deleted_at IS NULL ORDER BY id');
      const plan = [[-40, 2, 'terminee', 8], [-18, 3, 'terminee', 6], [-3, 5, 'complete', 4], [6, 2, 'ouverte', 8], [14, 1, 'ouverte', 10], [27, 3, 'planifiee', 8], [41, 2, 'planifiee', 6]];
      const places = ['Toulouse, salle Garonne', 'Toulouse, salle Pyrénées', null, 'Chez le client'];
      let n = 0;
      let enrolled = 0;
      for (const [i, [offset, days, state, seats]] of plan.entries()) {
        const p = products[i % products.length];
        const mode = i % 3 === 2 ? 'distanciel' : 'presentiel';
        const sid = (await db.q(
          'INSERT INTO training_sessions (title, product_id, starts_on, ends_on, trainer_id, mode, location, seats, state) VALUES (?,?, CURDATE() + INTERVAL ? DAY, CURDATE() + INTERVAL ? DAY, ?,?,?,?,?)',
          [p.label, p.id, offset, offset + days - 1, trainers.length ? trainers[i % trainers.length].id : null, mode, mode === 'distanciel' ? 'Classe virtuelle' : places[i % places.length] || 'Toulouse, salle Garonne', seats, state]
        )).insertId;
        n++;
        const count = state === 'complete' ? seats : state === 'planifiee' ? 1 + (i % 2) : Math.max(2, seats - 2 - (i % 3));
        for (let k = 0; k < count && k < contacts.length; k++) {
          const c = contacts[(i * 7 + k * 3) % contacts.length];
          if (await db.one('SELECT id FROM enrollments WHERE session_id = ? AND contact_id = ?', [sid, c.id])) continue;
          const st = state === 'terminee' ? (k % 5 === 4 ? 'abandon' : k % 2 ? 'certifie' : 'present') : k % 3 === 0 ? 'preinscrit' : 'confirme';
          await db.q('INSERT INTO enrollments (session_id, contact_id, funding, state) VALUES (?,?,?,?)', [sid, c.id, FUNDINGS[(i + k) % FUNDINGS.length].value, st]);
          enrolled++;
        }
      }
      console.log(`Démo : ${n} sessions de formation et ${enrolled} inscriptions inventées ajoutées.`);
    },
  },
};

function checkSession(full, changed, HttpError) {
  const day = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  if (full.starts_on && full.ends_on && day(full.ends_on) < day(full.starts_on)) {
    throw new HttpError(422, 'Certains champs sont invalides.', { fields: { ends_on: 'La fin précède le début' } });
  }
  if ('seats' in changed && (changed.seats < 1 || changed.seats > 500)) {
    throw new HttpError(422, 'Certains champs sont invalides.', { fields: { seats: 'Entre 1 et 500 places' } });
  }
}
