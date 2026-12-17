import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const json = name => JSON.parse(readFileSync(new URL(name,import.meta.url),'utf8'));
export const prompts = json('角色提示词.json');
const pins = json('原卡边界.json');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hashes = {
  '全卡.jsonl':'D766AC7F80D424078E1E2EAFDA5A789D1AE7C40625F0F5F42D8EE19F0BEE92BC',
  '关系.jsonl':'4DCC676987F7F50D98C832F0031F5B981863A2832807FE52E170A3AD1CB2F191',
  '复核线索.json':'6B3A803FA0E1237F2C6E1068935CD382268DFFC9118809F6DBF7141A37BAB3D0',
  '验证报告.json':'3DEF44A306C423F9B73CEAD2D0152684A33BD3E541FF45AEBEA3342665AD9E70'
};
const layers = ['基础原则','按需设计'];
const prerequisites = new Set(['前置字段','条件前置']);
export function requireCard(ok,code) { if (!ok) throw Error(code); }

let cached;
export function catalog() {
  if (cached) return cached;
  const folder = process.env.DSH_CARD_INDEX_DIR ||
    join(homedir(),'Desktop','机械设计专家卡_7781张_分类与依赖','数据与核对');
  function load(file) {
    const data = readFileSync(join(folder,file));
    requireCard(sha(data).toUpperCase()===hashes[file],'CARD_INDEX_VERSION_CHANGED: '+file);
    const text=data.toString('utf8').replace(/^\uFEFF/,'');
    return file.endsWith('.jsonl') ? text.trim().split(/\r?\n/).map(line=>JSON.parse(line)) : JSON.parse(text);
  }
  const rows=load('全卡.jsonl'), relations=load('关系.jsonl');
  const audit=load('复核线索.json'), report=load('验证报告.json');
  const cards=new Map(rows.map(c=>[c.id,c]));
  const paused=new Set(rows.filter(c=>c.use.startsWith('暂停')).map(c=>c.id));
  const unresolved=new Set(audit.编号未对齐.map(row=>row[0]));
  const cycles=new Set(audit.前置循环.flat());
  const edges=new Map();
  for (const r of relations) {
    if (!edges.has(r.owner)) edges.set(r.owner,[]);
    edges.get(r.owner).push(r);
  }
  const stats={cards:cards.size, ...Object.fromEntries(layers.map(layer=>[layer,rows.filter(c=>c.layer===layer).length])),
    relations:relations.length, prerequisites:relations.filter(r=>prerequisites.has(r.type)).length,
    paused:paused.size,cycles:audit.前置循环.length,unresolved:audit.编号未对齐.length};
  requireCard(report.Excel回读.全卡分类===cards.size && report.来源均有对应编号的关系===relations.length &&
    stats.paused===73 && stats.prerequisites===5015,'CARD_CATALOG_MISMATCH');
  cached={cards,stats,paused,cycles,unresolved,edges,audit};
  return cached;
}

// 只有逐段定位且内容版本吻合的正文可以进入工作包。索引、勘误和相邻段落绝不拼接。
export function fullCard(id) {
  const db=catalog(), pin=pins[id], row=db.cards.get(id);
  requireCard(row && !db.paused.has(id),'CARD_PAUSED_OR_UNKNOWN: '+id);
  requireCard(pin && row.locations.includes(pin.location),'CARD_BODY_UNREVIEWED: '+id);
  const [path,start]=pin.location.split('#L');
  const lines=readFileSync(join(process.env.DSH_CARD_SOURCE_DIR || 'Z:/可',path),'utf8')
    .replace(/^\uFEFF/,'').split(/\r?\n/);
  const body=lines.slice(Number(start)-1,pin.end);
  const revisions=pin.revisionLines.map(n=>lines[n-1]);
  requireCard(body[0]?.includes(id) && revisions.every(line=>line?.includes(id)) &&
    sha([...body,...revisions].join('\n'))===pin.sha256,'CARD_BODY_VERSION_CHANGED: '+id);
  return {id,layer:row.layer,title:row.title,location:pin.location,end:pin.end,sha256:pin.sha256,
    revisionLines:pin.revisionLines,revisions,body:body.join('\n'),status:row.status,
    evidence:'资料待独立复核，仅供设计推理，不得作为验收凭据'};
}

