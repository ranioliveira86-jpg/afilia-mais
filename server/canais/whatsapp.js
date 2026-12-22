// WhatsApp por QR code ou por código de 8 caracteres (WhatsApp Web, biblioteca Baileys), um número por cliente.
// O código serve para quem está no celular e não consegue ler o próprio QR code: a pessoa digita o número,
// recebe o código e coloca em Aparelhos conectados > Conectar com número de telefone.
// Recomendado usar um chip dedicado: é uma conexão não oficial e o WhatsApp pode bloquear números que abusam.
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import pino from 'pino';
import { randomBytes } from 'node:crypto';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, derivePairingCodeKey, aesEncryptCTR, bytesToCrockford, jidEncode, S_WHATSAPP_NET } from '@whiskeysockets/baileys';
import { config } from '../config.js';


const logger = pino({ level: 'silent' });
// No modo código o Baileys fala mais (avisos e erros do pareamento aparecem nos logs da Railway).
const loggerCodigo = pino({ level: 'info' });
const sessoes = new Map(); // uid -> { sock, status, qr, codigo, numeroPedido, numero, erro, cancelado }
const pasta = uid => path.join(config.dataDir, 'whatsapp', String(uid));
const ESPERANDO = ['aguardando_qr', 'aguardando_codigo'];

// Aceita "27 99999-9999", "(27) 99999 9999", "5527999999999" ou "+1 202 555 0100".
// Sem o + e com 10 ou 11 dígitos, entende que é número do Brasil (DDD + número) e põe o 55.
export function normalizarNumero(texto) {
  const bruto = String(texto || '');
  let n = bruto.replace(/\D/g, '').replace(/^0+/, '');
  if (!/^\s*\+/.test(bruto) && (n.length === 10 || n.length === 11)) n = '55' + n;
  if (n.length < 11 || n.length > 15) throw new Error('Digite o número do WhatsApp com DDD, por exemplo 27 99999 9999.');
  return n;
}

const formatarCodigo = c => (c && c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c || null);

export function statusWhatsApp(uid) {
  const s = sessoes.get(uid);
  if (!s) return { status: fs.existsSync(pasta(uid)) ? 'reconectando' : 'desconectado' };
  return {
    status: s.status,
    qr: s.status === 'aguardando_qr' ? s.qr : null,
    codigo: s.status === 'aguardando_codigo' ? formatarCodigo(s.codigo) : null,
    numeroPedido: s.status === 'aguardando_codigo' ? s.numeroPedido : null,
    numero: s.numero || null,
    erro: s.erro || null,
  };
}

// Pedido de código de pareamento (companion_hello). O do Baileys 6.x manda o nome do aparelho personalizado em
// companion_platform_display e não espera a resposta; o WhatsApp recusa isso com 400 bad-request (só aceita
// "Chrome (Ubuntu / Mac OS / Windows)"). Aqui o campo vai no formato aceito e a resposta é aguardada,
// então um pedido recusado vira erro em vez de um código que nunca conecta. O nome do aparelho continua sendo o da marca.
async function pedirCodigoPareamento(sock, creds, numero) {
  const codigo = bytesToCrockford(randomBytes(5));
  const anterior = { me: creds.me, pairingCode: creds.pairingCode };
  const me = { id: jidEncode(numero, 's.whatsapp.net'), name: '~' };
  creds.pairingCode = codigo;
  creds.me = me;
  sock.ev.emit('creds.update', creds);
  try {
    const sal = randomBytes(32), iv = randomBytes(16);
    const chave = await derivePairingCodeKey(codigo, sal);
    const embrulhada = Buffer.concat([sal, iv, aesEncryptCTR(creds.pairingEphemeralKeyPair.public, chave, iv)]);
    await sock.query({
      tag: 'iq',
      attrs: { to: S_WHATSAPP_NET, type: 'set', id: sock.generateMessageTag(), xmlns: 'md' },
      content: [{
        tag: 'link_code_companion_reg',
        attrs: { jid: me.id, stage: 'companion_hello', should_show_push_notification: 'true' },
        content: [
          { tag: 'link_code_pairing_wrapped_companion_ephemeral_pub', attrs: {}, content: embrulhada },
          { tag: 'companion_server_auth_key_pub', attrs: {}, content: creds.noiseKey.public },
          { tag: 'companion_platform_id', attrs: {}, content: '1' },
          { tag: 'companion_platform_display', attrs: {}, content: 'Chrome (Ubuntu)' },
          { tag: 'link_code_pairing_nonce', attrs: {}, content: Buffer.alloc(1) },
        ],
      }],
    });
  } catch (e) {
    if (creds.pairingCode === codigo && creds.me === me) { creds.pairingCode = anterior.pairingCode; creds.me = anterior.me; sock.ev.emit('creds.update', creds); }
    throw e;
  }
  return codigo;
}

