'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {spawn} = require('node:child_process');
const {createApp} = require('../src/app');
const {loadConfig,cents,SANDBOX,MOCK} = require('../src/lib/config');
const {bill,clientFor} = require('../src/lib/a402');
const {extract,makeClaim,hash} = require('../src/lib/claimExtractor');
const {verify} = require('../src/lib/verifyEngine');
const {origin} = require('../mcp/server');
const example = require('../examples/sample_verify_request.json');
const keys = crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const platform = crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const production = {ALIPAY_ENV:'production',ALIPAY_GATEWAY:'https://openapi.alipay.com/gateway.do',ALIPAY_APP_ID:'10001',ALIPAY_SELLER_ID:'2088123456789012',ALIPAY_SERVICE_ID:'paid_service',ALIPAY_PRIVATE_KEY:keys.privateKey.export({format:'pem',type:'pkcs8'}),ALIPAY_PUBLIC_KEY:platform.publicKey.export({format:'pem',type:'spki'})};
const sandbox = () => ({appIds:[{appId:production.ALIPAY_APP_ID,appPrivatePkcsKey:production.ALIPAY_PRIVATE_KEY}],alipayPublicKey:production.ALIPAY_PUBLIC_KEY,sandboxAccounts:{partner:{userId:production.ALIPAY_SELLER_ID}}});
const intent=()=>crypto.randomUUID();
const unpack=value=>JSON.parse(Buffer.from(value,'base64url'));
const pack=(value,format='base64url')=>Buffer.from(JSON.stringify(value)).toString(format);
const proof=(trade='trade-001',session,format)=>pack({protocol:{trade_no:trade,payment_proof:'钱包凭证示例'},method:session===undefined ? {} : {client_session:session}},format);
const paper={title:['Deep learning'],DOI:'10.1038/nature14539',URL:'https://doi.org/10.1038/nature14539',published:{'date-parts':[[2015]]},author:[{family:'LeCun'},{family:'Bengio'}]};
function fixture(ctx,options={}) {
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'citecheck-'));
  const dbPath=path.join(folder,'orders.sqlite');
  const state={time:Date.now(),sources:[],verifies:[],confirms:[],signed:{},allDown:false,confirmFail:false,verifyFail:false};
  const alipayClient={async exec(method,{bizContent},opts){
    assert.deepEqual(opts,{validateSign:true});
    if(method==='alipay.aipay.agent.payment.verify') {state.verifies.push(bizContent);if(state.verifyFail)throw Error('signature invalid');return {alipay_aipay_agent_payment_verify_response:{code:'10000',active:true,trade_no:bizContent.trade_no,...state.signed}};}
    assert.equal(method,'alipay.aipay.agent.fulfillment.confirm');state.confirms.push(bizContent);return {code:state.confirmFail ? '40004':'10000'};
  }};
  const evidenceFetcher=async(url,opts)=>{assert.equal(opts.redirect,'error');state.sources.push(url.hostname);if(state.allDown)throw Error();await new Promise(resolve=>setTimeout(resolve,8));return Response.json(url.hostname==='api.crossref.org' ? {message:paper} : url.hostname==='api.openalex.org' ? {results:[]} : {query:{search:[]}});};
  const build=()=>createApp({env:production,readSandbox:sandbox,dbPath,alipayClient,evidenceFetcher,now:()=>state.time,...options});
  let app,server,base;
  async function stop(){if(server){await new Promise(resolve=>server.close(resolve));app.locals.initialize().store.db.close();server=null;}}
  ctx.after(async()=>{await stop();fs.rmSync(folder,{recursive:true,force:true});});
  async function start(){app=build();server=app.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;}
  async function request(route,body,headers={}){return fetch(base+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...headers},body:body===undefined ? undefined : JSON.stringify(body)});}
  const paid=(body=example,payment=proof())=>request('verify',body,{'Payment-Proof':payment});
  async function preorder(body=example,headers={}){const response=await request('verify',body,headers);assert.equal(response.status,402);const invoice=unpack(response.headers.get('Payment-Needed'));const {out_trade_no,amount,resource_id}=invoice.protocol;state.signed={out_trade_no,amount,resource_id};return invoice;}
  return {state,start,stop,request,preorder,paid,get base(){return base;},get store(){return app.locals.initialize().store;}};
}
async function setup(ctx,opts){const service=fixture(ctx,opts);await service.start();return service;}

