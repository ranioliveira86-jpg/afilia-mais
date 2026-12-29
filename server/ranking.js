// Ranking de comissão entre os usuários do app (últimos 30 dias, sem cancelados).
// Cada comissão é lida com a chave da própria pessoa. Para o navegador vai só a posição dela e o total
// de participantes, nunca nomes nem valores de outras contas.
import { db, agora } from './db.js';
import { lerConexao } from './conexoes.js';
import { relatorio, hojeBR, somarDias } from './relatorio.js';

export const MINIMO_RANKING = 5; // com menos gente que isso o card fica oculto
const HORA = 3600000;
const REFAZER = 20 * HORA, VALIDADE = 72 * HORA;

export function chaveShopee(uid) {
  const { appId, secret } = lerConexao(uid, 'shopee').segredo || {};
  return appId && secret ? { appId, secret } : null;
}

export async function atualizarRanking(uid) {
  const cred = chaveShopee(uid);
  if (!cred) return sairDoRanking(uid);
  const hoje = hojeBR();
  const r = await relatorio(String(uid), cred, somarDias(hoje, -29), hoje);
  if (chaveShopee(uid)?.appId !== cred.appId) return; // a chave mudou enquanto a Shopee respondia
  db.prepare('INSERT INTO ranking (usuario_id, comissao, atualizado) VALUES (?, ?, ?) ON CONFLICT(usuario_id) DO UPDATE SET comissao = excluded.comissao, atualizado = excluded.atualizado')
    .run(uid, r.comissao, agora());
}
export const sairDoRanking = uid => { db.prepare('DELETE FROM ranking WHERE usuario_id = ?').run(uid); };

export function rankingDe(uid) {
  const minhaChave = chaveShopee(uid)?.appId;
  const vistas = new Map(); // a mesma conta da Shopee em dois logins conta uma vez só
  for (const r of db.prepare('SELECT * FROM ranking WHERE atualizado > ?').all(agora() - VALIDADE)) {
    const appId = chaveShopee(r.usuario_id)?.appId;
    if (appId && (r.usuario_id === uid || !vistas.has(appId))) vistas.set(appId, r);
  }
  const eu = vistas.get(minhaChave);
  if (!eu || eu.usuario_id !== uid || vistas.size < MINIMO_RANKING) return null;
  return { posicao: 1 + [...vistas.values()].filter(r => r.comissao > eu.comissao).length, total: vistas.size };
}

let rodando = false;
async function atualizarTodos() {
  if (rodando) return;
  rodando = true;
  try {
    const feitos = new Map(db.prepare('SELECT usuario_id, atualizado FROM ranking').all().map(r => [r.usuario_id, r.atualizado]));
    for (const { usuario_id: uid } of db.prepare("SELECT usuario_id FROM conexoes WHERE tipo = 'shopee'").all()) {
      if (!chaveShopee(uid) || agora() - (feitos.get(uid) || 0) < REFAZER) continue;
      await atualizarRanking(uid).catch(e => console.warn('[ranking]', uid, e.message));
    }
  } finally { rodando = false; }
}
export function iniciarRanking() {
  setInterval(atualizarTodos, HORA);
  setTimeout(atualizarTodos, 30000);
}
