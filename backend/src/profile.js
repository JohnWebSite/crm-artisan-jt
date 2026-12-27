// Profil métier : ce qui distingue un CRM d'un autre sur le même socle.
// Le socle (listes, fiches, droits, statuts, planning, devis, factures) ne change pas ; un profil fournit
// le vocabulaire, les listes de valeurs, les données de départ et, s'il en faut, des entités supplémentaires.
// Choisi par CRM_PROFILE dans backend/.env (ou l'environnement du processus). Défaut : « artisan ».
const config = require('./config');

const BASE = {
  key: 'artisan',
  appName: 'CRM Artisan',
  // Vocabulaire repris par l'interface (tableau de bord, recherche, planning).
  terms: {
    contacts: 'Fiches', contact: 'fiche', contactsCreated: 'fiches créées', lastContacts: 'Dernières fiches',
    appointments: 'Rendez-vous', appointment: 'rendez-vous', nextAppointments: 'Prochains rendez-vous',
    assignee: 'Intervenant', assignees: 'intervenants', searchHint: 'Nom, téléphone, e-mail, ville, n° de fiche…',
    contactsLower: 'fiches', allContacts: 'Toutes les fiches', teamContacts: 'Fiches de votre équipe', ownContacts: 'Vos fiches',
    appointmentsLower: 'rendez-vous', newAppointment: 'Nouveau rendez-vous', noAppointment: 'Aucun rendez-vous',
    allAssignees: 'Tous les intervenants', dayByAssignee: 'Jour par intervenant', loadByAssignee: 'Charge par intervenant',
  },
  menu: {},        // libellés de menu remplacés, par chemin : { '/fiches': 'Stagiaires' }
  extraMenu: [],   // entrées ajoutées au menu principal : { label, path, icon, perm }
  relabel: {},     // libellés d'entités et de champs remplacés (voir applyTo)
  entities: () => ({}), // entités supplémentaires, déclarées comme celles du socle
  migrationsDir: null,  // migrations propres au profil
  seed: {},        // données de départ remplacées (voir seed.js)
};

if (!/^[a-z]+$/.test(config.profile)) throw new Error(`CRM_PROFILE invalide : « ${config.profile} »`);
const own = config.profile === 'artisan' ? {} : require(`./profiles/${config.profile}`);
const profile = { ...BASE, ...own, key: config.profile, terms: { ...BASE.terms, ...(own.terms || {}) } };

/**
 * Applique le profil au registre des entités : ajoute ses entités, puis remplace les libellés demandés.
 * relabel = { entité: { label, labelOne, groups: { ancien: nouveau }, fields: { champ: { label, options, … } } } }
 */
profile.applyTo = (defs, tools) => {
  Object.assign(defs, profile.entities(tools));
  for (const [name, over] of Object.entries(profile.relabel)) {
    const def = defs[name];
    if (!def) throw new Error(`Profil ${profile.key} : entité inconnue « ${name} »`);
    if (over.label) def.label = over.label;
    if (over.labelOne) def.labelOne = over.labelOne;
    for (const f of def.fields) {
      if (over.groups && over.groups[f.group]) f.group = over.groups[f.group];
      if (over.fields && over.fields[f.name]) Object.assign(f, over.fields[f.name]);
    }
    for (const field of Object.keys(over.fields || {})) {
      if (!def.fields.some((f) => f.name === field)) throw new Error(`Profil ${profile.key} : champ inconnu « ${name}.${field} »`);
    }
  }
};

module.exports = profile;
