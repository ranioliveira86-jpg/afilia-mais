// Instagram pela API oficial de publicação em conta profissional.
// Feed: um carrossel por lote (até 10 produtos). Stories: um por produto.
// A imagem precisa estar em URL pública (as fotos da Shopee já estão).
// Duas formas de conectar: "Entrar com Instagram" (graph.instagram.com, sem Página do Facebook)
// ou ID + token colados (graph.facebook.com). Cada conexão guarda qual servidor usar em "graph".
import { config, loginUnificadoConfigured } from '../config.js';
import { lerConexao, salvarConexao } from '../conexoes.js';

async function g(base, metodo, caminho, params) {
  const url = new URL(`${base || config.instagram.graph}/${caminho}`);
  const opts = { method: metodo };
  if (metodo === 'GET') for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  else { opts.headers = { 'Content-Type': 'application/x-www-form-urlencoded' }; opts.body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])); }
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('Instagram: ' + (j.error?.message || `HTTP ${r.status}`));
  return j;
}

export async function testarInstagram({ igUserId, accessToken, graph }) {
  return g(graph, 'GET', igUserId, { fields: 'username,account_type', access_token: accessToken });
}

/* ---------- Entrar com Instagram ---------- */
export const ESCOPOS_LOGIN = ['instagram_business_basic', 'instagram_business_content_publish'];

export function urlLoginInstagram(redirectUri, state) {
  if (loginUnificadoConfigured()) {
    const f = new URL('https://www.facebook.com/dialog/oauth');
    f.searchParams.set('client_id', config.meta.appId);
    f.searchParams.set('config_id', config.meta.loginConfigId);
    f.searchParams.set('redirect_uri', redirectUri);
    f.searchParams.set('response_type', 'code');
    f.searchParams.set('override_default_response_type', 'true');
    f.searchParams.set('state', state);
    return f.toString();
  }
  const u = new URL('https://www.instagram.com/oauth/authorize');
  u.searchParams.set('client_id', config.instagram.appId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', ESCOPOS_LOGIN.join(','));
  u.searchParams.set('state', state);
  return u.toString();
}

// Troca o código do retorno por um token de longa duração (60 dias) e lê o perfil.
export async function concluirLoginInstagram(code, redirectUri) {
  if (loginUnificadoConfigured()) return concluirLoginUnificado(code, redirectUri);
  const limpo = String(code || '').replace(/#_$/, '');
  const r = await fetch('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.instagram.appId, client_secret: config.instagram.appSecret,
      grant_type: 'authorization_code', redirect_uri: redirectUri, code: limpo,
    }),
  });
  const j = await r.json().catch(() => ({}));
  const curto = j.data?.[0]?.access_token || j.access_token;
  if (!r.ok || !curto) throw new Error('Instagram: ' + (j.error_message || j.error?.message || 'não foi possível concluir o login'));
  const graph = config.instagram.loginGraph;
  const longo = await g(graph, 'GET', 'access_token', { grant_type: 'ig_exchange_token', client_secret: config.instagram.appSecret, access_token: curto });
  const accessToken = longo.access_token;
  const eu = await g(graph, 'GET', 'me', { fields: 'user_id,username,account_type', access_token: accessToken });
  return {
    igUserId: String(eu.user_id || eu.id), usuario: '@' + eu.username, tipo: eu.account_type, accessToken, graph,
    expira: Date.now() + Number(longo.expires_in || 5184000) * 1000,
  };
}

