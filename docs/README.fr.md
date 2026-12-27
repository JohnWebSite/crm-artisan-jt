# CRM Artisan

CRM pour une activité d'artisan / d'interventions (prospects, fiches clients, suivi commercial).
Il repose sur un **socle** : tout ce qui est commun à n'importe quel module métier.
Les modules métier (rendez-vous et planning, devis et factures, paiements, e-mails, pilotage, espace client) sont posés dessus.

*English version: [README.md](../README.md).*

Stack : Node 20 + Express 5 + MySQL 8 (InnoDB) côté serveur, React 19 + Vite côté navigateur.

## Démarrer

```bash
cd backend
cp .env.example .env        # puis renseigner DB_PASSWORD et SESSION_SECRET
npm install
npm run migrate             # crée ou met à jour les tables
npm run seed                # rôles, statuts, types de documents, compte administrateur
npm run seed:demo           # (facultatif) 3 utilisateurs et 48 fiches inventées
cd ../frontend && npm install && npm run build
cd ../backend && npm start  # http://127.0.0.1:4100
```

`npm run seed` affiche une seule fois le mot de passe du compte `admin@crm.local` : changez-le après la première connexion (menu du compte, en haut à droite).

Pour développer l'interface avec rechargement à chaud : `npm run dev` dans `frontend/` (port 5174, `/api` relayé vers le backend).

Tests : `npm test` dans `backend/`.

## Ce que contient le socle

