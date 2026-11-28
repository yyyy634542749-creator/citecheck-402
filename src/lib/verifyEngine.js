'use strict';
const crypto = require('node:crypto');
const {hash} = require('./claimExtractor');
const {fetchEvidence} = require('./evidenceSources');
const fold = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const academic = source => ['CrossRef','OpenAlex'].includes(source);
function bibliographicOnly(claim) {
  let remaining = claim.claim_text;
  for (const value of [claim.doi,claim.title,claim.author,claim.year,claim.arxiv].filter(Boolean)) remaining = remaining.replace(value,'');
  return !claim.substantive && !fold(remaining.replace(/https?:\/\/doi\.org\/|\b(?:doi|arxiv|et al)\b|论文|发表于|发表|引用|等|年/gi,''));
}
function judge(claim,{records,source_statuses}) {
  const isAcademic = !!(claim.doi || claim.arxiv || claim.claim_type === 'academic');
  const relevant = source_statuses.filter(result => !isAcademic || academic(result.source));
  const allSourcesFailed = !relevant.some(result => ['ok','not_found'].includes(result.status));
  const papers = records.filter(item => academic(item.source));
  const identifier = claim.doi || (claim.arxiv && '10.48550/arxiv.'+claim.arxiv.toLowerCase());
  const exact = identifier ? papers.filter(item => item.doi === identifier) : papers.filter(item => claim.title && fold(item.title) === fold(claim.title));
  const comparisons = [];
  for (const paper of exact) {
    const compare = (field, claimed, observed, matches) => { if (claimed && observed) comparisons.push({field,claimed,observed,source:paper.source,url:paper.url,matches}); };
    compare('title',claim.title,paper.title,fold(claim.title) === fold(paper.title));
    compare('year',claim.year,paper.year,claim.year === paper.year);
    compare('author',claim.author,paper.authors?.[0],paper.authors?.[0]?.split(/[\s,]+/).some(part => fold(part) === fold(claim.author)));
  }
  const fields = ['title','year','author'].filter(field => claim[field]);
  const conflict = comparisons.some(item => !item.matches && !comparisons.some(other => other.field === item.field && other.matches));
  const complete = fields.length && fields.every(field => comparisons.some(item => item.field === field && item.matches)) && comparisons.every(item => item.matches);
  const identifier_check = identifier ? exact.length ? 'resolved' : relevant.some(item => item.status === 'not_found') ? 'not_found' : 'unresolved' : 'not_applicable';
  const metadata_match = conflict ? 'mismatch' : complete ? 'match' : 'insufficient_evidence';
  const sentence = value => String(value || '').normalize('NFKC').trim().replace(/[。.!！]$/,'').replace(/\s+/gu,' ').toLowerCase();
  const direct = !isAcademic && claim.claim_type !== 'url' && fold(claim.claim_text).length >= 12 && records.some(item => {
    if (sentence(item.excerpt) !== sentence(claim.claim_text)) return false;
    if (item.source.startsWith('Wikipedia:')) return true;
    try {return item.source === 'Bocha' && new URL(item.url).protocol === 'https:' && /(?:^|\.)gov(?:\.cn)?$/i.test(new URL(item.url).hostname);} catch {return false;}
  });
  const count = claim.claim_text.match(/(?:OpenAlex\s*)?(?:被引|引用次数)[：:\s]*(\d+)\s*次?/i);
  const observedCount = exact.find(item => item.source === 'OpenAlex' && Number.isSafeInteger(item.citations));
  const countOnly = count && /OpenAlex/i.test(claim.claim_text) && bibliographicOnly({...claim,claim_text:claim.claim_text.replace(count[0],''),substantive:false}) && observedCount;
  const claim_support = conflict ? 'mismatch' : countOnly ? Number(count[1]) === observedCount.citations ? 'supported' : 'contradicted' : direct || exact.length && bibliographicOnly(claim) && (complete || !fields.length && identifier) ? 'supported' : 'insufficient_evidence';
  const verdict = ['mismatch','contradicted'].includes(claim_support) ? 'mismatch' : claim_support === 'supported' ? 'verified' : 'uncertain';
  return {allSourcesFailed,claim,verdict,identifier_check,metadata_match,claim_support,comparisons,source_statuses,evidence:records,
    explanation:conflict ? '引文与权威记录的元数据不一致，请逐项核对原文与来源。' : verdict === 'verified' ? '所列来源支持本条核查范围，不代表整篇文章已获证实。' : claim_support === 'contradicted' ? '本次查询的 OpenAlex 被引数与所称数字不同。' : '公开来源不足以支持该主张；查无记录不等于虚假。'};
}
async function verify(claim,config,fetcher) { return judge(claim,await fetchEvidence(claim,config,fetcher)); }
function meter(report,order,now) {
  const receipt = {receipt_id:crypto.randomUUID(),trade_no:order.trade_no,out_trade_no:order.out_trade_no,resource_id:order.resource_id,amount_cny:order.amount,
    sources_checked:report.source_statuses.filter(source => source.status !== 'not_configured').map(source => source.source),verified_at:new Date(now).toISOString(),content_sha256:hash(JSON.stringify(report)),digest_label:'内容摘要（不含回执，不是数字签名）'};
  return {report,receipt};
}
function exportText(content,format) {
  if (format === 'json') return JSON.stringify(content,null,2)+'\n';
  const block = value => String(value).split(/\r\n|[\n\r\u2028\u2029]/).map(line => '    '+line.replace(/[\x00-\x1f]/g,' ')).join('\n');
  const reports = content.reports || [content.report];
  const sections = reports.map(report => ['## '+({verified:'核实',mismatch:'错配',uncertain:'证据不足'}[report.verdict]),block(report.claim.claim_text),block(report.explanation),
    '### 三层裁决',block([report.identifier_check,report.metadata_match,report.claim_support].join(' / ')), '### 元数据对照',block(JSON.stringify(report.comparisons,null,2)),
    '### 来源与证据',block(JSON.stringify({statuses:report.source_statuses,evidence:report.evidence},null,2))].join('\n\n'));
  if (content.receipt) sections.push('## 计量回执\n\n'+block(JSON.stringify(content.receipt,null,2)));
  return '# CiteCheck 402 · '+(content.sample ? '免费样例（静态）' : '核查记录')+'\n\n'+sections.join('\n\n')+'\n';
}
module.exports = {judge,verify,meter,exportText};
