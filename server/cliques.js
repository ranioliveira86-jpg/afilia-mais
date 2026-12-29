// Cliques dos links. A API de afiliados da Shopee não informa cliques, então a pessoa exporta o "Relatório de cliques"
// no Portal do Afiliado e envia aqui. Guardamos só o ID do clique (para não contar duas vezes), o dia e se veio de link do app.
import { db, agora } from './db.js';
import { linkDoApp } from './shopee.js';
import { hojeBR, somarDias } from './relatorio.js';

const MAX_DIAS = 366;
const semAcento = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function lerTexto(buf) {
  if (buf[0] === 0x50 && buf[1] === 0x4b) throw new Error('Esse arquivo é uma planilha do Excel. Envie o CSV como a Shopee gerou, sem abrir e salvar no Excel.');
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}

// CSV com aspas. O separador muda se a pessoa salvou o arquivo de novo, então vem do cabeçalho.
function* linhasCsv(texto) {
  const cab = texto.slice(0, texto.search(/[\r\n]|$/));
  const sep = [',', ';', '\t'].map(s => [s, cab.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  let linha = [], campo = '', aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspas) { if (c !== '"') campo += c; else if (texto[i + 1] === '"') { campo += '"'; i++; } else aspas = false; }
    else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; }
    else if (c === '\n') { linha.push(campo); yield linha; linha = []; campo = ''; }
    else if (c !== '\r') campo += c;
  }
  if (campo || linha.length) { linha.push(campo); yield linha; }
}

function diaDe(texto) {
  const s = String(texto || '').trim();
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s), br = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(s);
  const [a, m, d] = iso ? iso.slice(1) : br ? [br[3], br[2], br[1]] : [];
  if (!a) return null;
  const dia = `${a}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const t = new Date(dia + 'T00:00:00Z');
  return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(dia) ? dia : null;
}

export function lerRelatorio(buf) {
  const linhas = linhasCsv(lerTexto(buf).replace(/^\uFEFF/, ''));
  const cab = (linhas.next().value || []).map(semAcento);
  const achar = re => cab.findIndex(c => re.test(c));
  const iId = achar(/^id\b.*cli(que|ck)|^click.?id/), iTempo = achar(/^(tempo|data|horario|hora)\b.*cli(que|ck)|^click.?time/), iSub = achar(/^sub.?id/);
  if (iId < 0 || iTempo < 0) throw new Error('Esse não parece ser o Relatório de cliques da Shopee. Exporte em Relatório, Relatório de cliques, e envie o arquivo sem alterar.');
  const cliques = new Map();
  let semData = 0;
  for (const l of linhas) {
    const id = String(l[iId] || '').trim();
    if (!id) continue;
    const dia = diaDe(l[iTempo]);
    if (!dia) { semData++; continue; }
    cliques.set(id, { dia, app: iSub >= 0 && linkDoApp(l[iSub]) });
  }
  if (semData) throw new Error('Não consegui ler a data de alguns cliques desse arquivo. Baixe o relatório de novo e envie sem abrir no Excel.');
  if (!cliques.size) throw new Error('Esse relatório está sem cliques. Confira o período escolhido na Shopee.');
  return cliques;
}

export function importarCliques(uid, buf) {
  const cliques = lerRelatorio(buf);
  const dias = [...cliques.values()].map(c => c.dia).reduce(([a, b], d) => [d < a ? d : a, d > b ? d : b], ['9999', '0000']);
  const ins = db.prepare('INSERT OR IGNORE INTO cliques (usuario_id, clique_id, dia, app) VALUES (?, ?, ?, ?)');
  let novos = 0;
  db.exec('BEGIN');
  try {
    for (const [id, c] of cliques) novos += Number(ins.run(uid, id, c.dia, c.app ? 1 : 0).changes);
    db.prepare('INSERT INTO cliques_relatorios (usuario_id, de, ate, quando) VALUES (?, ?, ?, ?)').run(uid, dias[0], dias[1], agora());
    const limite = somarDias(hojeBR(), -MAX_DIAS);
    db.prepare('DELETE FROM cliques WHERE usuario_id = ? AND dia < ?').run(uid, limite);
    db.prepare('DELETE FROM cliques_relatorios WHERE usuario_id = ? AND ate < ?').run(uid, limite);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { total: cliques.size, novos, de: dias[0], ate: dias[1] };
}

// diasCom: quantos dias do período estão dentro de algum relatório enviado. Zero quer dizer "sem dados", não "zero cliques".
export function cliquesDe(uid, de, ate) {
  const t = db.prepare('SELECT COUNT(*) total, COALESCE(SUM(app), 0) app FROM cliques WHERE usuario_id = ? AND dia BETWEEN ? AND ?').get(uid, de, ate);
  const rel = db.prepare('SELECT de, ate FROM cliques_relatorios WHERE usuario_id = ? AND ate >= ? AND de <= ?').all(uid, de, ate);
  let dias = 0, diasCom = 0;
  for (let d = de; d <= ate; d = somarDias(d, 1)) { dias++; if (rel.some(r => r.de <= d && d <= r.ate)) diasCom++; }
  return { total: t.total, app: t.app, dias, diasCom };
}

export function apagarCliques(uid) {
  db.prepare('DELETE FROM cliques WHERE usuario_id = ?').run(uid);
  db.prepare('DELETE FROM cliques_relatorios WHERE usuario_id = ?').run(uid);
}