export function recall(terms) {
  const db=catalog();
  const words=[...new Set(terms.flatMap(x=>String(x).split(/[，、。？！ ,;；\n]+/)).filter(w=>w.length>=2))];
  const scored=[];
  for (const card of db.cards.values()) {
    const matches=words.filter(w=>card.id===w || card.title.includes(w) || card.keywords.includes(w));
    if (!matches.length) continue;
    const score=matches.reduce((s,w)=>s+(w===card.id ? 100 : card.keywords.includes(w) ? 4 : 2),0);
    const reason=db.paused.has(card.id) ? '暂停，禁止单独触发' :
      card.use==='仅参考' ? '仅参考，不能验收' : db.cycles.has(card.id) ? '前置循环，待定迭代边界' :
      db.unresolved.has(card.id) ? '引用未对齐，待核' :
      Object.hasOwn(pins,card.id) ? '候选，须核工况与原文' : '待核原文边界与适用规则';
    scored.push({id:card.id,title:card.title,layer:card.layer,matches,score,reason});
  }
  scored.sort((a,b)=>b.score-a.score);
  return layers.map(layer=>{
    const items=scored.filter(row=>row.layer===layer);
    return {layer,count:items.length,examples:items.slice(0,8)};
  });
}

export const geometry=['V2-H01-001','V2-H01-002','V2-H01-003','V2-H01-004','V2-H01-005'];
export const connections={'平键':'V2-E05-001','花键':'V2-E05-005','过盈':'V2-E06-010','胀紧套':'V2-E07-001'};
export const selectionFields={
  axialSlide:'工作时轮毂是否需要沿轴滑动？只在装拆时移动请选否。',
  allowKey:'本项目是否允许采用平键传扭？',
  removable:'是否要求连接可拆卸并复装？',
  noKeyway:'是否要求结合面无键槽、无花键齿形？',
  frequentRemoval:'是否需要经常拆装？',
  hydraulic:'现场是否有液压装拆条件？',
  clearance:'现场是否具备胀紧套装拆净空并能达到配合表面要求？',
  internal:'该齿轮副是否采用内啮合？',
  shifted:'该齿轮副是否变位？',
  standardCenter:'是否按标准中心距安装？',
  standardGear:'是否为非汽车用标准渐开线圆柱齿轮，且需自行确定齿廓、圆整模数？'
};

export function baselineProfile(p,baseline,version) {
  const sources=new Set(['真人确认','可查资料','计算结果','模型假设']);
  const raw=p.profile;
  const rows=raw ?? [
    ['object',baseline.requirement.text],['function',p.functions.join('、')],['action',p.functions.join('、')],
    ['conditions',p.operatingConditions.join('、')],['limits',p.boundaries.join('、')],
    ['acceptance',p.acceptance.join('、')],['keywords',p.functions.join('、')]
  ].map(([key,value])=>({key,value,state:'未知',origin:'模型假设',evidence:'旧格式基线归纳，须真人确认'}));
  requireCard(Array.isArray(rows) && rows.length<=48 &&
    ['object','function','action','conditions','limits','acceptance','keywords'].every(key=>rows.some(r=>r?.key===key)),
    'CARD_PROFILE_FIELDS_REQUIRED');
  return rows.map(({key,value,state,origin,evidence})=>{
    requireCard([key,value,evidence].every(t=>typeof t==='string' && t.trim() && t.length<=4000)
      && ['是','否','未知'].includes(state) && sources.has(origin),'CARD_PROFILE_INVALID: '+key);
    if (origin==='真人确认') requireCard(baseline.requirement.text.includes(value) ||
      Object.values(baseline.inputs).some(f=>f.source?.messageId && String(f.value)===value),
      'CARD_BASELINE_SOURCE_REQUIRED: '+key);
    return {key,value,state,origin,evidence,version};
  });
}

