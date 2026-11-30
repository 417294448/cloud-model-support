// 解析 GCP 官方 Data residency 页面三张表 -> gcp-data-residency.json
// 用法: node build-gcp-data-residency.js <data-residency.html> [out.json]
//
// 页面: https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/data-residency
// (docs.cloud.google.cn 同路径会 302，抓取时用 .com)
// 三张表: Google models / Google Cloud partner model support / Google Cloud open model support
// 单元格里 <span class="compare-yes"> 表示该地理边界内可完成 ML 处理；空单元格表示不支持。
//
// 每个模型输出 match:[{g,n}]，即它在 index.html 中对应的 (publisher, model id)。
// 解析不到(目录里没有该模型)时 match 为空，由 update-gcp.js 汇总报告。
const fs = require('fs');
const src = process.argv[2] || 'dr-com.html';
const out = process.argv[3] || 'gcp-data-residency.json';
const html = fs.readFileSync(src, 'utf8');

const strip = s => s.replace(/<br[^>]*>/g, ' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

const CATS = [
  ['Google models', 'google'],
  ['Google Cloud partner model support', 'partner'],
  ['Google Cloud open model support', 'open'],
];

// 文档只给展示名的行 -> 页面里的 (g, n)。键为去掉括号注释后的展示名。
const ALIAS = {
  'Embeddings for Multimodal': [['Google', 'multimodalembedding']],
  'Codestral 2': [['Mistral AI', 'codestral-2']],
  'Mistral Medium 3': [['Mistral AI', 'mistral-medium-3']],
  'Mistral OCR|25.05': [['Mistral AI', 'mistral-ocr-2505']],
  'Mistral Small 3.1|25.03': [['Mistral AI', 'mistral-small-2503']],
  'DeepSeek-V4.1-Flash': [['DeepSeek', 'deepseek-v4.1-flash-maas']],
  'DeepSeek-V4.1-Flash-1017': [['DeepSeek', 'deepseek-v4.1-flash-1017-maas']],
  'Gemma 4 26B A4B IT': [['Google', 'gemma-4-26b-a4b-it-maas']],
  'GLM 5.2': [['Z.AI', 'glm-5.2-maas']],
  'gpt-oss 120B': [['OpenAI', 'gpt-oss-120b-maas']],
  'Llama 4 Maverick 17B-128E': [['Meta', 'llama-4-maverick-17b-128e-instruct-maas']],
};

function resolveMatch(cat, name, ids, annotation) {
  if (cat === 'google' && ids.length) return ids.map(id => ({ g: 'Google', n: id.replace(/_/g, '-') }));
  const a = ALIAS[annotation ? name + '|' + annotation : name] || ALIAS[name];
  if (a) return a.map(([g, n]) => ({ g, n }));
  const c = name.match(/Claude\s+(.+?)\s+on Google Cloud/);
  if (cat === 'partner' && c) return [{ g: 'Anthropic', n: 'claude-' + c[1].toLowerCase().replace(/[.\s]+/g, '-') }];
  return [];
}

const result = { source: 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/data-residency', scopes: [], models: [] };
const scopeSeen = new Map();

for (const t of [...html.matchAll(/<table[\s\S]*?<\/table>/g)]) {
  const heads = [...html.slice(0, t.index).matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/g)];
  const heading = strip(heads[heads.length - 1][1]);
  const cat = (CATS.find(c => c[0] === heading) || [])[1];
  if (!cat) { console.error('跳过未识别表格, 标题:', heading); continue; }

  const rows = [...t[0].matchAll(/<tr[\s\S]*?<\/tr>/g)].map(r => [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(c => ({ raw: c[1], text: strip(c[1]), yes: /compare-yes/.test(c[1]) })));
  const cols = rows[0].slice(1).map(c => {
    const m = c.text.match(/^(.*?)\s*\(([a-z0-9-]+)\)$/);
    const code = m ? m[2] : /^US multi/.test(c.text) ? 'us' : /^EU multi/.test(c.text) ? 'eu' : null;
    const name = m ? m[1] : c.text;
    if (!code) throw new Error('无法识别列: ' + c.text);
    if (!scopeSeen.has(code)) scopeSeen.set(code, name);
    else if (scopeSeen.get(code) !== name) throw new Error('同一 code 名称不一致: ' + code);
    return code;
  });

  for (const r of rows.slice(1)) {
    if (!r.length) continue;
    const ids = [], first = r[0];
    let name = first.text, annotation = null;
    if (/<code/.test(first.raw)) {
      const codeTxt = [...first.raw.matchAll(/<code[^>]*>([\s\S]*?)<\/code>/g)].map(m => strip(m[1])).join(',');
      codeTxt.split(',').map(s => s.trim()).filter(Boolean).forEach(s => ids.push(s));
      name = strip(first.raw.replace(/\(\s*<code[\s\S]*?<\/code>\s*\)/g, ''));
    } else {
      const m = name.match(/^(.*?)\s*\(([^()]*)\)$/);
      if (m) { name = m[1]; annotation = m[2]; }
    }
    const residency = [];
    r.slice(1).forEach((c, i) => {
      if (c.yes) residency.push(cols[i]);
      else if (c.text) throw new Error('意外的非勾选单元格: ' + name + ' | ' + c.text);
    });
    result.models.push({ category: cat, name, ids, annotation, residency, match: resolveMatch(cat, name, ids, annotation) });
  }
  console.error(cat.padEnd(8), '列', cols.length, '行', rows.length - 1);
}

result.scopes = [...scopeSeen].map(([code, name]) => ({ code, name }));
fs.writeFileSync(out, JSON.stringify(result, null, 2), 'utf8');
const unmatched = result.models.filter(m => !m.match.length);
console.error(`模型行 ${result.models.length}, scopes ${result.scopes.length}, 无页面对应 ${unmatched.length}: ${unmatched.map(m => m.name).join(' / ')}`);
