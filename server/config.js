// Configuração lida das variáveis de ambiente. Nenhuma chave fica no código.
import path from 'node:path';

if (!process.env.TZ) process.env.TZ = 'America/Sao_Paulo';

const env = process.env;
export const config = {
  port: Number(env.PORT || 3000),
  dataDir: path.resolve(env.DATA_DIR || './data'),
  appSecret: env.APP_SECRET || '',
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
  demo: env.DEMO === '1',
  adminEmail: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminPassword: env.ADMIN_PASSWORD || '',
  shopee: {
    appId: env.SHOPEE_APP_ID || '',
    secret: env.SHOPEE_SECRET || '',
    endpoint: env.SHOPEE_ENDPOINT || 'https://open-api.affiliate.shopee.com.br/graphql',
  },
  instagram: {
    graph: env.IG_GRAPH_URL || 'https://graph.facebook.com/v21.0',
    // Entrar com Instagram (Business Login). Valores do app na Meta, só nas variáveis do Railway.
    loginGraph: env.IG_LOGIN_GRAPH_URL || 'https://graph.instagram.com',
    appId: env.INSTAGRAM_APP_ID || '',
    appSecret: env.INSTAGRAM_APP_SECRET || '',
  },
  // Login unificado (Login do Facebook para Empresas): a pessoa pode entrar com o Instagram.
  // ID e chave do app (aba Básico) e ID da configuração de login criada no painel da Meta.
  meta: {
    appId: env.META_APP_ID || '',
    appSecret: env.META_APP_SECRET || '',
    loginConfigId: env.META_LOGIN_CONFIG_ID || '',
  },
};
export const loginUnificadoConfigured = () => Boolean(config.meta.appId && config.meta.appSecret && config.meta.loginConfigId);
export const instagramLoginConfigured = () => loginUnificadoConfigured() || Boolean(config.instagram.appId && config.instagram.appSecret);
export const shopeeConfigured = () => Boolean(config.shopee.appId && config.shopee.secret);
