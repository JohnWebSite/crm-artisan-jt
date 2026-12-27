/**
 * Normalise un numéro de téléphone.
 * Numéro français : affichage sur 10 chiffres (« 0612345678 ») et forme E.164 (« +33612345678 »).
 * Numéro étranger : doit être saisi avec son indicatif (+32…, 0032…).
 * Lève une erreur si le numéro est invalide.
 */
function normalizePhone(raw) {
  const s = String(raw).trim();
  let digits = s.replace(/\D/g, '');
  let international = s.startsWith('+');
  if (!international && digits.startsWith('00')) {
    digits = digits.slice(2);
    international = true;
  }
  if (international) {
    if (digits.startsWith('33')) {
      const rest = digits.slice(2).replace(/^0/, '');
      if (rest.length !== 9) throw new Error('Numéro de téléphone invalide');
      return { display: '0' + rest, e164: '+33' + rest };
    }
    if (digits.length < 8 || digits.length > 15) throw new Error('Numéro de téléphone invalide');
    return { display: '+' + digits, e164: '+' + digits };
  }
  if (digits.length === 10 && digits[0] === '0') return { display: digits, e164: '+33' + digits.slice(1) };
  if (digits.length === 9 && digits[0] !== '0') return { display: '0' + digits, e164: '+33' + digits };
  throw new Error('Numéro de téléphone invalide (10 chiffres attendus)');
}

module.exports = { normalizePhone };
