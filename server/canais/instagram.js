// Instagram pela API oficial de publicação em conta profissional.
// Feed: um carrossel por lote (até 10 produtos). Stories: um por produto.
// A imagem precisa estar em URL pública (as fotos da Shopee já estão).
//
// Duas formas de conectar:
// - "Entrar com Instagram" (via: 'instagram'): o cliente faz login na tela oficial do
//   Instagram e autoriza. Usa graph.instagram.com. O acesso vale 60 dias e é renovado sozinho.
// - Manual (ID + token da Graph API do Facebook): usa graph.facebook.com.
import { config } from '../config.js';

const base = cred => (cred.via === 'instagram' ? config.instagram.graphIg : config.instagram.graph);

async function g(cred, metodo, caminho, params) {
  const url = new URL(`${base(cred)}/${caminho}`);
  const opts = { method: metodo };
  const p = { ...params, access_token: cred.accessToken };
  if (metodo === 'GET') for (const [k, v] of Object.entries(p)) url.searchParams.set(k, v);
  else { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(p); }
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('Instagram: ' + (j.error?.message || j.error_message || `HTTP ${r.status}`));
  return j;
}

export async function testarInstagram(cred) {
  return g(cred, 'GET', cred.igUserId, { fields: 'username,account_type' });
}

async function aguardarPronto(cred, id) {
  for (let i = 0; i < 20; i++) {
    const j = await g(cred, 'GET', id, { fields: 'status_code' });
    if (j.status_code === 'FINISHED' || !j.status_code) return;
    if (j.status_code === 'ERROR') throw new Error('Instagram recusou a imagem.');
    await new Promise(r => setTimeout(r, 3000));
  }
}

async function publicar(cred, creationId) {
  await aguardarPronto(cred, creationId);
  const j = await g(cred, 'POST', `${cred.igUserId}/media_publish`, { creation_id: creationId });
  return j.id;
}

export async function postarStory(cred, produto) {
  const c = await g(cred, 'POST', `${cred.igUserId}/media`, { media_type: 'STORIES', image_url: produto.img });
  return publicar(cred, c.id);
}

export async function postarFeed(cred, produtos, legenda) {
  const lista = produtos.filter(p => /^https?:\/\//.test(p.img)).slice(0, 10);
  if (!lista.length) throw new Error('Nenhuma imagem pública para o carrossel.');
  if (lista.length === 1) {
    const c = await g(cred, 'POST', `${cred.igUserId}/media`, { image_url: lista[0].img, caption: legenda });
    return publicar(cred, c.id);
  }
  const filhos = [];
  for (const p of lista) {
    const c = await g(cred, 'POST', `${cred.igUserId}/media`, { image_url: p.img, is_carousel_item: true });
    filhos.push(c.id);
  }
  const car = await g(cred, 'POST', `${cred.igUserId}/media`, { media_type: 'CAROUSEL', children: filhos.join(','), caption: legenda });
  return publicar(cred, car.id);
}

/* ---------- Entrar com Instagram ---------- */
const ESCOPOS = 'instagram_business_basic,instagram_business_content_publish';

export function urlEntrar(state, redirectUri) {
  const u = new URL(config.instagram.oauth);
  u.searchParams.set('client_id', config.instagram.appId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', ESCOPOS);
  u.searchParams.set('state', state);
  return u.toString();
}

async function lerJson(r) {
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || j.error_type) throw new Error('Instagram: ' + (j.error_message || j.error?.message || j.error_description || `HTTP ${r.status}`));
  return j;
}

// Troca o código da volta do login por um acesso de 60 dias e lê a conta.
export async function trocarCodigo(code, redirectUri) {
  const corpo = new URLSearchParams({
    client_id: config.instagram.appId, client_secret: config.instagram.appSecret,
    grant_type: 'authorization_code', redirect_uri: redirectUri, code: String(code).replace(/#_$/, ''),
  });
  const curto = await lerJson(await fetch(config.instagram.tokenUrl, { method: 'POST', body: corpo }));
  const tokenCurto = curto.access_token || curto.data?.[0]?.access_token;
  if (!tokenCurto) throw new Error('Instagram não devolveu o acesso.');
  const lu = new URL(config.instagram.tokenLongo + '/access_token');
  lu.searchParams.set('grant_type', 'ig_exchange_token');
  lu.searchParams.set('client_secret', config.instagram.appSecret);
  lu.searchParams.set('access_token', tokenCurto);
  const longo = await lerJson(await fetch(lu));
  const cred = { via: 'instagram', accessToken: longo.access_token };
  const eu = await g(cred, 'GET', 'me', { fields: 'user_id,username,account_type' });
  return { igUserId: String(eu.user_id || eu.id), usuario: '@' + eu.username, tipo: eu.account_type, accessToken: longo.access_token, expira: Date.now() + (Number(longo.expires_in) || 5184000) * 1000 };
}

// Renova o acesso por mais 60 dias (só funciona com acesso de mais de 24 horas).
export async function renovarToken(accessToken) {
  const u = new URL(config.instagram.tokenLongo + '/refresh_access_token');
  u.searchParams.set('grant_type', 'ig_refresh_token');
  u.searchParams.set('access_token', accessToken);
  const j = await lerJson(await fetch(u));
  return { accessToken: j.access_token, expira: Date.now() + (Number(j.expires_in) || 5184000) * 1000 };
}