| Brique | Ce qu'elle fait |
|---|---|
| Connexion | Mot de passe bcrypt, session par cookie HttpOnly, jeton stocké haché et révocable, limitation des tentatives, jeton anti-CSRF sur toute écriture |
| Rôles et droits | Rôles, permissions et périmètre (ses fiches / son équipe / toutes) **en base**, modifiables à l'écran ; le code ne teste jamais un identifiant de rôle |
| Périmètre | Une seule règle (`rbac.scopeWhere`) appliquée aux listes, aux fiches, aux exports, aux commentaires et aux documents |
| Listes | Recherche, filtres par champ, tri, pagination, colonnes au choix, vues enregistrées et partageables, export CSV, actions sur une sélection |
| Fiches | Création avec alerte doublon (téléphone ou e-mail), modification partielle (un champ non envoyé n'est jamais vidé), suppression logique |
| Statuts | Plusieurs axes par fiche, **code stable** par statut, passages autorisés déclarables par axe, historique des changements |
| Commentaires et rappels | Un rappel est un commentaire daté ; cloche dans la barre du haut |
| Documents | Stockés hors de la racine web, servis seulement par une passerelle qui contrôle l'accès à la fiche |
| Journal | Chaque action avec son auteur et le détail avant / après ; données sensibles masquées |
| Réglages | Clé/valeur sur liste blanche ; interrupteurs où seule la valeur `1` allume |

## Module rendez-vous et planning

- **Rendez-vous** : rattaché à une fiche, avec un type (durée et couleur par défaut), un intervenant (ou « à affecter »), un statut propre (à confirmer, confirmé, réalisé, client absent, annulé) et des consignes.
- **Planning** : vue semaine et vue jour par intervenant. Un clic dans un créneau libre crée un rendez-vous ; un glisser-déposer le déplace (et, en vue jour, le confie à un autre intervenant). Déplacer = modifier : l'identifiant et l'historique sont conservés.
- **Alerte de créneau** : si l'intervenant a déjà un rendez-vous non annulé sur la plage, l'enregistrement demande une confirmation.
- **Automatisme** : le premier rendez-vous d'une fiche « à traiter », « à rappeler » ou « ne répond pas » fait passer son suivi à « RDV pris ». Il s'appuie sur les codes des statuts et se coupe dans les réglages.
- **Périmètre** : un rendez-vous est visible par son intervenant, son auteur, leur équipe (rôle « équipe ») et par quiconque voit la fiche. Le rôle Intervenant ne voit que ses rendez-vous et les fiches correspondantes.
- **Sur la fiche** : onglet « Rendez-vous ». **Sur le tableau de bord** : les prochains rendez-vous.

## Module devis et factures

- **Catalogue** (Administration → Catalogue) : articles et prestations avec unité, prix HT et taux de TVA ; ils se reprennent en un clic dans un devis.
- **Devis** : numéroté `DEV-AAAA-NNNN` dès sa création. Brouillon → Envoyé → Accepté ou Refusé. Il se modifie tant qu'il est en brouillon ; « Rouvrir » le remet en brouillon, « Dupliquer » en fait une nouvelle version.
- **Facture** : créée depuis un devis accepté (une seule facture active par devis) ou directement. Elle reste un brouillon sans numéro jusqu'à son **émission**, qui lui donne son numéro `FAC-AAAA-NNNN` dans une suite continue par année (table `number_sequences`, verrouillée dans la transaction : pas de trou, pas de doublon), sa date et son échéance.
- **Une facture émise ne se modifie plus et ne se supprime plus.** Elle se corrige par un **avoir** (`AVO-AAAA-NNNN`), partiel ou total ; le total des avoirs ne peut pas dépasser la facture, et une facture entièrement créditée passe à « Annulée ».
- **Acompte** : sur un devis accepté, « Facture d'acompte » prépare une facture pour un pourcentage du devis ou un montant TTC, répartie sur les taux de TVA du devis. C'est une facture à part entière (même suite de numéros, mêmes règlements). La **facture de solde** la déduit toute seule par des lignes négatives, une par acompte et par taux : ses totaux HT, TVA et TTC sont donc nets, et rien n'est compté deux fois dans le chiffre d'affaires. Ces lignes sont reconstruites par le serveur à chaque enregistrement et à l'émission ; elles ne se saisissent pas.
- **Situation** (facturation à l'avancement) : sur un devis accepté, « Facture de situation » demande l'avancement **cumulé** de chaque ligne du devis (30 %, puis 60 %, puis 100 %…). La facture porte, ligne par ligne, le cumul arrondi moins ce que les situations précédentes ont déjà facturé : à 100 %, le total des situations est exactement le HT du devis. Les acomptes émis y sont déduits au prorata de l'avancement, selon le même principe, et le sont en totalité à 100 %. Une fois la première situation créée, le devis se facture uniquement par situations (plus d'acompte ni de facture classique). Les lignes d'une situation ne se modifient pas : on supprime le brouillon et on la prépare de nouveau. Une situation annulée par un avoir total ne compte plus dans l'avancement.
- **Avenant** : sur un devis accepté, « Créer un avenant » prépare un devis complémentaire rattaché au premier (`parent_id`), numéroté `<devis>-A1`, `-A2`… Il suit le cycle d'un devis (envoi, acceptation, refus) et peut porter des plus-values comme des moins-values (prix négatif). Tant qu'il n'est pas accepté, rien ne change. Accepté, ses lignes rejoignent le **marché** (`marketLines` : le devis et ses avenants acceptés), qui sert partout : avancement et situations, facture finale, base des acomptes. Un avenant ne se facture jamais seul. Il ne peut plus être rouvert dès qu'une de ses lignes est entrée dans une facture, et on ne peut plus en ajouter une fois la facture classique du devis créée.
- **Retenue de garantie** : un pourcentage (5 % au plus) saisi sur le devis, repris sur sa facture et ses situations (pas sur les acomptes ni les avoirs) ; il peut aussi se saisir sur une facture directe. La facture reste due en totalité : la retenue en isole une part (`retention_cents`, calculée sur le TTC de la facture) exigible à `retention_due` — un an après l'émission par défaut, date modifiable ensuite (« Date de la retenue ») quand la réception des travaux est connue. Quand il ne reste plus que la retenue à encaisser, la facture passe à « Réglée hors retenue » ; le tableau de bord suit les retenues à part du « à encaisser ».
- **Règlements** : chaque encaissement est une ligne (date, montant, mode, référence) ; on peut en enregistrer plusieurs et en supprimer un. Reste dû = total − avoirs émis − règlements ; le statut suit (« À payer », « Payée en partie », « Payée », « Annulée »), recalculé en un seul endroit (`refreshBalance`). Un règlement ne peut pas dépasser le reste dû ; si un avoir est émis après un règlement, le reste dû devient négatif et s'affiche comme un trop-perçu à rembourser.
- **Coordonnées figées** : à l'envoi du devis et à l'émission de la facture, le vendeur, le client et les conditions de règlement sont copiés dans le document. Modifier la fiche ou les réglages ensuite ne change pas un document déjà parti.
- **Montants** : centimes entiers partout, une seule formule (`backend/src/core/money.js`, recopiée dans `frontend/src/money.js` pour l'aperçu en cours de saisie ; le serveur fait foi). La TVA se calcule par taux sur la base cumulée.
- **PDF** : `GET /api/sales/<quotes|invoices>/<id>/pdf` (filigrane « BROUILLON » tant que le document n'est pas envoyé ou émis).
- **Réglages** (Administration → Réglages) : raison sociale, adresse, SIRET, mentions de pied de page — obligatoires pour émettre ; franchise en base de TVA (aucune TVA, mention de l'article 293 B du CGI) ; taux par défaut, validité des devis, délai de paiement, conditions de règlement.
- **Automatisme** (désactivable) : un devis envoyé fait passer la fiche à l'étape « Devis », une facture émise à « Facture » — par code de statut, jamais par libellé.
- **Droits** : voir (`sales.read`), écrire des devis (`quotes.write`), préparer des factures (`invoices.write`), émettre / encaisser (`invoices.emit`), gérer le catalogue (`products.manage`). Qui voit une fiche voit ses devis et ses factures ; le commercial rédige des devis mais ne facture pas.
- Les statuts des axes « devis » et « facture » sont pilotés par leur **code** (`brouillon`, `envoye`, `accepte`, `refuse` ; `brouillon`, `emise`, `partielle`, `retenue`, `payee`, `annulee`, `avoir`) : on peut en changer le libellé ou la couleur, pas les supprimer.

Les devis et factures s'écrivent uniquement par `backend/src/modules/sales.js` ; le CRUD générique ne sert qu'à la liste, à l'export et à la suppression d'un brouillon.

À faire vérifier par votre comptable avant un usage réel : mentions obligatoires propres à votre activité, et obligations de facturation électronique.

## Ajouter une entité ou un champ

Le méta-modèle est dans `backend/src/core/entities.js`. Les listes, filtres, exports, formulaires, droits et le journal en découlent.

- **Un champ** : une migration SQL (`backend/migrations/NNN_nom.sql`) qui ajoute la colonne, puis une ligne dans `fields` de l'entité. Il apparaît alors dans le formulaire, les colonnes, les filtres et l'export. `perm` le réserve aux rôles qui ont ce droit, `writePerm` en réserve la modification.
- **Une entité** : une migration qui crée la table (avec `id`, `created_at`, `updated_at`, `deleted_at`), une déclaration dans `entities.js`, et une entrée de menu dans `backend/src/modules/admin.js`. L'API `/api/e/<entité>` et l'écran de liste fonctionnent sans autre code.
- **Une règle métier** : dans les `hooks` de l'entité (`beforeCreate`, `beforeUpdate`, `afterUpdate`, `beforeDelete`…), exécutés dans la même transaction que l'écriture.
- **Un axe de statut** : une colonne `status_<code>_id` sur la table, une ligne dans `status_axes`, un champ `type: 'status'` dans l'entité.
- **Un droit** : une ligne dans `CATALOG` de `backend/src/core/rbac.js` ; il devient cochable par rôle à l'écran.

## Organisation

```
backend/
  migrations/        schéma versionné (appliqué une fois, dans l'ordre)
  src/core/          socle : auth, droits, méta-modèle, moteur de listes, CRUD, statuts, journal, réglages
  src/modules/       écrans transverses (méta, tableau de bord, droits, réglages, vues) et pièces jointes
  storage/           documents déposés (hors dépôt, hors web)
  test/              tests sans base de données
frontend/
  src/components/    liste générique, formulaire générique, mise en page
  src/pages/         connexion, tableau de bord, fiche, administration
docs/                ce document et la capture d'écran du README
```

## Envoi par e-mail

Un devis envoyé ou accepté, une facture ou un avoir émis partent par e-mail depuis le document (bouton « Envoyer par e-mail »), PDF en pièce jointe. Sur un devis en brouillon, le même bouton le marque d'abord comme envoyé. Sur une facture échue et non soldée, le bouton devient « Relancer par e-mail » et propose le modèle de relance.

- **Le message est toujours relu avant de partir** : destinataire (l'e-mail de la fiche), copie, objet et texte sont proposés et restent modifiables.
- **Mode test, actif par défaut** : tout message part vers l'adresse d'essai des réglages, jamais vers le client ; son objet est préfixé `[TEST — destinataire réel : …]`, les copies sont retirées. Le mode réel se choisit dans Administration → Réglages → E-mail. Sans serveur d'envoi configuré, ou en mode test sans adresse d'essai, rien ne part.
- **Réglages** (groupe « E-mail ») : serveur SMTP, port, sécurité, identifiant, mot de passe, adresse et nom d'expédition, adresse de réponse, copie cachée systématique. Le mot de passe est chiffré en base (AES-256-GCM, clé dérivée de `SESSION_SECRET` : s'il change, le mot de passe est à ressaisir), n'est jamais renvoyé à l'interface ni écrit au journal. Le bouton « Envoyer un e-mail d'essai » vérifie la configuration.
- **Modèles** (groupe « Modèles d'e-mail ») : objet et texte pour le devis, la facture et la relance, avec les variables `{type}`, `{type_min}`, `{numero}`, `{objet}`, `{date}`, `{total_ttc}`, `{reste_du}`, `{echeance}`, `{validite}`, `{client}`, `{entreprise}`, `{expediteur}`. Une ligne dont une variable est vide disparaît.
- **Trace** : chaque tentative (envoyée, essai, échec) est gardée dans la table `emails`, affichée sur le document (carte « E-mails ») et inscrite au journal.
- **Garde-fous** : droit `sales.send` (administrateur, manager, commercial), périmètre habituel sur le document, 5 destinataires au plus, 30 envois par heure et par utilisateur.
- Code : `backend/src/core/mailer.js` (seul point de sortie), `backend/src/modules/salesMail.js` (routes), migration `007_emails.sql`.

## Pilotage

Menu **Pilotage** (droit `sales.read`) : douze derniers mois, dans le périmètre de l'utilisateur.
Chiffre d'affaires facturé (avoirs déduits) et encaissements par mois, taux de transformation des devis
(acceptés parmi ceux qui ont reçu une réponse, avenants exclus), délai moyen de paiement, devis moyen,
reste à encaisser par ancienneté de retard (hors retenues de garantie), charge par intervenant.
Calcul : `backend/src/modules/stats.js`.

## Espace client

Sur un devis envoyé, la carte **Espace client** crée un lien secret (`/c/<jeton>`, 256 bits aléatoires).
Sans compte, le client y lit son devis, télécharge le PDF, le **signe au doigt ou à la souris** (ou le refuse),
voit l'acompte demandé et retrouve ses factures. La signature passe par le même traitement que le bouton
« Accepté par le client », enregistre le nom, la date, l'adresse et le tracé, et se reporte dans le cadre
« Bon pour accord » du PDF. « Rouvrir » le devis efface la signature ; « Renouveler » invalide l'ancien lien.

- Réglages → *Espace client* : activation, pourcentage d'acompte, modalités de règlement affichées.
- Le lien n'est montré qu'aux rôles qui peuvent écrire ou envoyer le devis (pas au rôle Lecture seule).
- Routes publiques `/api/public/quote/:token…`, limitées par adresse ; rien d'interne n'y est renvoyé.
- Pas de paiement en ligne : l'espace affiche le montant et les modalités, le règlement s'enregistre dans le CRM.

Code : `backend/src/modules/portal.js`, `frontend/src/pages/ClientPortal.jsx`, migration `008`.

## Profils métier : un autre CRM sur le même socle

`CRM_PROFILE` choisit un profil (`backend/src/profile.js`). Un profil fournit le vocabulaire, les listes de
valeurs, les données de départ et, au besoin, des entités supplémentaires avec leurs migrations ; le socle
ne change pas. Le profil **formation** (`backend/src/profiles/formation/`) en fait un CRM d'organisme de
formation : stagiaires, séances, formateurs, plus deux entités déclarées, **sessions** et **inscriptions**
(pas de doublon, pas d'inscription au-delà des places ni sur une session close).

Lancer une seconde instance : un fichier d'environnement à part (`CRM_ENV_FILE=…/.env.formation` : port, base,
`CRM_PROFILE`, `COOKIE_NAME` distinct, `SESSION_SECRET`, `STORAGE_DIR`), puis `npm run migrate`,
`node src/seed.js --demo` et le serveur, avec la même variable.

## Accès démonstration

`DEMO_EMAIL` désigne un compte (rôle Lecture seule conseillé) ouvert sans mot de passe par le bouton
« Découvrir la démonstration » ou l'adresse `/?demo`. Son mot de passe ne se change pas ; vide = désactivé.

## Pas encore fait

- Double authentification (TOTP).
- Devis et factures : remboursement d'un trop-perçu, caution bancaire en remplacement de la retenue de garantie, procès-verbal de réception, paiement en ligne depuis l'espace client, facturation électronique (Factur-X), logo sur les PDF.
- E-mail : relances automatiques programmées, suivi d'ouverture, modèles en HTML, envoi groupé. SMS.
- Rendez-vous : confirmation au client par SMS ou e-mail, indisponibilités des intervenants, calcul de trajet, glisser-déposer sur écran tactile (sur mobile, on modifie le rendez-vous en l'ouvrant).
- Mise en ligne : derrière nginx en HTTPS, `COOKIE_SECURE=1` est indispensable (le cookie de session n'est alors plus envoyé en HTTP).
