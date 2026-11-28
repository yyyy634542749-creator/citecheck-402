'use strict';
const {createHash} = require('node:crypto');
const {fault} = require('./a402');
const hash = value => createHash('sha256').update(value).digest('hex');
const normalize = value => value.normalize('NFC').replace(/\s+/gu,' ').trim();
const doiPattern = /10\.\d{4,9}\/[a-z0-9._;()/:+-]+/i;
const arxivPattern = /(?:arxiv\s*[:/]\s*|arxiv\.org\/abs\/)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z.-]+\/\d{7})/i;
const citation = /([A-Z][A-Za-z'’-]+|[\u4e00-\u9fff]{2,4}?)(?:\s+et\s+al\.?|等)?\s*(?:[(（]|[,，]\s*)((?:19|20)\d{2})[)）]?/u;
const quant = /\d(?:[\d,.]*\d)?\s*(?:%|％|亿元|万元|万人|倍|个百分点|percent\b)|(?:增长|下降|增加|减少|提升|引用次数)\D{0,5}\d/i;
const substantive = /表明|证实|证明|指出|声称|提高|发现|实现|导致|认为|结论|\b(?:shows?|proves?|found|demonstrates?|increases?|reduces?)\b/i;

function text(value, max, required = false) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || required && !value.trim()) throw fault(400,'INVALID_CLAIM');
  return normalize(value);
}
function makeClaim(input) {
  const claim_text = text(input?.claim_text, 4000, true);
  const context = text(input.context, 4000);
  let embedded = claim_text.match(doiPattern)?.[0].replace(/[.,;:]+$/,'').toLowerCase() || '';
  while (embedded.endsWith(')') && embedded.split(')').length > embedded.split('(').length) embedded = embedded.slice(0,-1);
  const doi = text(input.doi, 256).toLowerCase() || embedded;
  if (doi && (doi.match(doiPattern)?.[0] !== doi || embedded && embedded !== doi)) throw fault(400,'INVALID_DOI');
  const markedTitle = claim_text.match(/《([^》]+)》|“([^”]+)”|"([^"]+)"/)?.slice(1).find(Boolean);
  const citationTitle = claim_text.match(/(?:19|20)\d{2}[)）]\s*\.\s*([^。]+?)\.\s*(?:doi\s*:|https?:\/\/doi\.org\/)/i)?.[1];
  const title = markedTitle || citationTitle || '';
  const arxiv = claim_text.match(arxivPattern)?.[1] || '';
  const authorYear = citation.exec(claim_text);
  const year = authorYear?.[2] || claim_text.replace(doiPattern,'').replace(arxivPattern,'').match(/\b(?:19|20)\d{2}\b/)?.[0] || '';
  const url = claim_text.match(/https?:\/\/[^\s，。；、《》<>"）]+/i)?.[0] || '';
  let url_metadata = null;
  if (url) {try {const parsed = new URL(url); url_metadata = {scheme:parsed.protocol,hostname:parsed.hostname,pathname:parsed.pathname,fetched:false};} catch {}}
  const quantitative = quant.test(claim_text);
  const claim_type = text(input.claim_type, 32) || (doi || arxiv || title || authorYear ? 'academic' : quantitative ? 'quantitative' : url ? 'url' : 'fact');
  if (!['academic','quantitative','url','fact'].includes(claim_type)) throw fault(400,'INVALID_CLAIM_TYPE');
  const risk_clues = [doi && 'DOI 与引文可能错配', arxiv && '预印本标识待核', title && '核对题名、作者与年份', quantitative && '数据需原始口径与统计范围', url && '链接仅作元信息，不访问原网址'].filter(Boolean);
  const claim_hash = hash(JSON.stringify([claim_text,claim_type,doi,context]));
  const claim_id = 'clm_' + claim_hash.slice(0,16);
  return {claim_id,claim_hash,resource_id:'/api/v1/verify#'+claim_id,claim_text,claim_type,doi,context,title,author:authorYear?.[1] || '',year,arxiv,url,url_metadata,
    substantive: quantitative || substantive.test(claim_text),priority: doi || quantitative ? 'high' : claim_type === 'fact' ? 'low' : 'medium',risk_clues:risk_clues.length ? risk_clues : ['需独立来源佐证']};
}
function extract(article) {
  if (typeof article !== 'string' || !article.trim() || article.length > 32000) throw fault(400,'INVALID_ARTICLE');
  const unique = new Map();
  const sentences = article.split(/(?<=[。！？])|\r?\n+/u).flatMap(part => doiPattern.test(part) || arxivPattern.test(part) || citation.test(part) ? [part] : part.split(/(?<=[.!?])\s+(?=[A-Z])/u));
  for (const sentence of sentences) {
    if (sentence.trim().length < 3) continue;
    const claim = makeClaim({claim_text:sentence.trim()});
    unique.set(claim.claim_id,claim);
    if (unique.size > 200) throw fault(400,'TOO_MANY_CLAIMS');
  }
  return [...unique.values()];
}
module.exports = {makeClaim,extract,hash};
