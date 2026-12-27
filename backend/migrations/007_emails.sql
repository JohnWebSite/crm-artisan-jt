-- Envoi des devis et factures par e-mail : trace de chaque message (parti, en mode test, ou en échec).
CREATE TABLE emails (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entity VARCHAR(40) NOT NULL,
  entity_id INT UNSIGNED NOT NULL,
  contact_id INT UNSIGNED NULL,
  to_addr VARCHAR(500) NOT NULL,          -- destinataires voulus
  sent_to VARCHAR(500) NULL,              -- destinataires réels (l'adresse d'essai en mode test)
  cc VARCHAR(500) NULL,
  subject VARCHAR(255) NOT NULL,
  body TEXT NOT NULL,
  attachment VARCHAR(120) NULL,
  status ENUM('sent','test','failed') NOT NULL,
  error VARCHAR(500) NULL,
  message_id VARCHAR(255) NULL,
  sent_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_emails_entity (entity, entity_id),
  KEY idx_emails_user (sent_by, created_at),
  CONSTRAINT fk_emails_contact FOREIGN KEY (contact_id) REFERENCES contacts(id),
  CONSTRAINT fk_emails_user FOREIGN KEY (sent_by) REFERENCES users(id)
) ENGINE=InnoDB;

INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, 'sales.send' FROM roles r WHERE r.code IN ('admin', 'manager', 'commercial');
