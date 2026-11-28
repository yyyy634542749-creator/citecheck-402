'use strict';
const crypto = require('node:crypto');
const {AlipaySdk} = require('alipay-sdk');
const {cents, SANDBOX, MOCK} = require('./config');
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const fault = (status, code) => Object.assign(new Error(code), {status, code});

function clientFor(config) {
  return new AlipaySdk({appId: config.appId, gateway: config.gateway, keyType: 'PKCS8', signType: 'RSA2', camelcase: false, timeout: 8000,
    privateKey: config.privateKey.export({type: 'pkcs8', format: 'pem'}), alipayPublicKey: config.publicKey.export({type: 'spki', format: 'pem'})});
}
function bill(config, claim, now, goodsName = 'CiteCheck · 单条证据核查') {
  const protocol = {out_trade_no: crypto.randomBytes(16).toString('hex'), amount: config.price, currency: 'CNY', resource_id: claim.resource_id,
    pay_before: new Date(now + (8 * 60 + 30) * 60000).toISOString().slice(0, 19) + '+08:00', seller_sign_type: 'RSA2', seller_unique_id: config.sellerId};
  const method = {seller_name: config.sellerName, seller_id: config.sellerId, seller_app_id: config.appId, goods_name: goodsName, seller_unique_id_key: 'seller_id', service_id: config.serviceId};
  const fields = {...protocol, ...method};
  const message = ['amount','currency','goods_name','out_trade_no','pay_before','resource_id','seller_id','service_id'].map(key => `${key}=${fields[key]}`).join('&');
  protocol.seller_signature = crypto.sign('RSA-SHA256', Buffer.from(message), config.privateKey).toString('base64');
  return {protocol, method};
}
function parseProof(headers) {
  if (!headers) return null;
  try {
    if (headers.length !== 1) throw Error();
    const [raw] = headers;
    if (raw.length > 8192 || !/^[\w+/\-]+={0,2}$/.test(raw)) throw Error();
    if (raw.includes('=') && raw.length % 4 !== 0) throw Error();
    const bytes = Buffer.from(raw, 'base64');
    if (bytes.toString('base64url') !== raw.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')) throw Error();
    const {protocol, method} = JSON.parse(new TextDecoder('utf8', {fatal: true}).decode(bytes));
    const {trade_no, payment_proof} = protocol;
    if (![trade_no, payment_proof].every(item => typeof item === 'string' && item.trim())) throw Error();
    if (method && Object.hasOwn(method, 'client_session') && typeof method.client_session !== 'string') throw Error();
    return method && Object.hasOwn(method, 'client_session') ? {trade_no, payment_proof, client_session: method.client_session} : {trade_no, payment_proof};
  } catch { throw fault(400, 'INVALID_PROOF_HEADER'); }
}
async function execute(client, action, bizContent) {
  const method = `alipay.aipay.agent.${action}`;
  const raw = await client.exec(method, {bizContent}, {validateSign: true});
  const response = raw?.[method.replaceAll('.', '_') + '_response'] ?? raw;
  if (response?.code !== '10000' && response?.code !== 10000) throw Error();
  return response;
}
async function verifiedOrder(client, config, proof, claim, store, intent, scope) {
  let response;
  try { response = await execute(client, 'payment.verify', proof); } catch { throw fault(402, 'PAYMENT_NOT_VERIFIED'); }
  const sandbox = config.mode === 'sandbox' && config.gateway === SANDBOX && config.serviceId === MOCK;
  const missing = value => value == null || value === '';
  const trade = response.trade_no ?? response.tradeNo;
  const resource = response.resource_id ?? response.resourceId;
  const number = response.out_trade_no ?? response.outTradeNo;
  const order = typeof number === 'string' && store.get(number);
  if (!order || order.intent_scope !== scope || response.active !== true || (missing(trade) && sandbox ? proof.trade_no : trade) !== proof.trade_no ||
      cents(missing(response.amount) && sandbox ? order.amount : response.amount) !== cents(order.amount) ||
      !(missing(resource) && sandbox || resource === config.serviceId || resource === order.resource_id)) throw fault(402, 'PAYMENT_NOT_VERIFIED');
  if (order.claim_hash !== claim.claim_hash) throw fault(409, 'CLAIM_MISMATCH');
  if (intent && intent !== order.intent_id) throw fault(409, 'INTENT_CONFLICT');
  return order;
}
module.exports = {encode, fault, clientFor, bill, parseProof, verifiedOrder, execute};