// Login unificado: troca o código por um token na Graph API do Facebook e descobre qual conta
// do Instagram a pessoa liberou. O token do modelo da Meta não expira.
async function concluirLoginUnificado(code, redirectUri) {
  const { appId, appSecret } = config.meta;
  const graph = config.instagram.graph;
  const t = await g(graph, 'GET', 'oauth/access_token', { client_id: appId, client_secret: appSecret, redirect_uri: redirectUri, code: String(code || '') });
  const accessToken = t.access_token;
  if (!accessToken) throw new Error('Instagram: a Meta não devolveu o token.');
  let igUserId = null;
  try {
    const d = await g(graph, 'GET', 'debug_token', { input_token: accessToken, access_token: `${appId}|${appSecret}` });
    const alvos = (d.data?.granular_scopes || []).filter(s => /^instagram_/.test(s.scope)).flatMap(s => s.target_ids || []);
    igUserId = alvos[0] || null;
  } catch { /* tenta pelas Páginas abaixo */ }
  if (!igUserId) {
    const p = await g(graph, 'GET', 'me/accounts', { fields: 'instagram_business_account', access_token: accessToken }).catch(() => ({ data: [] }));
    igUserId = (p.data || []).map(x => x.instagram_business_account?.id).find(Boolean) || null;
  }
  if (!igUserId) throw new Error('Instagram: nenhuma conta profissional foi liberada.');
  const eu = await testarInstagram({ igUserId, accessToken, graph });
  return { igUserId: String(igUserId), usuario: '@' + eu.username, tipo: eu.account_type, accessToken, modo: 'unificado' };
}

// O token dura 60 dias. Antes de disparar, renova se faltar menos de 15 dias.
export async function renovarSeNecessario(uid) {
  const c = lerConexao(uid, 'instagram');
  const { graph, expira } = c.dados;
  if (!c.ok || graph !== config.instagram.loginGraph || !c.segredo.accessToken) return;
  if (expira && expira - Date.now() > 15 * 864e5) return;
  try {
    const j = await g(graph, 'GET', 'refresh_access_token', { grant_type: 'ig_refresh_token', access_token: c.segredo.accessToken });
    salvarConexao(uid, 'instagram', { ...c.dados, expira: Date.now() + Number(j.expires_in || 5184000) * 1000 }, { accessToken: j.access_token });
  } catch (e) { console.warn('[instagram] não consegui renovar o token:', e.message); }
}

/* ---------- Publicação ---------- */
async function aguardarPronto(graph, id, accessToken) {
  for (let i = 0; i < 20; i++) {
    const j = await g(graph, 'GET', id, { fields: 'status_code', access_token: accessToken });
    if (j.status_code === 'FINISHED' || !j.status_code) return;
    if (j.status_code === 'ERROR') throw new Error('Instagram recusou a imagem.');
    await new Promise(r => setTimeout(r, 3000));
  }
}

async function publicar(graph, igUserId, accessToken, creationId) {
  await aguardarPronto(graph, creationId, accessToken);
  const j = await g(graph, 'POST', `${igUserId}/media_publish`, { creation_id: creationId, access_token: accessToken });
  return j.id;
}

export async function postarStory({ igUserId, accessToken, graph }, produto) {
  const c = await g(graph, 'POST', `${igUserId}/media`, { media_type: 'STORIES', image_url: produto.img, access_token: accessToken });
  return publicar(graph, igUserId, accessToken, c.id);
}

export async function postarFeed({ igUserId, accessToken, graph }, produtos, legenda) {
  const lista = produtos.filter(p => /^https?:\/\//.test(p.img)).slice(0, 10);
  if (!lista.length) throw new Error('Nenhuma imagem pública para o carrossel.');
  if (lista.length === 1) {
    const c = await g(graph, 'POST', `${igUserId}/media`, { image_url: lista[0].img, caption: legenda, access_token: accessToken });
    return publicar(graph, igUserId, accessToken, c.id);
  }
  const filhos = [];
  for (const p of lista) {
    const c = await g(graph, 'POST', `${igUserId}/media`, { image_url: p.img, is_carousel_item: true, access_token: accessToken });
    filhos.push(c.id);
  }
  const car = await g(graph, 'POST', `${igUserId}/media`, { media_type: 'CAROUSEL', children: filhos.join(','), caption: legenda, access_token: accessToken });
  return publicar(graph, igUserId, accessToken, car.id);
}
