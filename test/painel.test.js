// Testes do painel da Shopee: valores dos cards, separação entre contas e ranking. Rodar com: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Shopee de mentira: cada App ID devolve as próprias vendas. Recusa o campo utmContent quando mandado.
const vendas = {};
let semOrigem = false;
const shopee = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', d => { corpo += d; });
  req.on('end', () => {
    const appId = /Credential=(\w+)/.exec(req.headers.authorization)[1];
    const erro = semOrigem && corpo.includes('utmContent');
    res.end(JSON.stringify(erro ? { errors: [{ message: 'Cannot query field "utmContent" on type "ConversionReport".' }] }
      : { data: { conversionReport: { nodes: vendas[appId] || [], pageInfo: { hasNextPage: false } } } }));
  });
});
await new Promise(r => shopee.listen(0, r));
process.env.SHOPEE_ENDPOINT = `http://localhost:${shopee.address().port}`;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chot-'));
process.env.APP_SECRET = 'teste';

const { db } = await import('../server/db.js');
const { salvarConexao } = await import('../server/conexoes.js');
const { relatorio, resumir, hojeBR, somarDias } = await import('../server/relatorio.js');
const { atualizarRanking, chaveShopee, rankingDe, sairDoRanking, MINIMO_RANKING } = await import('../server/ranking.js');
const { apagarCliques, cliquesDe, importarCliques } = await import('../server/cliques.js');
const { linkAfiliado, linkDoApp } = await import('../server/shopee.js');
test.after(() => shopee.close());

const hoje = hojeBR(), agora = Math.floor(Date.now() / 1000);
const venda = (valor, orderStatus, utmContent = '') => ({ purchaseTime: agora, utmContent, totalCommission: String(valor), orders: [{ orderStatus, items: [{ itemId: 1, itemName: 'Produto', qty: 1, itemTotalCommission: String(valor) }] }] });
const usuario = n => Number(db.prepare("INSERT INTO usuarios (nome, email, senha, criado) VALUES (?, ?, 'x', 0)").run('U' + n, `u${n}@teste.com`).lastInsertRowid);

test('separa comissão confirmada e pendente pelo status do pedido', () => {
  const r = resumir([venda(10, 'COMPLETED'), venda(5.5, 'PENDING'), venda(2, 'UNPAID'), venda(99, 'CANCELLED')], hoje, hoje);
  assert.deepEqual([r.comissao, r.comissaoConfirmada, r.comissaoPendente], [17.5, 10, 7.5]);
  assert.deepEqual(r.status, { confirmadas: 1, pendentes: 2, canceladas: 1 });
});

test('conversão com pedidos de status diferentes é dividida por pedido', () => {
  const n = { ...venda(12, 'COMPLETED'), orders: [...venda(8, 'COMPLETED').orders, ...venda(4, 'PENDING').orders] };
  const r = resumir([n], hoje, hoje);
  assert.deepEqual([r.comissaoConfirmada, r.comissaoPendente], [8, 4]);
});

test('soma só as vendas com a marca do app', () => {
  const r = resumir([venda(10, 'COMPLETED', 'choturbo----'), venda(3, 'PENDING', 'fabiapp----'), venda(7, 'COMPLETED', 'outro----'), venda(9, 'CANCELLED', 'choturbo----')], hoje, hoje);
  assert.deepEqual(r.app, { comissao: 13, pedidos: 2 });
  assert.equal(linkDoApp('meuchoturbo'), false);
});

test('o link continua em s.shopee.com.br e sai com a marca', () => {
  const u = new URL(linkAfiliado('https://shopee.com.br/x-i.1.2', '18000000000'));
  assert.equal(u.host, 's.shopee.com.br');
  assert.equal(u.searchParams.get('sub_id'), 'choturbo');
  assert.equal(u.searchParams.get('affiliate_id'), '18000000000');
});

test('sem utmContent na API o app não finge que a contribuição foi zero', async () => {
  vendas['900'] = [venda(10, 'COMPLETED', 'choturbo----')];
  semOrigem = true;
  const r = await relatorio('900', { appId: '900', secret: 's' }, hoje, hoje);
  semOrigem = false;
  assert.equal(r.app, null);
  assert.equal(r.comissao, 10);
});

test('cada conta lê só a própria chave e o ranking só aparece com gente suficiente', async () => {
  const ids = [];
  for (let i = 1; i <= MINIMO_RANKING; i++) {
    const uid = usuario(i); ids.push(uid);
    vendas['100' + i] = [venda(i * 10, 'COMPLETED')];
    salvarConexao(uid, 'shopee', { afiliadoId: '1' + i }, { appId: '100' + i, secret: 'segredo' + i });
    assert.equal(rankingDe(uid), null);
    await atualizarRanking(uid);
  }
  const semChave = usuario('sem');
  salvarConexao(semChave, 'shopee', { afiliadoId: '99' });
  assert.equal(chaveShopee(semChave), null);
  assert.equal(rankingDe(semChave), null);
  assert.deepEqual(rankingDe(ids[0]), { posicao: 5, total: 5 });
  assert.deepEqual(rankingDe(ids[4]), { posicao: 1, total: 5 });
  const r = await relatorio(String(ids[1]), chaveShopee(ids[1]), hoje, hoje);
  assert.equal(r.comissao, 20);
  sairDoRanking(ids[0]);
  assert.equal(rankingDe(ids[4]), null);
});

test('relatório de cliques: lê, não repete e separa por conta', () => {
  const a = usuario('ca'), b = usuario('cb'), ontem = somarDias(hoje, -1);
  const br = iso => iso.split('-').reverse().join('/');
  const csv = '\uFEFFID dos Cliques,Tempo dos Cliques,Região dos Cliques,Sub_id,Referenciador\n'
    + `c1,${ontem} 10:00:00,Brazil,choturbo----,"WhatsApp, Web"\nc2,${hoje} 11:00:00,Brazil,----,Others\nc2,${hoje} 11:00:00,Brazil,----,Others\n`;
  assert.deepEqual(importarCliques(a, Buffer.from(csv)), { total: 2, novos: 2, de: ontem, ate: hoje });
  assert.equal(importarCliques(a, Buffer.from(`ID dos Cliques;Tempo dos Cliques;Sub_id\r\nc2;${br(hoje)} 11:00;\r\nc3;${br(hoje)} 12:00;fabiapp----\r\n`)).novos, 1);
  assert.deepEqual(cliquesDe(a, somarDias(hoje, -6), hoje), { total: 3, app: 2, dias: 7, diasCom: 2 });
  assert.deepEqual(cliquesDe(b, hoje, hoje), { total: 0, app: 0, dias: 1, diasCom: 0 });
  apagarCliques(a);
  assert.equal(cliquesDe(a, hoje, hoje).total, 0);
});

test('relatório errado é recusado com explicação e nada é gravado', () => {
  const u = usuario('cc');
  assert.throws(() => importarCliques(u, Buffer.from('PK\u0003\u0004')), /Excel/);
  assert.throws(() => importarCliques(u, Buffer.from('Produto,Preço\nx,1\n')), /Relatório de cliques/);
  assert.throws(() => importarCliques(u, Buffer.from('ID dos Cliques,Tempo dos Cliques\nc1,ontem\n')), /data/);
  assert.equal(cliquesDe(u, hoje, hoje).diasCom, 0);
});
