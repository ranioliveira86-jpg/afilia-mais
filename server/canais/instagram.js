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
  try {
    return await g(graph, 'GET', igUserId, { fields: 'username,account_type', access_token: accessToken });
  } catch (e) {
    // Na conta ligada a uma Página (graph.facebook.com) o campo account_type não existe: pede só o usuário.
    if (!/account_type|inexistente|nonexist/i.test(e.message)) throw e;
    return g(graph, 'GET', igUserId, { fields: 'username', access_token: accessToken });
  }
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
  // Descobre qual conta do Instagram a pessoa liberou. O Meta guarda isso nos escopos
  // granulares do token; o nome do escopo e a forma da lista variam, então testa todos.
  let igUserId = null, eu = null;
  const motivos = [];
  const tentar = async id => {
    try { eu = await testarInstagram({ igUserId: id, accessToken, graph }); igUserId = id; return true; }
    catch (e) { motivos.push(`${id}: ${e.message}`); return false; }
  };
  let escopos = [];
  try {
    const d = await g(graph, 'GET', 'debug_token', { input_token: accessToken, access_token: `${appId}|${appSecret}` });
    escopos = d.data?.granular_scopes || [];
    console.warn('[instagram] escopos do token:', JSON.stringify(escopos.map(s => ({ escopo: s.scope, alvos: (s.target_ids || []).length }))), 'tipo:', d.data?.type);
  } catch (e) { console.warn('[instagram] debug_token falhou:', e.message); }
  const doInstagram = escopos.filter(s => /instagram/i.test(s.scope)).flatMap(s => s.target_ids || []);
  const outros = escopos.filter(s => !/instagram/i.test(s.scope)).flatMap(s => s.target_ids || []);
  for (const id of [...new Set([...doInstagram, ...outros])]) { if (await tentar(id)) break; }
  if (!igUserId) {
    // Os alvos podem ser o portfólio empresarial ou a Página: procura a conta do Instagram ligada a eles.
    for (const id of [...new Set([...outros, ...doInstagram])]) {
      for (const aresta of ['instagram_business_accounts', 'owned_instagram_accounts', 'instagram_accounts', 'connected_instagram_account']) {
        try {
          const r = await g(graph, 'GET', `${id}/${aresta}`, { fields: 'id,username', access_token: accessToken });
          const achada = (r.data || [r]).map(x => x?.id).find(Boolean);
          if (achada && !r.error && await tentar(achada)) break;
        } catch (e) { motivos.push(`${id}/${aresta}: ${e.message}`); }
      }
      if (igUserId) break;
    }
  }
  if (!igUserId) {
    // Token de usuário do sistema: os ativos não vêm nos escopos. Procura pelo que o token enxerga.
    // Pede só campos públicos (nunca o token da Página) e registra o que achou.
    const sondas = [
      // Caminho oficial do login unificado: contas do Instagram liberadas ao token (precisa só de instagram_basic).
      ['me/assigned_instagram_accounts', 'id,username'],
      ['me/accounts', 'id,name,instagram_business_account{id,username}'],
      ['me/assigned_pages', 'id,name,instagram_business_account{id,username}'],
      ['me/businesses', 'id,name'],
      ['me/instagram_accounts', 'id,username'],
      ['me/owned_instagram_accounts', 'id,username'],
    ];
    const negocios = [];
    for (const [caminho, campos] of sondas) {
      try {
        const r = await g(graph, 'GET', caminho, { fields: campos, access_token: accessToken });
        const itens = r.data || [];
        console.warn(`[instagram] sonda ${caminho}:`, JSON.stringify(itens.map(x => ({ id: x.id, nome: x.name || x.username, ig: x.instagram_business_account?.id }))).slice(0, 400));
        if (caminho === 'me/businesses') negocios.push(...itens.map(x => x.id));
        for (const x of itens) {
          const id = x.instagram_business_account?.id || (/instagram/.test(caminho) ? x.id : null);
          if (id && !igUserId) await tentar(id);
        }
      } catch (e) { motivos.push(`${caminho}: ${e.message}`); }
      if (igUserId) break;
    }
    for (const id of negocios) {
      if (igUserId) break;
      for (const aresta of ['instagram_business_accounts', 'owned_instagram_accounts', 'client_instagram_accounts']) {
        try {
          const r = await g(graph, 'GET', `${id}/${aresta}`, { fields: 'id,username', access_token: accessToken });
          console.warn(`[instagram] sonda ${id}/${aresta}:`, JSON.stringify((r.data || []).map(x => ({ id: x.id, nome: x.username }))).slice(0, 400));
          for (const x of r.data || []) { if (!igUserId) await tentar(x.id); }
        } catch (e) { motivos.push(`${id}/${aresta}: ${e.message}`); }
        if (igUserId) break;
      }
    }
  }
  if (!igUserId) {
    console.warn('[instagram] nenhuma conta achada. Tentativas:', motivos.slice(0, 8).join(' | '));
    throw new Error('Instagram: nenhuma conta profissional foi liberada.');
  }
  return { igUserId: String(igUserId), usuario: '@' + eu.username, tipo: eu.account_type || 'BUSINESS', accessToken, modo: 'unificado' };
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