export async function conectarWhatsApp(uid, { aoConectar, numero } = {}) {
  const pedido = numero ? normalizarNumero(numero) : null; // com número: conecta por código; sem: por QR
  const atual = sessoes.get(uid);
  if (atual?.status === 'conectado') return statusWhatsApp(uid);
  if (atual && (ESPERANDO.includes(atual.status) || atual.status === 'abrindo')) {
    // Só recomeça se ainda estiver esperando o pareamento (nenhum aparelho ligado ainda).
    if (!pedido || !ESPERANDO.includes(atual.status)) return statusWhatsApp(uid);
    atual.cancelado = true;
    try { atual.sock?.end(undefined); } catch { /* já fechou */ }
    sessoes.delete(uid);
    fs.rmSync(pasta(uid), { recursive: true, force: true });
  }
  fs.mkdirSync(pasta(uid), { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(pasta(uid));
  let version;
  try { ({ version } = await fetchLatestBaileysVersion()); } catch { /* usa a versão padrão */ }
  const s = { status: 'abrindo', qr: null, codigo: null, numeroPedido: null, numero: null, erro: null, sock: null, cancelado: false };
  sessoes.set(uid, s);
  const sock = makeWASocket({ auth: state, logger: pedido ? loggerCodigo : logger, version, printQRInTerminal: false, browser: [pedido ? 'Cho Turbo IA' : 'Chô Turbo IA', 'Chrome', pedido ? '22.04.4' : '1.0'], markOnlineOnConnect: false });
  s.sock = sock;
  let pediuCodigo = false;
  // O celular respondeu ao código digitado: se esta linha não aparece nos logs, o WhatsApp recusou antes de falar com o servidor.
  sock.ws.on('CB:notification,type:link_code_companion_reg', () => console.log('[whatsapp] celular respondeu ao código', uid));
  let erroPedido = null; // erro devolvido pelo WhatsApp ao pedido de código (o Baileys não espera essa resposta)
  if (pedido) sock.ws.on('CB:iq,type:error', n => {
    const e = Array.isArray(n?.content) ? n.content.find(c => c.tag === 'error') : null;
    if (e && !erroPedido) erroPedido = { code: String(e.attrs?.code || ''), text: e.attrs?.text || '' };
  });
  if (pedido) {
    // Diagnóstico do pareamento: resumo (sem conteúdo) de tudo que o WhatsApp devolve, para achar onde o código é recusado.
    const resumo = n => JSON.stringify({ tag: n?.tag, attrs: n?.attrs, filhos: Array.isArray(n?.content) ? n.content.map(c => ({ tag: c.tag, attrs: c.attrs })) : undefined });
    for (const ev of ['CB:iq', 'CB:notification', 'CB:ib', 'CB:stream:error', 'CB:failure', 'CB:xmlstreamend']) {
      sock.ws.on(ev, n => { if (!s.cancelado) console.log('[whatsapp-diag]', ev, resumo(n).slice(0, 600)); });
    }
  }
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async u => {
    if (s.cancelado) return;
    if (u.qr) {
      if (pedido) {
        // O primeiro "qr" avisa que a conexão com o WhatsApp está pronta: é a hora de pedir o código.
        if (!pediuCodigo) {
          pediuCodigo = true;
          try {
            s.codigo = await pedirCodigoPareamento(sock, state.creds, pedido);
            if (erroPedido) throw new Error(`WhatsApp recusou o pedido: ${erroPedido.code} ${erroPedido.text}`);
            console.log('[whatsapp] código de pareamento gerado para', uid, 'número', pedido);
            s.numeroPedido = pedido;
            s.status = 'aguardando_codigo';
          } catch (e) {
            console.error('[whatsapp] código de pareamento falhou:', uid, e.message);
            s.cancelado = true;
            s.status = 'desconectado';
            const cod429 = erroPedido?.code === '429' || /429|rate-overlimit/.test(e.message || '');
            s.erro = cod429
              ? 'O WhatsApp limitou os pedidos de código para este número por um tempo. Não gere mais códigos agora: espere pelo menos 1 hora e tente uma vez só. Enquanto isso, dá para conectar lendo o QR code em outro aparelho.'
              : 'Não consegui gerar o código. Confira o número e tente de novo em instantes.';
            try { sock.end(undefined); } catch { /* já fechou */ }
            fs.rmSync(pasta(uid), { recursive: true, force: true });
          }
        }
      } else {
        s.status = 'aguardando_qr';
        s.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 440 });
      }
    }
    if (u.connection === 'open') {
      s.status = 'conectado';
      s.qr = null;
      s.codigo = null;
      s.numero = (sock.user?.id || '').split(':')[0].split('@')[0];
      aoConectar?.(s.numero);
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      console.log('[whatsapp] conexão fechada', uid, 'status', s.status, 'código', code, u.lastDisconnect?.error?.message || '');
      if (sessoes.get(uid) === s) sessoes.delete(uid);
      if (code === DisconnectReason.loggedOut) {
        fs.rmSync(pasta(uid), { recursive: true, force: true });
      } else if (s.status === 'conectado' || code === DisconnectReason.restartRequired) {
        setTimeout(() => conectarWhatsApp(uid, { aoConectar }).catch(() => {}), 3000);
      } else if (ESPERANDO.includes(s.status)) {
        // O QR ou o código venceu sem ninguém parear: limpa para a tela voltar a oferecer a conexão.
        fs.rmSync(pasta(uid), { recursive: true, force: true });
      }
    }
  });
  return statusWhatsApp(uid);
}

