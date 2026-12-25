import fs from 'node:fs';import {catalog} from '../lib/card-library/catalog.js';import {readCardMarkdown,parseCardMarkdown} from '../lib/card-library/card-package.js';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../lib/card-library/',import.meta.url)));
const db=catalog();
const counts={};const approved={};
const pins=JSON.parse(fs.readFileSync('原卡边界.json','utf8'));
const sha=s=>createHash('sha256').update(s).digest('hex');
import {createHash} from 'node:crypto';
function reason(id,c){
 if(Object.hasOwn(pins,id))return 'pinned';
 if(db.paused.has(id)||db.unresolved.has(id)||db.cycles.has(id)|| c.use!=='检索候选，使用前查原卡'||c.force==='仅参考'||c.flags.length)return 'held';
 if(c.locations.filter(l=>l.includes(".md#L")&&!l.includes("速览")).length!==1||c.revision_notes?.length||c.corrections?.length)return 'revision';
 const raw=readCardMarkdown(id)?.raw.replace(/\r\n/g,'\n');
 if(!raw||raw.split(/\s+/,2)[1]!==id) return 'missing';
 const parsed=parseCardMarkdown(raw),body=parsed.bodyLines;
 if(!body[0]||body.join('\n').length<180)return 'empty';
 const src=raw.split('## 原卡正文')[1];
 const loc=/位置\s+\x60Z:\/可\/(.+?)#L(\d+)[–—-](\d+)\x60/.exec(src) ??
 /正文\s+\x60Z:\/可\/(.+?)\x60，第 (\d+)[–—-](\d+) 行/.exec(raw) ??
 /来源位置\s+\x60Z:\/可\/(.+?)#L(\d+)[–—-]L?(\d+)\x60/.exec(raw);
 if(!loc||!c.locations.includes(loc[1]+'#L'+loc[2])|| (src.match(/^位置\s+\x60/gm)||[]).length>1)return 'location';
 if(body.length>Number(loc[3])-Number(loc[2])+1||!/^(?:#+\s+|\*\*|【)/.test(body[0])||!body[0].split(/[\s【】｜|：:*/]+/).includes(id))return 'header';
 if(src.slice(src.indexOf(body[0])+body.join('\n').length).replace(/[\s-]/g,''))return 'tail';
 if(body.slice(1).some(x=>/^(?:#{1,2}\s|#{3,4} .*(?:[A-Z]\d{2}-[A-Z0-9]|附录|附表|补订|勘误|索引))/.test(x)))return 'other';
 if(!/^[A-Za-z][\w-]{0,63}$/.test(id))return 'invalidId';
 if(!c.trigger||!c.exclude||/仅标题|旧号/.test(c.status))return 'incomplete';
 approved[id]=[+loc[3],sha(body.join('\n'))];return 'ok'
}
for(const [id,c] of db.cards){let r=reason(id,c);counts[r]=(counts[r]||0)+1;}
console.log(counts);
console.log(Array.from({length:7},(_,i)=>Object.keys(approved).filter(id=>+db.cards.get(id).vol===i+1).length));
fs.writeFileSync('逐卡正文校验.json',JSON.stringify(approved,null,1)+'\n');
