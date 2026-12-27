-- Espace client : un lien secret par devis, pour le consulter, le signer en ligne et suivre ses factures.
ALTER TABLE quotes
  ADD COLUMN public_token CHAR(43) NULL,        -- jeton du lien client (aléatoire, 256 bits)
  ADD COLUMN signed_at DATETIME NULL,           -- signature en ligne : date
  ADD COLUMN signed_name VARCHAR(120) NULL,     --   nom saisi par le signataire
  ADD COLUMN signed_ip VARCHAR(45) NULL,        --   adresse d'où il a signé
  ADD COLUMN signature JSON NULL,               --   tracé (traits en coordonnées entières)
  ADD UNIQUE KEY uq_quotes_token (public_token);