export async function desconectarWhatsApp(uid) {
  const s = sessoes.get(uid);
  try { await s?.sock?.logout(); } catch { /* ignora */ }
  sessoes.delete(uid);
  fs.rmSync(pasta(uid), { recursive: true, force: true });
}

function sockPronto(uid) {
  const s = sessoes.get(uid);
  if (!s || s.status !== 'conectado') throw new Error('WhatsApp desconectado. Conecte de novo em Conexões.');
  return s.sock;
}

export async function gruposWhatsApp(uid) {
  const sock = sockPronto(uid);
  const g = await sock.groupFetchAllParticipating();
  const soNum = id => String(id || '').split(':')[0].split('@')[0];
  const meus = [sock.user?.id, sock.user?.lid].filter(Boolean).map(soNum);
  const sou = id => !!id && meus.includes(soNum(id));
  return Object.values(g)
    .map(x => {
      const eu = (x.participants || []).find(p => [p.id, p.jid, p.lid, p.phoneNumber].some(sou));
      const dono = [x.owner, x.ownerPn].some(sou);
      const admin = dono || !!eu?.admin;
      // Em grupo só de avisos, só administrador consegue enviar.
      return { id: x.id, nome: x.subject, membros: x.participants?.length || 0, anuncio: !!x.announce, dono, admin, podeEnviar: !x.announce || admin };
    })
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

export async function enviarWhatsApp(uid, grupoId, texto, produto) {
  const sock = sockPronto(uid);
  if (produto.img && /^https?:\/\//.test(produto.img)) {
    await sock.sendMessage(grupoId, { image: { url: produto.img }, caption: texto });
  } else {
    await sock.sendMessage(grupoId, { text: texto });
  }
}

// Ao subir o servidor, reabre as sessões que já tinham sido conectadas.
export function reabrirSessoes() {
  const base = path.join(config.dataDir, 'whatsapp');
  if (!fs.existsSync(base)) return;
  for (const d of fs.readdirSync(base)) {
    const uid = Number(d);
    if (uid) conectarWhatsApp(uid).catch(e => console.error('WhatsApp', uid, e.message));
  }
}
