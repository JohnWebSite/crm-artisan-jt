-- Avenants et retenue de garantie.
--  - un avenant est un devis rattaché à un devis accepté (parent_id), numéroté « <devis>-A<rang> » ;
--    une fois accepté, ses lignes font partie du marché (situations, facture finale, acomptes du devis d'origine) ;
--  - la retenue de garantie est un pourcentage fixé sur le devis et repris sur ses factures : la facture reste due
--    en totalité, mais retention_cents n'est exigible qu'à retention_due.

ALTER TABLE quotes
  ADD COLUMN parent_id INT UNSIGNED NULL AFTER number,
  ADD COLUMN amendment_no INT NULL AFTER parent_id,
  ADD COLUMN retention_pct DECIMAL(4,2) NOT NULL DEFAULT 0 AFTER valid_until,
  ADD KEY idx_quotes_parent (parent_id),
  ADD CONSTRAINT fk_quotes_parent FOREIGN KEY (parent_id) REFERENCES quotes(id);

ALTER TABLE invoices
  ADD COLUMN retention_pct DECIMAL(4,2) NOT NULL DEFAULT 0 AFTER balance_cents,
  ADD COLUMN retention_cents BIGINT NOT NULL DEFAULT 0 AFTER retention_pct,
  ADD COLUMN retention_due DATE NULL AFTER retention_cents;

INSERT INTO statuses (axis_id, code, label, color, position, is_initial)
SELECT a.id, 'retenue', 'Réglée hors retenue', '#0d9488', 3, 0
  FROM status_axes a
 WHERE a.code = 'facture' AND NOT EXISTS (SELECT 1 FROM statuses s WHERE s.axis_id = a.id AND s.code = 'retenue');
