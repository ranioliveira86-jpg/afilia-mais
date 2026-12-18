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
    // "Entrar com Instagram" (login do próprio Instagram, sem Página do Facebook).
    // Vem do app da agência na Meta: produto Instagram > API com login do Instagram.
    appId: env.INSTAGRAM_APP_ID || '',
    appSecret: env.INSTAGRAM_APP_SECRET || '',
    graphIg: env.IG_LOGIN_GRAPH_URL || 'https://graph.instagram.com/v21.0',
    oauth: env.IG_OAUTH_URL || 'https://www.instagram.com/oauth/authorize',
    tokenUrl: env.IG_TOKEN_URL || 'https://api.instagram.com/oauth/access_token',
    tokenLongo: env.IG_LONG_TOKEN_URL || 'https://graph.instagram.com',
  },
};
export const shopeeConfigured = () => Boolean(config.shopee.appId && config.shopee.secret);
export const instagramLoginConfigurado = () => Boolean(config.instagram.appId && config.instagram.appSecret);
