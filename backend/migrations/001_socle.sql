-- Socle du CRM : utilisateurs, droits, statuts, fiches, commentaires, documents, journal, réglages.
-- Tout est en InnoDB avec clés étrangères ; suppression logique par deleted_at.

CREATE TABLE teams (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL
) ENGINE=InnoDB;

CREATE TABLE roles (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  label VARCHAR(120) NOT NULL,
  scope ENUM('all','team','own') NOT NULL DEFAULT 'own',
  is_system TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL
) ENGINE=InnoDB;

CREATE TABLE role_permissions (
  role_id INT UNSIGNED NOT NULL,
  permission VARCHAR(80) NOT NULL,
  PRIMARY KEY (role_id, permission),
  CONSTRAINT fk_roleperm_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(190) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  role_id INT UNSIGNED NOT NULL,
  team_id INT UNSIGNED NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id),
  CONSTRAINT fk_users_team FOREIGN KEY (team_id) REFERENCES teams(id)
) ENGINE=InnoDB;

-- Le jeton de session n'est jamais stocké en clair : seulement son SHA-256.
CREATE TABLE sessions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  user_id INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  ip VARCHAR(45) NULL,
  user_agent VARCHAR(255) NULL,
  revoked_at DATETIME NULL,
  KEY idx_sessions_user (user_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE login_attempts (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(190) NOT NULL,
  ip VARCHAR(45) NOT NULL,
  success TINYINT(1) NOT NULL,
  at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_attempts_email (email, at),
  KEY idx_attempts_ip (ip, at)
) ENGINE=InnoDB;

-- Statuts : plusieurs axes indépendants par entité, chaque statut a un CODE stable.
-- Les automatismes s'appuient sur le code, jamais sur le libellé (renommable sans risque).
CREATE TABLE status_axes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  label VARCHAR(120) NOT NULL,
  entity VARCHAR(40) NOT NULL,
  strict TINYINT(1) NOT NULL DEFAULT 0, -- 1 : seules les transitions déclarées sont permises
  position INT NOT NULL DEFAULT 0
) ENGINE=InnoDB;

CREATE TABLE statuses (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  axis_id INT UNSIGNED NOT NULL,
  code VARCHAR(40) NOT NULL,
  label VARCHAR(120) NOT NULL,
  color VARCHAR(9) NOT NULL DEFAULT '#64748b',
  position INT NOT NULL DEFAULT 0,
  is_initial TINYINT(1) NOT NULL DEFAULT 0,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  UNIQUE KEY uq_status_code (axis_id, code),
  CONSTRAINT fk_status_axis FOREIGN KEY (axis_id) REFERENCES status_axes(id)
) ENGINE=InnoDB;

CREATE TABLE status_transitions (
  from_id INT UNSIGNED NOT NULL,
  to_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (from_id, to_id),
  CONSTRAINT fk_trans_from FOREIGN KEY (from_id) REFERENCES statuses(id) ON DELETE CASCADE,
  CONSTRAINT fk_trans_to FOREIGN KEY (to_id) REFERENCES statuses(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE contacts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  civility VARCHAR(10) NULL,
  last_name VARCHAR(120) NOT NULL,
  first_name VARCHAR(120) NULL,
  company VARCHAR(160) NULL,
  phone VARCHAR(30) NULL,
  phone_e164 VARCHAR(20) NULL,
  phone2 VARCHAR(30) NULL,
  email VARCHAR(190) NULL,
  address VARCHAR(255) NULL,
  zip VARCHAR(10) NULL,
  city VARCHAR(120) NULL,
  source VARCHAR(40) NULL,
  need TEXT NULL,
  status_etape_id INT UNSIGNED NULL,
  status_suivi_id INT UNSIGNED NULL,
  owner_id INT UNSIGNED NULL,
  team_id INT UNSIGNED NULL,
  public_key CHAR(43) NOT NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_contacts_phone (phone_e164),
  KEY idx_contacts_email (email),
  KEY idx_contacts_name (last_name, first_name),
  KEY idx_contacts_owner (owner_id),
  KEY idx_contacts_team (team_id),
  KEY idx_contacts_created (created_at),
  CONSTRAINT fk_contacts_etape FOREIGN KEY (status_etape_id) REFERENCES statuses(id),
  CONSTRAINT fk_contacts_suivi FOREIGN KEY (status_suivi_id) REFERENCES statuses(id),
  CONSTRAINT fk_contacts_owner FOREIGN KEY (owner_id) REFERENCES users(id),
  CONSTRAINT fk_contacts_team FOREIGN KEY (team_id) REFERENCES teams(id),
  CONSTRAINT fk_contacts_creator FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE status_history (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entity VARCHAR(40) NOT NULL,
  entity_id INT UNSIGNED NOT NULL,
  axis_id INT UNSIGNED NOT NULL,
  from_status_id INT UNSIGNED NULL,
  to_status_id INT UNSIGNED NULL,
  user_id INT UNSIGNED NULL,
  at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sh_entity (entity, entity_id),
  CONSTRAINT fk_sh_axis FOREIGN KEY (axis_id) REFERENCES status_axes(id)
) ENGINE=InnoDB;

-- Un rappel est un commentaire daté (remind_at) adressé à un utilisateur.
CREATE TABLE comments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entity VARCHAR(40) NOT NULL,
  entity_id INT UNSIGNED NOT NULL,
  body TEXT NOT NULL,
  author_id INT UNSIGNED NOT NULL,
  remind_at DATETIME NULL,
  remind_user_id INT UNSIGNED NULL,
  remind_done_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_comments_entity (entity, entity_id),
  KEY idx_comments_remind (remind_user_id, remind_done_at, remind_at),
  CONSTRAINT fk_comments_author FOREIGN KEY (author_id) REFERENCES users(id),
  CONSTRAINT fk_comments_remind_user FOREIGN KEY (remind_user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE document_types (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  label VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL
) ENGINE=InnoDB;

CREATE TABLE documents (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entity VARCHAR(40) NOT NULL,
  entity_id INT UNSIGNED NOT NULL,
  type_id INT UNSIGNED NULL,
  original_name VARCHAR(255) NOT NULL,
  stored_name VARCHAR(80) NOT NULL,
  mime VARCHAR(120) NOT NULL,
  size INT UNSIGNED NOT NULL,
  uploaded_by INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_docs_entity (entity, entity_id),
  CONSTRAINT fk_docs_type FOREIGN KEY (type_id) REFERENCES document_types(id),
  CONSTRAINT fk_docs_user FOREIGN KEY (uploaded_by) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE journal (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  user_id INT UNSIGNED NULL,
  action VARCHAR(40) NOT NULL,
  entity VARCHAR(40) NULL,
  entity_id INT UNSIGNED NULL,
  summary VARCHAR(500) NOT NULL,
  diff JSON NULL,
  result VARCHAR(10) NOT NULL DEFAULT 'ok',
  ip VARCHAR(45) NULL,
  user_agent VARCHAR(255) NULL,
  KEY idx_journal_entity (entity, entity_id, id),
  KEY idx_journal_user (user_id, id),
  KEY idx_journal_at (at)
) ENGINE=InnoDB;

CREATE TABLE settings (
  `key` VARCHAR(80) PRIMARY KEY,
  value TEXT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL
) ENGINE=InnoDB;

CREATE TABLE list_views (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  entity VARCHAR(40) NOT NULL,
  name VARCHAR(120) NOT NULL,
  config JSON NOT NULL,
  shared TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_views_entity (entity, user_id),
  CONSTRAINT fk_views_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
