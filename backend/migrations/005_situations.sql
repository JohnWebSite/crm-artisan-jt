-- Factures de situation : facturation d'un devis à l'avancement.
--  - invoices.situation_no : rang de la situation sur son devis (1, 2, 3…) ;
--  - chaque ligne d'une situation renvoie à la ligne du devis qu'elle facture et porte l'avancement CUMULÉ atteint.

ALTER TABLE invoices
  ADD COLUMN situation_no INT NULL AFTER is_deposit;

ALTER TABLE invoice_lines
  ADD COLUMN quote_line_id INT UNSIGNED NULL,
  ADD COLUMN progress_pct DECIMAL(5,2) NULL,
  ADD KEY idx_il_quote_line (quote_line_id),
  ADD CONSTRAINT fk_il_quote_line FOREIGN KEY (quote_line_id) REFERENCES quote_lines(id) ON DELETE SET NULL;
