'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const SANDBOX = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
const PRODUCTION = 'https://openapi.alipay.com/gateway.do';
const MOCK = 'api_mock_service_id';

function cents(amount) {
  if (!['string', 'number'].includes(typeof amount) || !/^\d{1,12}(?:\.\d{1,2})?$/.test(String(amount))) return null;
  const [whole, fraction = ''] = String(amount).split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

function rsaKey(value, privatePart) {
  const input = value.trim().replace(/\\n/g, '\n');
  const parse = privatePart ? crypto.createPrivateKey : crypto.createPublicKey;
  const types = privatePart ? ['pkcs8', 'pkcs1'] : ['spki', 'pkcs1'];
  const pem = input.startsWith('-----');
  if (pem && !privatePart && !/^-----BEGIN (RSA )?PUBLIC KEY-----/.test(input)) throw Error('public key required');
  for (const type of types) {
    try {
      const key = parse(pem ? input : {key: Buffer.from(input, 'base64'), format: 'der', type});
      if (key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048) return key;
    } catch {}
  }
  throw Error('invalid RSA key');
}

function loadConfig(env = process.env, readSandbox = () => JSON.parse(fs.readFileSync(path.join(root, '.alipay-sandbox.json'), 'utf8').replace(/^\uFEFF/, ''))) {
  const mode = (env.ALIPAY_ENV ?? 'sandbox').trim();
  const config = {mode, ready: false, price: String(env.MACHINE_PAY_UNIT_PRICE ?? '0.05').trim(), sellerName: (env.ALIPAY_SELLER_NAME || 'CiteCheck 编辑部').trim(), dbPath: (env.ORDER_DB_PATH || path.join(root, 'data/citecheck.sqlite')).trim(), bochaKey: env.BOCHA_API_KEY?.trim(), openAlexKey: env.OPENALEX_API_KEY?.trim()};
  try {
    let privateValue, publicValue;
    if (mode === 'sandbox') {
      const sandbox = readSandbox();
      Object.assign(config, {gateway: SANDBOX, serviceId: MOCK, appId: sandbox.appIds[0].appId, sellerId: sandbox.sandboxAccounts.partner.userId});
      privateValue = sandbox.appIds[0].appPrivatePkcsKey;
      publicValue = sandbox.appIds[0].alipayPublicKey || sandbox.alipayPublicKey;
    } else if (mode === 'production') {
      Object.assign(config, {gateway: (env.ALIPAY_GATEWAY || '').trim(), serviceId: (env.ALIPAY_SERVICE_ID || '').trim(), appId: (env.ALIPAY_APP_ID || '').trim(), sellerId: (env.ALIPAY_SELLER_ID || '').trim()});
      if (config.gateway !== PRODUCTION || config.serviceId === MOCK || !/^2088\d{12}$/.test(config.sellerId)) throw Error();
      privateValue = env.ALIPAY_PRIVATE_KEY;
      publicValue = env.ALIPAY_PUBLIC_KEY;
    } else throw Error();
    const price = cents(config.price);
    if (!config.serviceId?.trim() || !config.appId?.trim() || !config.sellerId?.trim() || price === null || price <= 0n) throw Error();
    config.price = `${price / 100n}.${String(price % 100n).padStart(2, '0')}`;
    config.privateKey = rsaKey(privateValue, true);
    config.publicKey = rsaKey(publicValue, false);
    config.ready = true;
  } catch { config.reason = 'PAYMENT_CONFIGURATION_INVALID'; }
  return config;
}
module.exports = {loadConfig, cents, SANDBOX, MOCK};
