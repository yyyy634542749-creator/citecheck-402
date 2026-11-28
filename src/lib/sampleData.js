'use strict';
const {makeClaim} = require('./claimExtractor');
const {judge} = require('./verifyEngine');
const documents = [
  {title:'编辑来稿｜深度学习简史',text:'LeCun et al. (2015)《Deep learning》，DOI: 10.1038/nature14539。\n一份未公布抽样方法的行业简报称，辅助审稿将编辑耗时降低了37%。'},
  {title:'审稿札记｜一条形似正确的 DOI',text:'Vaswani et al. (2017)《Attention Is All You Need》，DOI: 10.1038/nature14539。\n同一手稿的预印本另标为 arXiv:1706.03762。请区分标识符与正文结论。'},
  {title:'事实专栏｜数字从哪里来',text:'某调查声称，使用写作助手后，小型期刊退稿率下降了42%。\n脚注仅列 https://example.org/editorial-survey ，未交代样本范围与年份。\n同行评审可以采用双匿名形式。'}
];
const classic = {source:'CrossRef',title:'Deep learning',doi:'10.1038/nature14539',year:'2015',authors:['LeCun','Bengio','Hinton'],url:'https://doi.org/10.1038/nature14539',excerpt:''};
function sample() {
  const papers = {records:[classic],source_statuses:[{source:'CrossRef',status:'ok'}]};
  return {sample:true,description:'固定教学样例，不代表本次在线查询或付费交易。',documents,reports:[judge(makeClaim({claim_text:documents[0].text.split('\n')[0]}),papers),judge(makeClaim({claim_text:documents[1].text.split('\n')[0]}),papers),judge(makeClaim({claim_text:documents[2].text.split('\n')[0]}),{records:[],source_statuses:[{source:'Wikipedia:zh',status:'not_found'},{source:'Bocha',status:'not_configured'}]})]};
}
module.exports = {sample,documents};
