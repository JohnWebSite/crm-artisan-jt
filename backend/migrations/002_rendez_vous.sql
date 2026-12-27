-- Rendez-vous et planning.

CREATE TABLE appointment_types (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  label VARCHAR(120) NOT NULL,
  color VARCHAR(9) NOT NULL DEFAULT '#2563eb',
  duration_min INT NOT NULL DEFAULT 60,
  position INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL
) ENGINE=InnoDB;

-- Déplacer un rendez-vous = modifier starts_at / ends_at : son identifiant et son historique sont conservés.
CREATE TABLE appointments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  contact_id INT UNSIGNED NOT NULL,
  type_id INT UNSIGNED NOT NULL,
  assignee_id INT UNSIGNED NULL,          -- intervenant ; NULL = à affecter
  team_id INT UNSIGNED NULL,              -- équipe de l'intervenant, recopiée pour le périmètre
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  status_rdv_id INT UNSIGNED NULL,
  notes TEXT NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_appt_assignee (assignee_id, starts_at),
  KEY idx_appt_start (starts_at),
  KEY idx_appt_contact (contact_id),
  KEY idx_appt_team (team_id),
  CONSTRAINT fk_appt_contact FOREIGN KEY (contact_id) REFERENCES contacts(id),
  CONSTRAINT fk_appt_type FOREIGN KEY (type_id) REFERENCES appointment_types(id),
  CONSTRAINT fk_appt_assignee FOREIGN KEY (assignee_id) REFERENCES users(id),
  CONSTRAINT fk_appt_team FOREIGN KEY (team_id) REFERENCES teams(id),
  CONSTRAINT fk_appt_status FOREIGN KEY (status_rdv_id) REFERENCES statuses(id),
  CONSTRAINT fk_appt_creator FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB;

-- Les rôles déjà installés reçoivent les nouveaux droits (une installation neuve les reçoit par le seed).
INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, p.permission
  FROM roles r
  JOIN (
    SELECT 'manager' AS code, 'appointments.read' AS permission UNION ALL
    SELECT 'manager', 'appointments.create' UNION ALL
    SELECT 'manager', 'appointments.update' UNION ALL
    SELECT 'manager', 'appointments.delete' UNION ALL
    SELECT 'manager', 'appointments.assign' UNION ALL
    SELECT 'commercial', 'appointments.read' UNION ALL
    SELECT 'commercial', 'appointments.create' UNION ALL
    SELECT 'commercial', 'appointments.update' UNION ALL
    SELECT 'lecture', 'appointments.read'
  ) p ON p.code = r.code;
