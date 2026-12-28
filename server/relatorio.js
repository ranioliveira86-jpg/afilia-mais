// Painel de resultados: comissão, pedidos e produtos que mais renderam, direto da API de afiliados
// da Shopee (conversionReport) com as credenciais da própria conta. Os dados nunca são misturados entre contas.
import { graphql, linkDoApp } from './shopee.js';

const FUSO = 'America/Sao_Paulo';
const diaBR = secs => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(secs * 1000));
const inicioBR = iso => Math.floor(new Date(`${iso}T00:00:00-03:00`).getTime() / 1000);
const fimBR = iso => Math.floor(new Date(`${iso}T23:59:59-03:00`).getTime() / 1000);

// Campos que pedimos. Se a Shopee não reconhecer algum, ele sai da consulta e tentamos de novo.
function montarQuery(f, ini, fim, scroll) {
  const lista = (k, extra = '') => f[k].join(' ') + extra;
  const itens = f.item.length ? ` items { ${lista('item')} }` : '';
  const pedidos = (f.pedido.length || itens) ? ` orders { ${lista('pedido')}${itens} }` : '';
  return `query { conversionReport(purchaseTimeStart:${Math.floor(ini)},purchaseTimeEnd:${Math.floor(fim)},limit:500${scroll ? `,scrollId:${JSON.stringify(String(scroll))}` : ''}){ nodes { ${lista('no')}${pedidos} } pageInfo { hasNextPage scrollId } } }`;
}

async function pagina(cred, f, ini, fim, scroll) {
  for (let t = 0; t < 8; t++) {
    try {
      return await graphql(montarQuery(f, ini, fim, scroll), {}, cred);
    } catch (e) {
      const campo = (String(e.message).match(/field ["'`]?([A-Za-z_]+)["'`]?/i) || [])[1];
      const grupo = campo && ['no', 'pedido', 'item'].find(g => f[g].includes(campo));
      if (!grupo) throw e;
      f[grupo] = f[grupo].filter(x => x !== campo); // campo não existe nessa versão da API
    }
  }
  throw new Error('Shopee: não consegui ler o relatório de conversões.');
}

async function conversoes(cred, de, ate) {
  const f = { no: ['purchaseTime', 'conversionId', 'utmContent', 'totalCommission', 'netCommission'], pedido: ['orderId', 'orderStatus'], item: ['itemId', 'itemName', 'qty', 'itemTotalCommission', 'actualAmount'] };
  const todos = [];
  const fim = fimBR(ate);
  for (let ini = inicioBR(de); ini <= fim; ini += 30 * 86400) { // a Shopee limita a janela de cada consulta
    const jfim = Math.min(fim, ini + 30 * 86400 - 1);
    let scroll = null;
    for (let p = 0; p < 40; p++) {
      const d = await pagina(cred, f, ini, jfim, scroll);
      const r = d.conversionReport;
      todos.push(...(r?.nodes || []));
      if (!r?.pageInfo?.hasNextPage || !r.pageInfo.scrollId) break;
      scroll = r.pageInfo.scrollId;
    }
  }
  return { nodes: todos, temOrigem: f.no.includes('utmContent') };
}

const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export function classificar(status) {
  const s = String(status || '').toUpperCase();
  if (/CANCEL|REJECT|INVALID|FRAUD/.test(s)) return 'canceladas';
  if (/COMPLET/.test(s)) return 'confirmadas';
  return 'pendentes';
}

// A Shopee informa o status por pedido, e uma conversão pode ter pedidos com status diferentes.
// Quando todos têm o mesmo status vale a comissão total da conversão; quando não, somamos os itens de cada pedido.
function pedidosDe(n) {
  const total = num(n.totalCommission ?? n.netCommission);
  const orders = n.orders?.length ? n.orders : [{}];
  const lista = orders.map(o => ({ tipo: classificar(o.orderStatus), itens: o.items || [], valor: (o.items || []).reduce((a, it) => a + num(it.itemTotalCommission), 0) }));
  const mesmoStatus = lista.every(p => p.tipo === lista[0].tipo);
  if (mesmoStatus || !lista.some(p => p.valor)) for (const p of lista) p.valor = total / lista.length;
  return lista;
}

export function resumir(nodes, de, ate, temOrigem = true) {
  const dias = new Map();
  for (let t = inicioBR(de); t <= fimBR(ate); t += 86400) dias.set(diaBR(t + 3600), 0);
  const cont = { confirmadas: 0, pendentes: 0, canceladas: 0 };
  const comissao = { confirmadas: 0, pendentes: 0 };
  const app = { comissao: 0, pedidos: 0 };
  const produtos = new Map();
  for (const n of nodes) {
    const dia = diaBR(num(n.purchaseTime)), doApp = linkDoApp(n.utmContent);
    for (const p of pedidosDe(n)) {
      cont[p.tipo]++;
      if (p.tipo === 'canceladas') continue;
      comissao[p.tipo] += p.valor;
      if (doApp) { app.comissao += p.valor; app.pedidos++; }
      if (dias.has(dia)) dias.set(dia, dias.get(dia) + p.valor);
      for (const it of p.itens) {
        const k = String(it.itemId || it.itemName);
        const a = produtos.get(k) || { itemId: String(it.itemId || ''), nome: it.itemName || 'Produto', qtd: 0, comissao: 0 };
        a.qtd += num(it.qty) || 1; a.comissao += num(it.itemTotalCommission); produtos.set(k, a);
      }
    }
  }
  const r2 = x => Math.round(x * 100) / 100;
  const confirmada = r2(comissao.confirmadas), pendente = r2(comissao.pendentes);
  return {
    de, ate, comissao: r2(confirmada + pendente), comissaoConfirmada: confirmada, comissaoPendente: pendente,
    pedidos: cont.confirmadas + cont.pendentes, status: cont,
    app: temOrigem ? { comissao: r2(app.comissao), pedidos: app.pedidos } : null, // null: a Shopee não informou a origem das vendas
    dias: [...dias].map(([dia, v]) => ({ dia, comissao: r2(v) })),
    produtos: [...produtos.values()].sort((a, b) => b.comissao - a.comissao || b.qtd - a.qtd).slice(0, 10).map(p => ({ ...p, comissao: r2(p.comissao) })),
  };
}

const cache = new Map();
export async function relatorio(chave, cred, de, ate) {
  const k = `${chave}|${cred.appId}|${de}|${ate}`, c = cache.get(k);
  if (c && Date.now() - c.t < 120000) return c.v;
  const { nodes, temOrigem } = await conversoes(cred, de, ate);
  const v = resumir(nodes, de, ate, temOrigem);
  cache.set(k, { t: Date.now(), v });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return v;
}
export const limparCache = chave => { for (const k of cache.keys()) if (k.startsWith(chave + '|')) cache.delete(k); };
export const hojeBR = () => diaBR(Date.now() / 1000);
export const somarDias = (iso, n) => diaBR(inicioBR(iso) + n * 86400 + 3600);