export function decide(baseline) {
  const db=catalog();
  const raw=baseline.requirement.text;
  const text=[raw,...baseline.profile.filter(r=>r.state==='是' && r.key!=='keywords' &&
    r.origin!=='模型假设').map(r=>r.value)].join(' ');
  const gear=/齿轮|齿圈|齿条|啮合/.test(text) && !/(?:不用|禁用|不采用|无需|不涉及)齿轮/.test(raw);
  const hub=/轴毂连接|轮毂.{0,10}传扭|周向连接|轴与毂|轴与轮毂/.test(text) &&
    !/(?:不用|禁用|不采用|无需|不涉及)轴毂连接|仅传递轴向力|不传递转矩/.test(raw);
  const layout=gear && (/齿轮怎么放|齿轮位置|支点布置|轴上布置|齿轮布置/.test(text) || hub);
  const shape=gear && /齿轮副|几何|模数|啮合|齿数|中心距/.test(text);
  const terms=[...baseline.profile.filter(r=>r.key==='keywords').map(r=>r.value),text,
    ...(layout?['齿轮怎么放','支点']:[]),...(hub?['轴毂连接','轮毂','传扭','花键','键连接','胀紧套']:[]),
    ...(shape?['圆柱齿轮','齿轮副','模数','齿廓','几何','承载能力']:[])];
  const plan={recall:recall(terms),selected:[],excluded:[],pending:[],alternatives:[],questions:[],relations:[]};
  const excluded=(id,why)=>plan.excluded.push({id,why});
  const pending=(id,why)=>plan.pending.push({id,why});
  const selected=(id,why)=>{
    const card=db.cards.get(id);
    requireCard(!db.paused.has(id) && !db.cycles.has(id) && !db.unresolved.has(id) &&
      card?.use!=='仅参考','CARD_SELECTION_REVIEW_REQUIRED: '+id);
    const source=fullCard(id);
    plan.selected.push({id,why,layer:card.layer,sha256:source.sha256,location:source.location,
      exclusionCheck:card.exclude.startsWith('未拆出') ? '核对整卡正文，无独立排除栏' : card.exclude});
  };
  const fact=key=>{
    const row=baseline.inputs[key];
    if (row?.source?.messageId && row.unit==='yes-no' && ['是','否'].includes(row.value)) return row.value;
    // 否定优先。仅复用真人原文中可无歧义解析的表述，模型填入的 state 不能代答。
    const literal={
      axialSlide:[/工作时需要轴向滑动|运行时需要轴向滑动/,/无需轴向滑动|不需要轴向滑动|工作时不滑动|运行时不滑动/],
      allowKey:[/(?<!不)允许采用平键/,/不用平键|禁止平键|禁用平键|不允许采用平键/],
      internal:[/(?<!非|不用|不是|不采用|禁止)内啮合/,/(?<!非|不用|不是|不采用|禁止)外啮合/],
      shifted:[/(?<!不)采用变位/,/不变位|无变位|不采用变位/],
      standardCenter:[/(?<!不)(?:按|采用)标准中心距/,/非标准中心距|不按标准中心距|不采用标准中心距/],
      removable:[/必须可拆|(?<!不)需要可拆|(?<!不)可拆复装/,/不可拆/],
      noKeyway:[/禁止键槽和花键|无槽光轴|不允许开槽|禁止开槽/,/(?<!不)允许开槽/],
      frequentRemoval:[/(?<!不)需要(?:经常|频繁)拆装/,/不常拆装|不经常拆装|不需要(?:经常|频繁)拆装/],
      hydraulic:[/(?<!不)具备液压装拆/,/无液压装拆|不具备液压装拆/],clearance:[/装拆净空和表面条件均满足/,/无装拆净空/]
    }[key];
    if (!literal) return '未知';
    const hits=literal.map(r=>r.test(baseline.requirement.text));
    return hits[0]===hits[1] ? '未知' : hits[0]?'是':'否';
  };
  const missing=keys=>{
    const list=keys.filter(k=>fact(k)==='未知');
    for (const key of list) if (!plan.questions.some(q=>q.key===key))
      plan.questions.push({key,question:selectionFields[key],unit:'yes-no',required:true});
    return list.length>0;
  };
  if (layout) selected('V3-L01-003','核对齿轮、支点与转矩流。图例不证明轴承寿命。');
  if (hub) {
    const banned=/(?:不用|禁用|禁止|不采用|不允许|不要|不得|不使用)(?:使用|采用)?平键/.test(raw.replace(/\s+/g,''));
    if (banned && fact('allowKey')==='是') pending('V3-L01-006','平键禁用条件与新答复冲突，须修订基线');
    const options=[];
    function branch(name,blocked,needs) {
      const id=connections[name];
      if (blocked) { excluded(id,blocked); return; }
      if (missing(needs)) {pending(id,'本分支仍缺 '+needs.filter(k=>fact(k)==='未知').join('、'));return;}
      const card=fullCard(id);
      options.push({id,name,trigger:db.cards.get(id).trigger,exclude:db.cards.get(id).exclude,sha256:card.sha256});
    }
    const slide=fact('axialSlide'), clean=fact('noKeyway'), detachable=fact('removable');
    branch('平键',banned || fact('allowKey')==='否' ? '明确不用平键，本样例不派平键选型' :
      clean==='是'||detachable==='否' ? '要求无槽或不可拆' : '',['allowKey','axialSlide','noKeyway','removable']);
    branch('花键',clean==='是'||detachable==='否' ? '禁止花键齿形或指定不可拆' : '',
      ['axialSlide','noKeyway','removable']);
    const pressExcluded=slide==='是' ? '运行中滑动与固定过盈冲突' :
      fact('frequentRemoval')==='是' && fact('hydraulic')==='否' ? '经常拆装且没有液压装拆条件' : '';
    branch('过盈',pressExcluded,['axialSlide','frequentRemoval',...(fact('frequentRemoval')==='是'?['hydraulic']:[])]);
    branch('胀紧套',slide==='是' || detachable==='否' || fact('clearance')==='否'
      ? '滑动、不可拆或装拆界面不满足' : '',['axialSlide','removable','clearance']);
    if (plan.pending.length) pending('V3-L01-006','传扭与轴向自由度需要补证，已知分支保留为候选');
    else if (options.length) {
      selected('V3-L01-006','传扭和轴向自由度分开核对，先确认工作时滑动需求。');
      if (options.length===1) selected(options[0].id,'已核四条候选中只有此路线适用，直接深化，仍须校核承载与装拆');
      else plan.alternatives=options;
    }
    else if (!plan.questions.length) pending('V3-L01-006','现有分支无可用路线，请提出新的结构路线');
    plan.relations.push({owner:'V3-L01-006',mode:'工况分支，非硬前置',
      suggestions:db.audit.设计分支.filter(r=>r[0]==='V3-L01-006')});
    const optional=db.edges.get('V2-E05-005').find(r=>r.type==='前置字段' && r.target==='V2-E05-002');
    requireCard(optional?.evidence.includes('建议先有'),'CARD_EDGE_NEEDS_REVIEW');
    plan.relations.push({...optional,mode:'建议。新设计可直接比较花键，不强制先判单键失败'});
  }
  if (shape) {
    plan.straight=/直齿/.test(baseline.requirement.text) && !/斜齿|非直齿|不是直齿/.test(baseline.requirement.text) ? '是' : '未知';
    const internal=fact('internal');
    if (missing(['internal','shifted','standardCenter','standardGear'])) pending('gear','只暂停几何路线，待确认啮合与加工条件');
    else if (fact('shifted')==='是'||fact('standardCenter')==='否'||fact('standardGear')==='否') {
      excluded('V2-H01-004','变位、非标中心距或超出自制标准齿轮范围');
      excluded('V2-H01-005','标准内啮合前提不齐');
      pending('gear',internal==='是' ? '核对内啮合变位、干涉或供应商资料' : '核对变位类型、中心距或供应商资料');
    } else {
      selected(geometry[0],'建立齿轮副符号、型式和转向基线');
      selected(geometry[1],'自制齿轮须确定齿条齿廓系数');
      selected(geometry[2],'需从结构或强度初算值圆整标准模数');
      const chosen=internal==='是'?geometry[4]:geometry[3];
      selected(chosen,internal==='是'?'标准内啮合，另核内齿圈与干涉':'标准外啮合、无变位、标准中心距');
      excluded(internal==='是'?geometry[3]:geometry[4],'内外啮合路线互斥');
      for (const id of [geometry[1],geometry[2],chosen]) {
        const edges=db.edges.get(id).filter(r=>prerequisites.has(r.type));
        requireCard(edges.length===(id===chosen?2:1) && edges.every(r=>plan.selected.some(c=>c.id===r.target)),
          'CARD_PREREQUISITE_UNRESOLVED: '+id);
        for(const edge of edges) plan.relations.push({...edge,mode:'全选，target 先于 owner'});
      }
      selected('V2-H01-017','几何、干涉和承载分别取证，卡内齿顶间隙表述待核');
      plan.relations.push({owner:'V2-H01-017',target:chosen,mode:'仅取本路线几何，干涉与承载需独立证据',
        evidence:db.cards.get('V2-H01-017').prereq});
    }
  }
  if (/硬度|A01-C11/i.test(text)) excluded('A01-C11','仅允许参考换算，仲裁和验收必须有对应实测证据');
  for(const id of text.match(/[A-Z][A-Z0-9]*-[A-Z0-9]+(?:-[A-Z0-9]+)*/g) ?? []) {
    if(db.paused.has(id)) excluded(id,'暂停或已并入其他编号，禁止单独触发');
    else if(db.cards.has(id) && !plan.selected.some(c=>c.id===id) && !plan.excluded.some(c=>c.id===id)
      && !plan.alternatives.some(c=>c.id===id) && !plan.pending.some(c=>c.id===id))
      pending(id,'只有编号或未核实的适用规则，待查正文');
  }
  return plan;
}
