-- Profil « formation » : sessions de formation et inscriptions des stagiaires.
CREATE TABLE training_sessions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(190) NOT NULL,
  product_id INT UNSIGNED NULL,            -- formation du catalogue
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  trainer_id INT UNSIGNED NULL,
  mode VARCHAR(20) NOT NULL DEFAULT 'presentiel',
  location VARCHAR(190) NULL,
  seats INT NOT NULL DEFAULT 8,
  state VARCHAR(20) NOT NULL DEFAULT 'planifiee',
  notes TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_ts_dates (starts_on),
  CONSTRAINT fk_ts_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT fk_ts_trainer FOREIGN KEY (trainer_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE enrollments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  session_id INT UNSIGNED NOT NULL,
  contact_id INT UNSIGNED NOT NULL,
  funding VARCHAR(20) NOT NULL DEFAULT 'entreprise',
  state VARCHAR(20) NOT NULL DEFAULT 'preinscrit',
  notes TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_enr_session (session_id),
  KEY idx_enr_contact (contact_id),
  CONSTRAINT fk_enr_session FOREIGN KEY (session_id) REFERENCES training_sessions(id),
  CONSTRAINT fk_enr_contact FOREIGN KEY (contact_id) REFERENCES contacts(id)
) ENGINE=InnoDB;
