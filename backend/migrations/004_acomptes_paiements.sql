-- Acomptes et paiements partiels.
--  - une facture d'acompte est une facture comme une autre (même suite de numéros), marquée is_deposit ;
--  - la facture finale d'un devis porte des lignes de déduction (deposit_of_id) générées par le serveur ;
--  - chaque règlement est une ligne de `payments` ; paid_cents et balance_cents sont tenus à jour par le module.

ALTER TABLE invoices
  ADD COLUMN is_deposit TINYINT(1) NOT NULL DEFAULT 0 AFTER kind,
  ADD COLUMN paid_cents BIGINT NOT NULL DEFAULT 0 AFTER total_ttc_cents,
  ADD COLUMN balance_cents BIGINT NULL AFTER paid_cents;   -- reste dû ; NULL tant que la facture n'est pas émise

ALTER TABLE invoice_lines
  ADD COLUMN deposit_of_id INT UNSIGNED NULL,               -- ligne de déduction : la facture d'acompte déduite
  ADD CONSTRAINT fk_il_deposit FOREIGN KEY (deposit_of_id) REFERENCES invoices(id);

CREATE TABLE payments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT UNSIGNED NOT NULL,
  paid_on DATE NOT NULL,
  amount_cents BIGINT NOT NULL,
  method VARCHAR(20) NOT NULL DEFAULT 'virement',
  reference VARCHAR(120) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_pay_invoice (invoice_id),
  KEY idx_pay_date (paid_on),
  CONSTRAINT fk_pay_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id),
  CONSTRAINT fk_pay_creator FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB;

INSERT INTO statuses (axis_id, code, label, color, position, is_initial)
SELECT a.id, 'partielle', 'Payée en partie', '#0284c7', 2, 0
  FROM status_axes a
 WHERE a.code = 'facture' AND NOT EXISTS (SELECT 1 FROM statuses s WHERE s.axis_id = a.id AND s.code = 'partielle');

-- Reprise de l'existant : une facture déjà « payée » reçoit un règlement unique du montant total.
INSERT INTO payments (invoice_id, paid_on, amount_cents, method, created_by)
SELECT i.id, COALESCE(i.paid_at, i.issue_date), i.total_ttc_cents, 'autre', i.owner_id
  FROM invoices i JOIN statuses s ON s.id = i.status_facture_id
 WHERE s.code = 'payee' AND i.kind = 'invoice' AND i.number IS NOT NULL;

UPDATE invoices i
  LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS s FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
  LEFT JOIN (SELECT credit_of_id, SUM(total_ttc_cents) AS s FROM invoices
              WHERE kind = 'credit' AND number IS NOT NULL AND deleted_at IS NULL GROUP BY credit_of_id) c ON c.credit_of_id = i.id
   SET i.paid_cents = COALESCE(p.s, 0),
       i.balance_cents = i.total_ttc_cents - COALESCE(p.s, 0) - COALESCE(c.s, 0)
 WHERE i.kind = 'invoice' AND i.number IS NOT NULL;