test('RSA2 independently verifies Chinese, spaces, + & quotes and four private key forms',()=>{
  for(const type of ['pkcs1','pkcs8'])for(const format of ['pem','der']){
    const value=keys.privateKey.export({type,format});const config=loadConfig({...production,ALIPAY_PRIVATE_KEY:Buffer.isBuffer(value)?value.toString('base64'):value});assert.equal(config.ready,true);
    const goods='中文  + & "审稿"';const invoice=bill(config,makeClaim(example),0,goods);const fields={...invoice.protocol,...invoice.method};
    const raw=`amount=0.05&currency=CNY&goods_name=${goods}&out_trade_no=${fields.out_trade_no}&pay_before=1970-01-01T08:30:00+08:00&resource_id=${fields.resource_id}&seller_id=${production.ALIPAY_SELLER_ID}&service_id=paid_service`;
    assert(crypto.verify('RSA-SHA256',Buffer.from(raw),keys.publicKey,Buffer.from(fields.seller_signature,'base64')));assert.equal(fields.seller_sign_type,'RSA2');assert.equal(fields.seller_unique_id,fields.seller_id);assert.equal(fields.seller_unique_id_key,'seller_id');
  }
  for(const bad of ['0.0501','5e-2',' 0.05',-1,{},false])assert.equal(cents(bad),null);assert.equal(cents('0.5'),50n);
});
test('invalid production config closes payments only; sandbox pins gateway',async ctx=>{
  for(const override of [{ALIPAY_PUBLIC_KEY:''},{ALIPAY_PUBLIC_KEY:'bad'},{ALIPAY_PRIVATE_KEY:'bad'},{ALIPAY_SERVICE_ID:MOCK},{ALIPAY_GATEWAY:SANDBOX},{ALIPAY_ENV:'typo'},{ALIPAY_SELLER_ID:'wrong'},{MACHINE_PAY_UNIT_PRICE:'0'}])assert.equal(loadConfig({...production,...override},()=>assert.fail()).ready,false);
  const config=loadConfig({ALIPAY_ENV:'sandbox',ALIPAY_GATEWAY:production.ALIPAY_GATEWAY},sandbox);assert.equal(config.gateway,SANDBOX);assert.equal(config.serviceId,MOCK);assert(config.ready);
  const svc=await setup(ctx,{env:{...production,ALIPAY_PUBLIC_KEY:''}});assert.equal((await svc.request('verify',example)).status,503);assert.equal((await (await svc.request('spec')).json()).payment_available,false);assert.equal((await svc.request('sample')).status,200);
});
test('402 order identity, independent buyers and no-store JSON routes',async ctx=>{
  const svc=await setup(ctx);const body={...example,intent_id:intent()};const first=await svc.preorder(body);assert.deepEqual(await svc.preorder(body),first);
  assert.equal((await svc.request('verify',{claim_text:'另一个声明',intent_id:body.intent_id})).status,409);
  const numbers=new Set([first.protocol.out_trade_no]);for(const other of [await svc.preorder({...body,intent_id:intent()}),await svc.preorder(body,{'CiteCheck-Buyer-Scope':intent()}),await svc.preorder(),await svc.preorder()])numbers.add(other.protocol.out_trade_no);assert.equal(numbers.size,5);
  const res=await svc.request('extract',{text:example.claim_text});const data=await res.json();assert.equal((await svc.request('verify?claim_id='+data.claims[0].claim_id)).status,402);
  for(const result of [res,await svc.request('unknown'),await svc.request('verify',example)])assert.equal(result.headers.get('cache-control'),'private, no-store');const unknown=await svc.request('unknown');assert.equal(unknown.status,404);assert.equal((await unknown.json()).code,'NOT_FOUND');
});
test('20 concurrent deliveries: one evidence cycle and confirmation; persistent replay and export',async ctx=>{
  const svc=await setup(ctx);const {protocol}=await svc.preorder();const session=' + 中文 / & "  ';const bearer=proof('trade-001',session,'base64');
  const responses=await Promise.all(Array.from({length:20},()=>svc.paid(example,bearer)));let content;
  for(const response of responses){assert.equal(response.status,200);const result=await response.json();assert.equal(result.resource_id,protocol.resource_id);assert(result.content.report.evidence.length);assert.deepEqual(unpack(response.headers.get('Payment-Validation')),{validated:true,resource_id:protocol.resource_id,trade_no:'trade-001',out_trade_no:protocol.out_trade_no});content??=result.content;assert.deepEqual(result.content,content);}
  assert.equal(svc.state.sources.filter(name=>name==='api.crossref.org').length,1);assert.equal(svc.state.sources.length,3);assert.deepEqual(svc.state.confirms,[{trade_no:'trade-001'}]);assert.equal(svc.state.verifies.length,20);assert.equal(svc.state.verifies[0].client_session,session);
  assert.equal(content.receipt.content_sha256,hash(JSON.stringify(content.report)));svc.state.time+=7200000;await svc.stop();await svc.start();assert((await (await svc.paid()).json()).already_fulfilled);assert.equal(svc.state.confirms.length,1);assert(!Object.hasOwn(svc.state.verifies.at(-1),'client_session'));
  const args={out_trade_no:protocol.out_trade_no,receipt_id:content.receipt.receipt_id};for(const format of ['md','json']){const exported=await svc.request('export',{...args,format});assert.equal(exported.status,200);assert.match(exported.headers.get('content-disposition'),/attachment/);assert((await exported.text()).includes(content.receipt.content_sha256));}assert.equal((await svc.request('export',{...args,receipt_id:'wrong',format:'json'})).status,404);
});
test('bad signed fields, malformed and duplicate proof and expired first payment fail closed',async ctx=>{
  const svc=await setup(ctx);await svc.preorder();const good={...svc.state.signed};
  for(const change of [{amount:'0.06'},{amount:'0.051'},{amount:null},{resource_id:null},{resource_id:'other'},{active:false},{active:'true'},{trade_no:'other'},{trade_no:''},{out_trade_no:'missing'},{code:'40004'}]){svc.state.signed={...good,...change};const res=await svc.paid();assert.equal(res.status,402,JSON.stringify(change));assert.equal(res.headers.get('Payment-Validation'),null);assert.equal((await res.json()).content,undefined);}
  for(const raw of ['%%%','',pack({protocol:{}}),pack({protocol:{trade_no:'same',payment_proof:'token'},method:{client_session:{}}}),'A'.repeat(8193)])assert.equal((await svc.paid(example,raw)).status,400);
  const duplicate=await new Promise((resolve,reject)=>{const req=http.request(svc.base+'/api/v1/verify',{method:'POST',headers:{'content-type':'application/json','Payment-Proof':[proof(),proof()]}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end(JSON.stringify(example));});assert.equal(duplicate,400);
  svc.state.signed=good;svc.state.verifyFail=true;assert.equal((await svc.paid()).status,402);svc.state.verifyFail=false;svc.state.time+=1800001;assert.equal((await svc.paid()).status,402);assert.equal(svc.state.confirms.length,0);assert.equal(svc.state.sources.length,0);
});
test('real SDK refuses a gateway response with an invalid signature',async ctx=>{
  const gateway=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({alipay_aipay_agent_payment_verify_response:{code:'10000',active:true,trade_no:'trade-001'},sign:Buffer.alloc(256).toString('base64')}));});gateway.listen(0,'127.0.0.1');await once(gateway,'listening');ctx.after(()=>new Promise(resolve=>gateway.close(resolve)));
  const client=clientFor({...loadConfig(production),gateway:`http://127.0.0.1:${gateway.address().port}/gateway.do`});
  await assert.rejects(client.exec('alipay.aipay.agent.payment.verify',{bizContent:{trade_no:'trade-001',payment_proof:'test'}},{validateSign:true}),/验签|signature|sign/i);
});
test('cross-claim, cross-order and second-trade reuse denied',async ctx=>{
  const svc=await setup(ctx);const body={...example,intent_id:intent()};await svc.preorder(body);assert.equal((await svc.paid({claim_text:'别人所写的论文'})).status,409);assert.equal((await svc.paid({...body,intent_id:intent()})).status,409);assert.equal((await svc.paid(body)).status,200);assert.equal((await svc.paid(body,proof('trade-002'))).status,409);await svc.preorder();assert.equal((await svc.paid()).status,409);assert.equal(svc.state.confirms.length,1);
});
test('sandbox only: absent amount/resource/trade fall back, not malformed amount',async ctx=>{
  const svc=await setup(ctx,{env:{ALIPAY_ENV:'sandbox'}});await svc.preorder();svc.state.signed={out_trade_no:svc.state.signed.out_trade_no,trade_no:'',amount:'NaN'};assert.equal((await svc.paid()).status,402);delete svc.state.signed.amount;assert.equal((await svc.paid()).status,200);
});
test('failed confirm saves report and resumes after restart and expiry',async ctx=>{
  const svc=await setup(ctx);await svc.preorder();svc.state.confirmFail=true;const res=await svc.paid();assert.equal(res.status,502);assert.equal((await res.json()).code,'FULFILLMENT_CONFIRM_FAILED');const order=svc.store.get(svc.state.signed.out_trade_no);assert.equal(order.state,'PENDING_CONFIRM');assert(order.report);svc.state.time+=86400000;await svc.stop();await svc.start();svc.state.confirmFail=false;const second=await svc.paid();assert.equal(second.status,200);assert.deepEqual((await second.json()).content,JSON.parse(order.report));assert.equal(svc.state.confirms.length,2);assert.equal(svc.state.sources.length,3);
});
test('all sources fail: RETRYABLE; same paid proof recovers without a new order',async ctx=>{
  const svc=await setup(ctx);await svc.preorder();svc.state.allDown=true;const failed=await svc.paid();assert.equal(failed.status,503);assert.equal((await failed.json()).allSourcesFailed,true);assert.equal(svc.store.get(svc.state.signed.out_trade_no).state,'RETRYABLE');assert.equal(svc.state.confirms.length,0);svc.state.time+=86400000;svc.state.allDown=false;assert.equal((await svc.paid()).status,200);assert.equal(svc.state.confirms.length,1);assert.equal(svc.store.db.prepare('SELECT count(*) AS total FROM orders').get().total,1);
});
test('preorder throttling does not block paid requests',async ctx=>{
  const svc=await setup(ctx,{preorderLimit:1});await svc.preorder();const blocked=await svc.request('verify',example);assert.equal(blocked.status,429);assert(Number(blocked.headers.get('Retry-After'))>0);assert.equal((await svc.paid()).status,200);
});
test('DOI resolves to another title; compare both sides and independently flag author and year',async ctx=>{
  const svc=await setup(ctx);for(const [phrase,field] of [['LeCun et al. (2015)《Attention Is All You Need》','title'],['Vaswani et al. (2015)《Deep learning》','author'],['LeCun et al. (2017)《Deep learning》','year']]){
    const body={claim_text:phrase+'，DOI: 10.1038/nature14539。'};await svc.preorder(body);const res=await svc.paid(body,proof(intent()));const {content}=await res.json();assert.equal(content.report.verdict,'mismatch');assert.equal(content.report.identifier_check,'resolved');const difference=content.report.comparisons.find(item=>item.field===field && !item.matches);assert(difference.claimed);assert(difference.observed);assert.equal(difference.url,paper.URL);
  }
  const body={claim_text:example.claim_text+'该文证明审稿速度提高了42%。'};await svc.preorder(body);const {content}=await (await svc.paid(body,proof(intent()))).json();assert.equal(content.report.verdict,'uncertain');
  const demo=await (await svc.request('sample')).json();assert.equal(demo.documents.length,3);assert.deepEqual(demo.reports.map(report=>report.verdict),['verified','mismatch','uncertain']);
});
test('deterministic extraction and fixed-origin retrieval with partial fallback and bounded timeout',async()=>{
  const input='请核对 arXiv:1706.03762。\n退稿率下降了42%。\n参考 https://example.org/manuscript 。\n地球围绕太阳公转。';
  const claims=extract(input);assert.equal(claims.length,4);assert.deepEqual(extract(input),claims);assert.equal(claims[0].arxiv,'1706.03762');assert.deepEqual(claims.map(item=>item.priority),['medium','high','medium','low']);
  const hosts=[];const report=await verify(claims[2],{bochaKey:'synthetic'},async(url,options)=>{hosts.push(url.hostname);assert.equal(options.redirect,'error');return url.hostname.includes('bocha') ? new Response('',{status:429}) : Response.json({query:{search:[]}});});assert(!hosts.includes('example.org'));assert.equal(hosts.length,3);assert(report.source_statuses.some(item=>item.status==='rate_limited'));assert.equal(report.allSourcesFailed,false);assert.equal(report.verdict,'uncertain');
  const start=Date.now();const timeout=await verify(claims[0],{},()=>new Promise(()=>{}));assert(Date.now()-start<5000);assert(timeout.allSourcesFailed);assert(timeout.source_statuses.some(item=>item.status==='timeout'));
});
test('MCP origin rejects paths, credentials, insecure remote and opt-out loopback',()=>{
  assert.equal(origin('https://site.example'),'https://site.example');for(const address of ['http://site.example','https://site.example/path','https://site.example/?x=1','https://user@site.example','http://localhost.example'])assert.throws(()=>origin(address,'true'));assert.throws(()=>origin('http://localhost:7860','false'));assert.equal(origin('http://[::1]:7860','true'),'http://[::1]:7860');
});
test('real SDK positive path: signed verify and confirm, original optional session on wire',async ctx=>{
  const methods=[];let binding;
  const gateway=http.createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;const params=new URLSearchParams(raw);const url=new URL(req.url,'http://localhost');const method=params.get('method') || url.searchParams.get('method');const biz=JSON.parse(params.get('biz_content') || url.searchParams.get('biz_content'));methods.push({method,biz});
    const data=method.endsWith('payment.verify') ? {code:'10000',active:true,trade_no:biz.trade_no,...binding} : {code:'10000'};
    const signature=crypto.sign('RSA-SHA256',Buffer.from(JSON.stringify(data)),platform.privateKey).toString('base64');res.setHeader('content-type','application/json');res.end(JSON.stringify({[method.replaceAll('.','_')+'_response']:data,sign:signature}));
  });gateway.listen(0,'127.0.0.1');await once(gateway,'listening');ctx.after(()=>new Promise(resolve=>gateway.close(resolve)));
  const client=clientFor({...loadConfig(production),gateway:`http://127.0.0.1:${gateway.address().port}/gateway.do`});const svc=await setup(ctx,{alipayClient:client});await svc.preorder();binding=svc.state.signed;const session=' exact + & 中文 ';
  assert.equal((await svc.paid(example,proof('wire-trade',session))).status,200);assert.deepEqual(methods,[{method:'alipay.aipay.agent.payment.verify',biz:{trade_no:'wire-trade',payment_proof:'钱包凭证示例',client_session:session}},{method:'alipay.aipay.agent.fulfillment.confirm',biz:{trade_no:'wire-trade'}}]);
});
test('MCP stdio end to end: initialize, list, free extraction, sample and payment_required', {timeout:12000},async ctx=>{
  const svc=await setup(ctx);const dir=fs.mkdtempSync(path.join(os.tmpdir(),'citecheck-stdio-'));ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const calls=[{id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},{method:'notifications/initialized'},{id:2,method:'tools/list'},...['citecheck_extract_claims','citecheck_get_sample','citecheck_verify_claim'].map((name,index)=>({id:index+3,method:'tools/call',params:{name,arguments:[{text:example.claim_text},{},example][index]}}))];
  const input=path.join(dir,'in'),output=path.join(dir,'out');fs.writeFileSync(input,calls.map(call=>JSON.stringify({jsonrpc:'2.0',...call})).join('\n')+'\n');
  const files=[fs.openSync(input,'r'),fs.openSync(output,'w'),fs.openSync(path.join(dir,'err'),'w')];
  try {const child=spawn(process.execPath,[path.join(__dirname,'../mcp/server.js')],{env:{...process.env,CITECHECK_API_BASE_URL:svc.base,CITECHECK_DEV_ALLOW_HTTP:'true'},stdio:files,windowsHide:true});assert.equal((await once(child,'exit'))[0],0);}finally{files.forEach(fd=>fs.closeSync(fd));}
  const results=fs.readFileSync(output,'utf8').trim().split('\n').map(line=>JSON.parse(line));assert.deepEqual(results.map(msg=>msg.id),[1,2,3,4,5]);assert(results.every(msg=>msg.jsonrpc==='2.0' && !msg.error));
  const [init,list,free,sample,order]=results.map(msg=>msg.result);assert(init.capabilities.tools);assert.equal(list.tools.length,3);assert.equal(free.structuredContent.count,1);assert(sample.structuredContent.sample);const unpaid=order.structuredContent;assert.equal(unpaid.status,'payment_required');assert.equal(unpack(unpaid.payment_needed).protocol.amount,'0.05');assert.equal(svc.state.verifies.length,0);
});
