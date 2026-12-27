-- Catalogue, devis, factures et avoirs.
-- Tous les montants sont des entiers en centimes. Les taux de TVA sont en centièmes de pour cent (2000 = 20 %).

CREATE TABLE products (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ref VARCHAR(40) NULL,
  label VARCHAR(190) NOT NULL,
  description TEXT NULL,
  unit VARCHAR(20) NOT NULL DEFAULT 'u',
  price_ht_cents INT NOT NULL DEFAULT 0,
  vat_rate INT NOT NULL DEFAULT 2000,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_products_label (label)
) ENGINE=InnoDB;

-- Compteurs de numérotation : une ligne par type de document et par année, verrouillée le temps d'attribuer un numéro.
CREATE TABLE number_sequences (
  kind VARCHAR(20) NOT NULL,
  year SMALLINT NOT NULL,
  last INT NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, year)
) ENGINE=InnoDB;

CREATE TABLE quotes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  number VARCHAR(20) NULL UNIQUE,
  contact_id INT UNSIGNED NOT NULL,
  title VARCHAR(190) NULL,
  issue_date DATE NULL,
  valid_until DATE NULL,
  status_devis_id INT UNSIGNED NULL,
  notes TEXT NULL,
  total_ht_cents BIGINT NOT NULL DEFAULT 0,
  total_vat_cents BIGINT NOT NULL DEFAULT 0,
  total_ttc_cents BIGINT NOT NULL DEFAULT 0,
  accepted_at DATETIME NULL,
  snapshot JSON NULL,                 -- vendeur et client figés à l'envoi
  owner_id INT UNSIGNED NULL,
  team_id INT UNSIGNED NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_quotes_contact (contact_id),
  KEY idx_quotes_owner (owner_id),
  KEY idx_quotes_team (team_id),
  CONSTRAINT fk_quotes_contact FOREIGN KEY (contact_id) REFERENCES contacts(id),
  CONSTRAINT fk_quotes_status FOREIGN KEY (status_devis_id) REFERENCES statuses(id),
  CONSTRAINT fk_quotes_owner FOREIGN KEY (owner_id) REFERENCES users(id),
  CONSTRAINT fk_quotes_team FOREIGN KEY (team_id) REFERENCES teams(id),
  CONSTRAINT fk_quotes_creator FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE quote_lines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  quote_id INT UNSIGNED NOT NULL,
  position INT NOT NULL DEFAULT 0,
  product_id INT UNSIGNED NULL,
  label VARCHAR(255) NOT NULL,
  description TEXT NULL,
  quantity DECIMAL(10,2) NOT NULL DEFAULT 1,
  unit VARCHAR(20) NULL,
  unit_price_cents INT NOT NULL DEFAULT 0,
  discount_pct DECIMAL(5,2) NOT NULL DEFAULT 0,
  vat_rate INT NOT NULL DEFAULT 2000,
  total_ht_cents BIGINT NOT NULL DEFAULT 0,
  KEY idx_ql_quote (quote_id, position),
  CONSTRAINT fk_ql_quote FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE CASCADE,
  CONSTRAINT fk_ql_product FOREIGN KEY (product_id) REFERENCES products(id)
) ENGINE=InnoDB;

-- Une facture reçoit son numéro à l'émission ; elle n'est plus modifiable ensuite (on la corrige par un avoir).
CREATE TABLE invoices (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('invoice','credit') NOT NULL DEFAULT 'invoice',
  number VARCHAR(20) NULL UNIQUE,
  contact_id INT UNSIGNED NOT NULL,
  quote_id INT UNSIGNED NULL,
  credit_of_id INT UNSIGNED NULL,     -- pour un avoir : la facture corrigée
  title VARCHAR(190) NULL,
  issue_date DATE NULL,
  due_date DATE NULL,
  status_facture_id INT UNSIGNED NULL,
  notes TEXT NULL,
  total_ht_cents BIGINT NOT NULL DEFAULT 0,
  total_vat_cents BIGINT NOT NULL DEFAULT 0,
  total_ttc_cents BIGINT NOT NULL DEFAULT 0,
  paid_at DATE NULL,
  snapshot JSON NULL,                 -- vendeur, client et mentions figés à l'émission
  owner_id INT UNSIGNED NULL,
  team_id INT UNSIGNED NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_inv_contact (contact_id),
  KEY idx_inv_owner (owner_id),
  KEY idx_inv_team (team_id),
  KEY idx_inv_quote (quote_id),
  KEY idx_inv_issue (issue_date),
  CONSTRAINT fk_inv_contact FOREIGN KEY (contact_id) REFERENCES contacts(id),
  CONSTRAINT fk_inv_quote FOREIGN KEY (quote_id) REFERENCES quotes(id),
  CONSTRAINT fk_inv_credit FOREIGN KEY (credit_of_id) REFERENCES invoices(id),
  CONSTRAINT fk_inv_status FOREIGN KEY (status_facture_id) REFERENCES statuses(id),
  CONSTRAINT fk_inv_owner FOREIGN KEY (owner_id) REFERENCES users(id),
  CONSTRAINT fk_inv_team FOREIGN KEY (team_id) REFERENCES teams(id),
  CONSTRAINT fk_inv_creator FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE invoice_lines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT UNSIGNED NOT NULL,
  position INT NOT NULL DEFAULT 0,
  product_id INT UNSIGNED NULL,
  label VARCHAR(255) NOT NULL,
  description TEXT NULL,
  quantity DECIMAL(10,2) NOT NULL DEFAULT 1,
  unit VARCHAR(20) NULL,
  unit_price_cents INT NOT NULL DEFAULT 0,
  discount_pct DECIMAL(5,2) NOT NULL DEFAULT 0,
  vat_rate INT NOT NULL DEFAULT 2000,
  total_ht_cents BIGINT NOT NULL DEFAULT 0,
  KEY idx_il_invoice (invoice_id, position),
  CONSTRAINT fk_il_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
  CONSTRAINT fk_il_product FOREIGN KEY (product_id) REFERENCES products(id)
) ENGINE=InnoDB;

-- Les rôles déjà installés reçoivent les nouveaux droits (une installation neuve les reçoit par le seed).
INSERT IGNORE INTO role_permissions (role_id, permission)
SELECT r.id, p.permission
  FROM roles r
  JOIN (
    SELECT 'manager' AS code, 'sales.read' AS permission UNION ALL
    SELECT 'manager', 'quotes.write' UNION ALL
    SELECT 'manager', 'invoices.write' UNION ALL
    SELECT 'manager', 'invoices.emit' UNION ALL
    SELECT 'manager', 'products.manage' UNION ALL
    SELECT 'commercial', 'sales.read' UNION ALL
    SELECT 'commercial', 'quotes.write' UNION ALL
    SELECT 'lecture', 'sales.read'
  ) p ON p.code = r.code;
