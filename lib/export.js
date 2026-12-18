'use strict';
// CSV rows shaped like the audit spreadsheet: one row per issue.
const HEADERS = ['Site', 'Page URL', 'Issue ID', 'WCAG criterion', 'Level', 'Principle', 'Severity', 'Issue', 'Elements affected', 'Who is affected', 'Recommended fix', 'Found with', 'Example element'];

function esc(v) {
  const s = String(v == null ? '' : v);
  // Neutralise spreadsheet formulas in text taken from scanned pages.
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function rowsFor(report) {
  let host = report.url;
  try { host = new URL(report.finalUrl || report.url).hostname; } catch (e) { /* keep raw */ }
  return report.issues.map((i, idx) => [
    host, report.finalUrl || report.url, 'L-' + String(idx + 1).padStart(3, '0'),
    i.sc.map((s) => s.num).join(' '), i.level, i.principle,
    i.severity.charAt(0).toUpperCase() + i.severity.slice(1), i.title, i.nodesCount,
    i.who.join('; '), i.fix, i.source === 'axe' ? 'axe-core ' + report.engine.axe : 'Lens keyboard and layout checks',
    i.nodes[0] ? i.nodes[0].selector : ''
  ]);
}

function toCsv(reports) {
  const lines = [HEADERS.map(esc).join(',')];
  for (const r of reports) for (const row of rowsFor(r)) lines.push(row.map(esc).join(','));
  return lines.join('\r\n') + '\r\n';
}

module.exports = { toCsv, HEADERS, rowsFor };
