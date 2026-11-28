'use strict';
const express = require('express');
const path = require('node:path');
const {loadConfig} = require('./lib/config');
const {bill,clientFor,parseProof,verifiedOrder,execute,encode,fault} = require('./lib/a402');
const {OrderStore} = require('./lib/orderStore');
const {extract,makeClaim,hash} = require('./lib/claimExtractor');
const {verify,meter,exportText} = require('./lib/verifyEngine');
const {sample} = require('./lib/sampleData');

function createApp(options = {}) {
  const app = express();
  app.disable('x-powered-by');
  const now = options.now || Date.now;
  let runtime;
  app.locals.initialize = () => {
    if (runtime) return runtime;
    const config = loadConfig(options.env,options.readSandbox);
    let client;
    if (config.ready) {
      try { client = options.alipayClient || clientFor(config); } catch {config.ready = false;}
    }
    runtime = {config,client,store:new OrderStore(options.dbPath || config.dbPath)};
    return runtime;
  };
  const claims = new Map(), rates = new Map();
  function throttle(req,res) {
    const time = now();
    for (const [key,value] of rates) { if (value.until > time) break; rates.delete(key); }
    let bucket = rates.get(req.ip);
    if (!bucket && rates.size < 8192) { bucket = {count:0,until:time+60000}; rates.set(req.ip,bucket); }
    if (!bucket || ++bucket.count > (options.preorderLimit ?? 40)) {res.set('Retry-After',String(Math.max(1,Math.ceil(((bucket?.until ?? time+60000)-time)/1000)))); throw fault(429,'PREORDER_RATE_LIMIT');}
  }
  app.use((req,res,next) => {res.set('X-Content-Type-Options','nosniff'); res.set('Referrer-Policy','no-referrer'); res.set('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self' https://modelscope.cn https://*.modelscope.cn; form-action 'none'"); next();});
  app.use('/api',(req,res,next) => {res.set('Cache-Control','private, no-store'); next();},express.json({limit:'160kb'}));
  app.get('/api/v1/spec',(req,res) => {
    const {config} = app.locals.initialize();
    res.json({name:'CiteCheck 402',version:'2',mode:config.mode,payment_available:config.ready,payment_status:config.ready ? 'ready' : 'not_configured',unit_price:config.price,currency:'CNY',endpoints:{sample:'GET /api/v1/sample',extract:'POST /api/v1/extract',verify:'POST /api/v1/verify',export:'POST /api/v1/export'}});
  });
  app.get('/api/v1/sample',(req,res) => res.json(sample()));
  app.post('/api/v1/extract',(req,res) => {
    const result = extract(req.body?.text);
    for (const claim of result) claims.set(claim.claim_id,claim);
    while (claims.size > 1024) claims.delete(claims.keys().next().value);
    res.json({count:result.length,claims:result});
  });
  async function handleVerify(req,res) {
    const {config,client,store} = app.locals.initialize();
    if (!config.ready) throw fault(503,'PAYMENT_UNAVAILABLE');
    if (Object.keys(req.query).some(key => !['claim_id','intent_id'].includes(key))) throw fault(400,'UNSUPPORTED_QUERY');
    const input = req.method === 'GET' ? req.query : req.body;
    const rawClaim = input?.claim_text !== undefined ? input : input?.text !== undefined ? {...input,claim_text:input.text} : null;
    const claim = rawClaim ? makeClaim(rawClaim) : claims.get(input?.claim_id);
    if (!claim) throw fault(400,'CLAIM_REQUIRED');
    const intent = input.intent_id ?? null;
    if (intent !== null && (typeof intent !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(intent))) throw fault(400,'INVALID_INTENT');
    const buyer = req.get('CiteCheck-Buyer-Scope') ?? '';
    if (buyer && !/^[A-Za-z0-9_-]{16,128}$/.test(buyer)) throw fault(400,'INVALID_BUYER_SCOPE');
    const scope = hash(JSON.stringify([config.mode,config.appId,config.sellerId,config.serviceId,buyer]));
    const proof = parseProof(req.headersDistinct['payment-proof']);
    function challenge(errorCode) {
      throttle(req,res);
      const invoice = store.pending(claim,scope,intent,now(),() => bill(config,claim,now()));
      const {amount,out_trade_no,pay_before,currency,resource_id} = invoice.protocol;
      return res.set('Payment-Needed',encode(invoice)).status(402).json({code:errorCode || 'Payment-Needed',amount,out_trade_no,pay_before,currency,resource_id});
    }
    if (!proof) return challenge();
    let order;
    try { order = await verifiedOrder(client,config,proof,claim,store,intent,scope); }
    catch (error) { if (error.status === 402) return challenge(error.code); throw error; }
    if (Object.hasOwn(input,'out_trade_no') && input.out_trade_no !== order.out_trade_no) throw fault(409,'ORDER_MISMATCH');
    const result = await store.fulfill(order.out_trade_no,proof.trade_no,now(),async bound => {
      const report = await verify(JSON.parse(bound.snapshot),config,options.evidenceFetcher);
      if (report.allSourcesFailed) throw Object.assign(fault(503,'EVIDENCE_UNAVAILABLE'),{source_statuses:report.source_statuses});
      return meter(report,bound,now());
    },() => execute(client,'fulfillment.confirm',{trade_no:proof.trade_no})).catch(error => {
      if (error.code === 'ORDER_EXPIRED') return null;
      throw error;
    });
    if (!result) return challenge('ORDER_EXPIRED');
    const validation = {trade_no:proof.trade_no,out_trade_no:order.out_trade_no,resource_id:order.resource_id,validated:true};
    res.set('Payment-Validation',encode(validation)).json({...validation,...result});
  }
  app.route('/api/v1/verify').post(handleVerify).get(handleVerify);
  app.post('/api/v1/export',(req,res) => {
    const {format,sample:demo,out_trade_no,receipt_id} = req.body || {};
    if (!['json','md'].includes(format)) throw fault(400,'INVALID_FORMAT');
    let content;
    if (demo === true) content = sample();
    else {
      const order = typeof out_trade_no === 'string' && app.locals.initialize().store.get(out_trade_no);
      if (order?.state !== 'FULFILLED' || !receipt_id) throw fault(404,'REPORT_NOT_FOUND');
      content = JSON.parse(order.report);
      if (content.receipt.receipt_id !== receipt_id) throw fault(404,'REPORT_NOT_FOUND');
    }
    res.attachment('citecheck-report.'+format).type(format === 'json' ? 'application/json' : 'text/plain').send(exportText(content,format));
  });
  app.use('/api',(req,res) => res.status(404).json({code:'NOT_FOUND'}));
  app.use(express.static(path.join(__dirname,'../public')));
  app.use((error,req,res,next) => {
    const known = Number.isInteger(error.status) && error.status >= 400 && error.status <=599;
    res.status(known ? error.status : 500).json({code:known && /^[A-Z_]+$/.test(error.code) ? error.code : known ? 'INVALID_REQUEST' : 'INTERNAL_ERROR',...(error.source_statuses && {allSourcesFailed:true,source_statuses:error.source_statuses})});
  });
  return app;
}
module.exports = createApp();
module.exports.createApp = createApp;
