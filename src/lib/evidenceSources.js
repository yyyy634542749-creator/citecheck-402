'use strict';
const clean = value => String(value ?? '').replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim().slice(0,2400);
const webUrl = value => { try { const url = new URL(value); return ['https:','http:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''; } catch { return ''; } };
function record(source, title, url, extra = {}) { return {source,title:clean(title),url:webUrl(url),...extra}; }
function cross(item) {
  return record('CrossRef',item.title?.[0], item.URL,{doi:clean(item.DOI).toLowerCase(),authors:(item.author || []).slice(0,80).map(author => clean(author.family)),year:String(item.published?.['date-parts']?.[0]?.[0] || ''),excerpt:clean(item.abstract)});
}
function alex(item) {
  const words = [];
  for (const [word, positions] of Object.entries(item.abstract_inverted_index || {})) for (const index of positions) if (Number.isInteger(index) && index >= 0 && index < 400) words[index] = word;
  return record('OpenAlex',item.display_name,item.doi || item.id,{doi:clean(item.doi).replace(/^https?:\/\/doi\.org\//i,'').toLowerCase(),year:String(item.publication_year || ''),authors:(item.authorships || []).slice(0,80).map(entry => clean(entry.author?.display_name)),excerpt:clean(words.join(' ')),citations:item.cited_by_count});
}
function plans(claim, config) {
  const jobs = [];
  const query = (claim.title || claim.arxiv || claim.claim_text).slice(0,350);
  if (claim.doi || claim.arxiv || claim.claim_type === 'academic') {
    const crossBase = new URL('https://api.crossref.org/works');
    if (claim.doi) crossBase.pathname += '/' + encodeURIComponent(claim.doi);
    else crossBase.search = new URLSearchParams({'query.bibliographic':query,rows:'3'});
    jobs.push({source:'CrossRef',url:crossBase,ms:3500,exact:!!claim.doi,options:{headers:{'User-Agent':'CiteCheck402/1.0 (mailto:support@citecheck.local)'}},read:data => (claim.doi ? [data.message] : data.message.items).map(cross)});
    const alexBase = new URL('https://api.openalex.org/works');
    if (claim.doi || claim.arxiv) alexBase.searchParams.set('filter','doi:https://doi.org/'+(claim.doi || '10.48550/arxiv.'+claim.arxiv.replace(/v\d+$/,'')));
    else alexBase.searchParams.set('search',query);
    alexBase.searchParams.set('per_page','3');
    if (config.openAlexKey) alexBase.searchParams.set('api_key', config.openAlexKey);
    jobs.push({source:'OpenAlex',url:alexBase,ms:3500,options:{headers:{'User-Agent':'CiteCheck402/1.0 (mailto:support@citecheck.local)'}},read:data => data.results.map(alex)});
  }
  if (config.bochaKey) jobs.push({source:'Bocha',url:new URL('https://api.bochaai.com/v1/web-search'),ms:3200,
    options:{method:'POST',headers:{Authorization:`Bearer ${config.bochaKey}`,'Content-Type':'application/json'},body:JSON.stringify({query,count:3,summary:true})},read:data => {
      if (Number(data.code) !== 200) throw Error();
      return (data?.data?.webPages?.value || []).map(item => record('Bocha',item.name,item.url,{excerpt:clean(item.snippet),search_summary:clean(item.summary)}));
    }});
  else jobs.push({source:'Bocha',skipped:true});
  const languages = /[\u3400-\u9fff]/u.test(query) ? ['zh','en'] : ['en','zh'];
  for (const lang of languages) {
    if (jobs.filter(job => !job.skipped).length >= 3) break;
    const url = new URL(`https://${lang}.wikipedia.org/w/api.php`);
    url.search = new URLSearchParams({action:'query',list:'search',format:'json',srsearch:query,srlimit:'3'});
    const source = `Wikipedia:${lang}`;
    jobs.push({source,url,ms:2000,options:{headers:{'User-Agent':'CiteCheck402/1.0 (mailto:support@citecheck.local)'}},read:data => data.query.search.map(item => record(source,item.title,`https://${lang}.wikipedia.org/?curid=${Number(item.pageid)}`,{excerpt:clean(item.snippet)}))});
  }
  return jobs;
}
async function run(job, fetcher, deadline) {
  const {source} = job;
  if (job.skipped) return {source,status:'not_configured',records:[]};
  const controller = new AbortController();
  let timer;
  try {
    const request = async () => {
      const response = await fetcher(job.url, {redirect:'error',signal:controller.signal,...job.options});
      if (response.status === 404 && job.exact) return {source,status:'not_found',records:[]};
      if (!response.ok) return {source,status:response.status === 429 ? 'rate_limited' : 'http_error',http_status:response.status,records:[]};
      const records = job.read(await response.json()).slice(0,3);
      return {source,status:records.length ? 'ok' : 'not_found',records};
    };
    return await Promise.race([request(),new Promise((_,reject) => { timer = setTimeout(() => { controller.abort(); reject(Error()); }, Math.max(0, Math.min(job.ms,deadline-Date.now()))); })]);
  } catch { return {source,status:controller.signal.aborted ? 'timeout' : 'error',records:[]}; }
  finally { clearTimeout(timer); }
}
async function fetchEvidence(claim,config,fetcher = fetch) {
  const deadline = Date.now()+4500;
  const results = await Promise.all(plans(claim,config).map(job => run(job,fetcher,deadline)));
  return {records:results.flatMap(result => result.records),source_statuses:results.map(({records,...status}) => status)};
}
module.exports = {fetchEvidence,webUrl};
