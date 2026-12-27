// Mise en page PDF d'un devis, d'une facture ou d'un avoir (A4, polices standard : aucun fichier à embarquer).
const PDFDocument = require('pdfkit');
const { fmtEuro, fmtRate, lineTotal } = require('../core/money');

const M = 42; // marge
const W = 595.28 - 2 * M; // largeur utile
const BOTTOM = 841.89 - 70; // limite basse du contenu (le pied de page est en dessous)
const INK = '#111827';
const GREY = '#6b7280';
const LINE = '#d1d5db';

// Les polices standard d'un PDF ne connaissent que le jeu « WinAnsi » : on remplace ce qui n'y figure pas.
const EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const safe = (v) =>
  String(v ?? '')
    .replace(/[   ]/g, ' ')
    .replace(/\r/g, '')
    .replace(/[^\n\x20-\x7e¡-ÿ]/g, (c) => (EXTRA.includes(c) ? c : '?'));
const fmtDay = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const fmtQty = (q) => String(Number(q)).replace('.', ',');

function render(d, stream) {
  const { doc: h, lines, totals, parties } = d;
  const isQuote = d.kind === 'quotes';
  const isCredit = h.kind === 'credit';
  const draft = isQuote ? d.status?.code === 'brouillon' : !h.number;
  const title = isQuote ? (h.parent_id ? 'AVENANT' : 'DEVIS') : isCredit ? 'AVOIR' : h.is_deposit ? 'FACTURE D’ACOMPTE' : h.situation_no ? 'FACTURE DE SITUATION' : 'FACTURE';
  const seller = parties.seller;
  const client = parties.client;
  const exempt = !!parties.vat_exempt;
  const hasDiscount = lines.some((l) => Number(l.discount_pct) > 0);

  const pdf = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: safe(`${title} ${h.number || ''}`.trim()), Author: safe(seller.name || '') } });
  pdf.pipe(stream);
  const font = (bold, size, color = INK) => pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);

  // ── En-tête : vendeur à gauche, nature et références du document à droite ──
  font(true, 15).text(safe(seller.name || 'Votre entreprise'), M, M, { width: W * 0.55 });
  font(false, 9, GREY);
  for (const part of [seller.address, seller.phone && `Tél. ${seller.phone}`, seller.email, seller.siret && `SIRET ${seller.siret}`, !exempt && seller.vat_number && `TVA ${seller.vat_number}`]) {
    if (part) pdf.text(safe(part), { width: W * 0.55 });
  }
  const leftEnd = pdf.y;

  const rx = M + W * 0.6;
  const rw = W * 0.4;
  font(true, h.is_deposit || h.situation_no ? 16 : 20).text(safe(title), rx, M, { width: rw, align: 'right' });
  font(true, 10).text(safe(h.number ? `N° ${h.number}` : 'Brouillon — sans numéro'), rx, pdf.y + 2, { width: rw, align: 'right' });
  font(false, 9, GREY);
  const refs = [];
  if (h.issue_date) refs.push(`Date : ${fmtDay(h.issue_date)}`);
  if (isQuote && h.valid_until) refs.push(`Valable jusqu'au ${fmtDay(h.valid_until)}`);
  if (!isQuote && !isCredit && h.due_date) refs.push(`Échéance : ${fmtDay(h.due_date)}`);
  if (h.situation_no) refs.push(`Situation n° ${h.situation_no}`);
  if (d.amendment) refs.push(`Avenant n° ${d.amendment.no} au devis ${d.amendment.parent_number}`);
  if (d.links?.quote) refs.push(`Devis ${d.links.quote.number}`);
  if (d.links?.credit_of) refs.push(`Sur la facture ${d.links.credit_of.number}`);
  for (const r of refs) pdf.text(safe(r), rx, pdf.y + 1, { width: rw, align: 'right' });

  // ── Client ──
  let y = Math.max(leftEnd, pdf.y) + 22;
  const cx = M + W * 0.52;
  const cw = W * 0.48;
  font(false, 8, GREY).text('CLIENT', cx, y, { width: cw });
  font(true, 11).text(safe(client.name), cx, pdf.y + 3, { width: cw });
  font(false, 10);
  if (client.attention) pdf.text(safe(`À l'attention de ${client.attention}`), { width: cw });
  if (client.address) pdf.text(safe(client.address), { width: cw });
  if (client.zip || client.city) pdf.text(safe([client.zip, client.city].filter(Boolean).join(' ')), { width: cw });
  y = pdf.y + 20;

  if (h.title) {
    font(true, 10).text(safe(`Objet : ${h.title}`), M, y, { width: W });
    y = pdf.y + 12;
  }

  // ── Tableau des lignes ──
  const cols = [
    { key: 'label', label: 'Désignation', w: 0, align: 'left' },
    { key: 'qty', label: 'Qté', w: 44, align: 'right' },
    { key: 'unit', label: 'Unité', w: 40, align: 'left' },
    { key: 'pu', label: 'P.U. HT', w: 66, align: 'right' },
    hasDiscount && { key: 'disc', label: 'Remise', w: 44, align: 'right' },
    !exempt && { key: 'vat', label: 'TVA', w: 40, align: 'right' },
    { key: 'total', label: 'Total HT', w: 72, align: 'right' },
  ].filter(Boolean);
  cols[0].w = W - cols.slice(1).reduce((s, c) => s + c.w, 0);
  let x = M;
  for (const c of cols) {
    c.x = x;
    x += c.w;
  }
  const PAD = 5;
  const cell = (c, value, yy, opts = {}) => pdf.text(safe(value), c.x + PAD, yy, { width: c.w - 2 * PAD, align: c.align, ...opts });

  const tableHead = () => {
    pdf.rect(M, y, W, 20).fill('#f3f4f6');
    font(true, 8.5, '#374151');
    for (const c of cols) cell(c, c.label, y + 6, { lineBreak: false });
    y += 20;
  };
  const newPage = () => {
    pdf.addPage();
    y = M;
  };
  tableHead();

  for (const l of lines) {
    font(true, 9.5);
    const wLabel = cols[0].w - 2 * PAD;
    const hLabel = pdf.heightOfString(safe(l.label), { width: wLabel });
    font(false, 8.5);
    const hDesc = l.description ? pdf.heightOfString(safe(l.description), { width: wLabel }) + 2 : 0;
    const rowH = hLabel + hDesc + 12;
    if (y + rowH > BOTTOM) {
      newPage();
      tableHead();
    }
    font(true, 9.5);
    cell(cols[0], l.label, y + 6);
    if (l.description) {
      font(false, 8.5, GREY);
      cell(cols[0], l.description, y + 6 + hLabel + 2);
    }
    font(false, 9.5);
    for (const c of cols.slice(1)) {
      const v = {
        qty: fmtQty(l.quantity), unit: l.unit || '', pu: fmtEuro(l.unit_price_cents, { symbol: false }),
        disc: Number(l.discount_pct) > 0 ? `${fmtQty(l.discount_pct)} %` : '', vat: fmtRate(l.vat_rate),
        total: fmtEuro(lineTotal(l), { symbol: false }),
      }[c.key];
      cell(c, v, y + 6, { lineBreak: false });
    }
    y += rowH;
    pdf.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor(LINE).stroke();
  }
  if (!lines.length) {
    font(false, 9.5, GREY).text('Aucune ligne.', M + PAD, y + 8);
    y += 28;
  }

  // ── Totaux ──
  const rows = [['Total HT', fmtEuro(totals.ht)]];
  if (!exempt) for (const r of totals.byRate.filter((b) => b.rate > 0 || totals.byRate.length > 1)) rows.push([`TVA ${fmtRate(r.rate)} sur ${fmtEuro(r.base)}`, fmtEuro(r.vat)]);
  const totalLabel = exempt ? 'Net à payer' : isCredit ? 'Total TTC de l’avoir' : 'Total TTC';
  const blockH = rows.length * 16 + 34;
  if (y + blockH + 10 > BOTTOM) newPage();
  y += 12;
  const tx = M + W - 250;
  for (const [label, value] of rows) {
    font(false, 9.5, '#374151').text(safe(label), tx, y, { width: 160 });
    font(false, 9.5).text(safe(value), tx + 160, y, { width: 90 - PAD, align: 'right' });
    y += 16;
  }
  pdf.rect(tx - 8, y, 258, 24).fill(INK);
  font(true, 11, '#ffffff').text(safe(totalLabel), tx, y + 7, { width: 150 });
  font(true, 11, '#ffffff').text(safe(fmtEuro(totals.ttc)), tx + 130, y + 7, { width: 120 - PAD, align: 'right' });
  y += 38;

  // ── Mentions ──
  const para = (textValue, { bold = false, size = 8.5, color = '#374151', gap = 8 } = {}) => {
    if (!textValue) return;
    font(bold, size, color);
    const hh = pdf.heightOfString(safe(textValue), { width: W });
    if (y + hh > BOTTOM) newPage();
    pdf.text(safe(textValue), M, y, { width: W });
    y = pdf.y + gap;
  };
  if (exempt) para('TVA non applicable, art. 293 B du CGI.');
  if (d.amendment) {
    para(`Montant du marché avant cet avenant : ${fmtEuro(d.amendment.before_ht)} HT. Après cet avenant : ${fmtEuro(d.amendment.after_ht)} HT. Les autres conditions du devis ${d.amendment.parent_number} restent inchangées.`, { size: 9.5, color: INK });
  }
  if (isQuote && Number(h.retention_pct) > 0) {
    para(`Retenue de garantie : ${fmtQty(h.retention_pct)} % du montant de chaque facture, payable un an après la réception des travaux (loi n° 71-584 du 16 juillet 1971).`, { size: 9.5, color: INK });
  }
  if (d.situation && d.situation.quote_ht > 0) {
    const s = d.situation;
    const pct = String(Math.round((s.cumul_ht / s.quote_ht) * 1000) / 10).replace('.', ',');
    para(`Avancement cumulé après cette situation : ${fmtEuro(s.cumul_ht)} HT facturés sur un marché de ${fmtEuro(s.quote_ht)} HT, soit ${pct} %.`, { size: 9.5, color: INK });
  }
  if (h.notes) para(h.notes, { size: 9.5, color: INK });
  if (isQuote) {
    para(h.valid_until ? `Devis valable jusqu'au ${fmtDay(h.valid_until)}.` : null);
    if (y + 95 > BOTTOM) newPage();
    y += 6;
    pdf.rect(M + W - 250, y, 250, 84).lineWidth(0.7).strokeColor(LINE).stroke();
    const signed = d.portal && d.portal.signed;
    if (signed) {
      // Signature en ligne : mention et tracé reportés dans le cadre.
      const at = String(signed.at instanceof Date ? signed.at.toISOString() : signed.at);
      font(true, 8.5, INK).text(safe(`Bon pour accord — signé en ligne le ${fmtDay(at)} par ${signed.name}`), M + W - 242, y + 8, { width: 234 });
      const bx = M + W - 242, by = y + 32, bw = 234, bh = 46;
      pdf.save().lineWidth(1).strokeColor(INK).lineCap('round').lineJoin('round');
      for (const stroke of signed.strokes || []) {
        if (stroke.length < 2) continue;
        pdf.moveTo(bx + (stroke[0][0] / 1000) * bw, by + (stroke[0][1] / 300) * bh);
        for (const [px, py] of stroke.slice(1)) pdf.lineTo(bx + (px / 1000) * bw, by + (py / 300) * bh);
        pdf.stroke();
      }
      pdf.restore();
    } else font(false, 8.5, GREY).text('Bon pour accord — date, nom et signature du client :', M + W - 242, y + 8, { width: 234 });
    y += 96;
  } else if (!isCredit) {
    const payments = d.payments || [];
    if (d.credited > 0) para(`Avoirs émis sur cette facture : ${fmtEuro(d.credited)}.`, { size: 9.5, color: INK, gap: 3 });
    for (const p of payments) para(`Règlement reçu le ${fmtDay(p.paid_on)} (${p.method_label}) : ${fmtEuro(p.amount_cents)}`, { size: 9.5, color: INK, gap: 3 });
    if (payments.length || d.credited > 0) y += 4;
    const strong = { bold: true, size: 9.5, color: INK };
    const r = d.retention; // part exigible plus tard : elle reste due, mais n'entre pas dans le « à payer maintenant »
    if (r) para(`Retenue de garantie de ${fmtQty(r.pct)} % : ${fmtEuro(r.cents)}, exigible le ${r.due ? fmtDay(r.due) : 'un an après la réception des travaux'}.`, { size: 9.5, color: INK, gap: 3 });
    const by = h.due_date ? `, au plus tard le ${fmtDay(h.due_date)}` : '';
    if (d.status?.code === 'payee') para(`Facture acquittée${h.paid_at ? ` le ${fmtDay(h.paid_at)}` : ''}.`, strong);
    else if (d.status?.code === 'annulee') para('Facture annulée par avoir.', strong);
    else if (d.status?.code === 'retenue') para('Facture réglée, hors retenue de garantie.', strong);
    else if (payments.length || d.credited > 0) para(`Reste à payer${r ? ' hors retenue de garantie' : ''} : ${fmtEuro(r ? r.payable_now : h.balance_cents)}${by}.`, strong);
    else if (r) para(`Net à payer hors retenue de garantie : ${fmtEuro(r.payable_now)}${by}.`, strong);
    else if (h.due_date) para(`À régler au plus tard le ${fmtDay(h.due_date)}.`, strong);
    para(parties.terms);
  }

  // ── Sur chaque page : filigrane de brouillon, mentions légales et numéro de page ──
  const range = pdf.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    pdf.switchToPage(range.start + i);
    if (draft) {
      pdf.save();
      pdf.rotate(-35, { origin: [297, 420] });
      pdf.font('Helvetica-Bold').fontSize(90).fillColor('#9ca3af').fillOpacity(0.18).text('BROUILLON', 0, 380, { width: 595, align: 'center', lineBreak: false });
      pdf.restore();
    }
    const legal = [seller.name, seller.legal].filter(Boolean).join(' — ');
    font(false, 7.5, GREY);
    pdf.page.margins.bottom = 0; // écrire sous la marge sans déclencher de saut de page
    pdf.text(safe(legal), M, 841.89 - 56, { width: W - 60, height: 30, ellipsis: true });
    pdf.text(`Page ${i + 1} / ${range.count}`, M + W - 60, 841.89 - 56, { width: 60, align: 'right', lineBreak: false });
  }
  pdf.end();
}

module.exports = { render, safe };
