'use strict';
const el = id => document.getElementById(id);
const node = (tag,text) => {const child=document.createElement(tag);child.textContent=text;return child;};
const labels={verified:'已核实',mismatch:'引文错配',uncertain:'证据不足'};
let demo, selected, body, price='0.05', revision=0;
function note(text){el('status').textContent=text;}
async function api(route,data){
  const res=await fetch('/api/v1/'+route,data===undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await res.json();
  if(!res.ok && !(res.status===402 && res.headers.has('Payment-Needed'))) throw Error(`${res.status} · ${result.code || '请求失败'}`);
  return {res,result};
}
function action(id,run){el(id).addEventListener('click',async()=>{el(id).disabled=true;try{await run();}catch(error){note(error.message);}finally{el(id).disabled=false;}});}
function save(filename,blob){const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=filename;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
function reset(){revision++;selected=null;body=null;el('choices').replaceChildren();el('purchase').hidden=true;el('invoice').hidden=true;note('');}
const startup=Promise.all([api('sample').then(({result})=>{demo=result;demo.documents.forEach((doc,index)=>{const option=node('option',doc.title);option.value=String(index);el('docs').append(option);});}),api('spec').then(({result})=>{price=result.unit_price;if(!result.payment_available)note('支付尚未配置；免费样例和拆解仍可用。');})]);
startup.catch(()=>note('服务暂不可用，请刷新后重试。'));
el('docs').onchange=()=>{reset();if(el('docs').value!=='')el('article').value=demo.documents[Number(el('docs').value)].text;};
el('article').oninput=()=>{reset();el('docs').value='';};
action('sample',async()=>{
  if(!demo)demo=(await api('sample')).result;
  el('reportList').replaceChildren();
  for(const report of demo.reports){
    const card=node('article','');const heading=node('h3',labels[report.verdict]);heading.className=report.verdict;
    card.append(heading,node('p',report.claim.claim_text),node('p',report.explanation));
    for(const entry of report.comparisons.filter(entry=>!entry.matches))card.append(node('p',`${entry.field}：来稿「${entry.claimed}」／${entry.source} 记录「${entry.observed}」`));
    for(const evidence of report.evidence){const link=node('a',`${evidence.source} · ${evidence.title}`);link.href=evidence.url;link.target='_blank';link.rel='noopener noreferrer';card.append(link);}
    const details=node('details','');details.append(node('summary','三层裁决与查询记录'),node('pre',JSON.stringify({identifier_check:report.identifier_check,metadata_match:report.metadata_match,claim_support:report.claim_support,source_statuses:report.source_statuses},null,2)));card.append(details);el('reportList').append(card);
  }
  el('reports').hidden=false;el('reports').scrollIntoView({block:'start'});
});
action('export',async()=>{const response=await fetch('/api/v1/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:'md',sample:true})});if(!response.ok)throw Error('导出失败');save('citecheck-sample.md',await response.blob());});
action('extract',async()=>{
  reset();const current=revision;const {result}=await api('extract',{text:el('article').value});if(revision!==current)return;
  note(`共拆出 ${result.count} 条。选择一条查看预单，不会自动扣款。`);
  for(const claim of result.claims){const row=node('label','');row.className='choice';const radio=document.createElement('input');radio.type='radio';radio.name='claim';
    row.append(radio,node('span',`${({high:'高',medium:'中',low:'低'})[claim.priority]}优先级　${claim.claim_text}　｜　${claim.risk_clues.join('；')}`));el('choices').append(row);
    radio.onchange=()=>{revision++;selected=claim;body={claim_text:claim.claim_text,intent_id:crypto.randomUUID()};el('selection').textContent=`仅核查所选 1 条，按条 ¥${price}。`;el('purchase').hidden=false;el('invoice').hidden=true;};}
});
action('order',async()=>{
  const current=revision;const {result,res}=await api('verify',body);if(revision!==current)return;
  if(res.status!==402 || !res.headers.has('Payment-Needed'))throw Error('没有收到有效预单');
  const encoded=res.headers.get('Payment-Needed').replace(/-/g,'+').replace(/_/g,'/');
  const invoice=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(encoded),ch=>ch.charCodeAt(0))));
  const fields=invoice.protocol;
  const checks={http_402:res.status===402,cny:fields.currency==='CNY',price_matches:fields.amount===price,resource_matches:fields.resource_id===selected.resource_id,order_matches:fields.out_trade_no===result.out_trade_no,valid_time:Date.parse(fields.pay_before)>Date.now(),rsa2:fields.seller_sign_type==='RSA2' && !!fields.seller_signature};
  if(Object.values(checks).includes(false))throw Error('预单与选中的声明、单价或有效期不符，请勿支付。');
  el('bill').textContent=`待支付 ¥${fields.amount} · 订单 …${fields.out_trade_no.slice(-8)} · 截止 ${fields.pay_before}`;
  el('command').textContent=`node "$RUNTIME" a2m precheck --url "${location.origin}/api/v1/verify" --method POST --body "@citecheck-request.json" --agent-platform "$PLATFORM" --session-id "$SESSION"`;
  el('debug').textContent=JSON.stringify({'Payment-Needed（头部解码，已脱敏）':{currency:fields.currency,amount:fields.amount,out_trade_no:'…'+fields.out_trade_no.slice(-8),resource_id:fields.resource_id,pay_before:fields.pay_before,seller_id:'…'+invoice.method.seller_id.slice(-4),goods_name:invoice.method.goods_name,seller_sign_type:fields.seller_sign_type},'Payment-Validation':res.headers.has('Payment-Validation')?'预单异常：不应包含验付头':'未收到，当前尚未验付','本地核对':checks,'未执行':'浏览器未验签；签名与付款由受信买家工具核验。'},null,2);
  el('invoice').hidden=false;el('invoice').scrollIntoView({block:'start'});note('预单已生成，尚未扣款。');
});
action('download',()=>save('citecheck-request.json',new Blob([JSON.stringify(body,null,2)],{type:'application/json'})));
