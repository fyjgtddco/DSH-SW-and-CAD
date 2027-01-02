// pdf-text.js — 官方 PDF 原文的取文兜底。
// 宿主的 HTTP 取文只解码 text/html/json/xml，遇到 application/pdf 会抛
// WEB_UNSUPPORTED_CONTENT_TYPE；这里在来源已通过官方白名单核验后，把同一份官方 PDF
// 下载下来并用本机 Python（pymupdf，退化到 pypdf）提取文本层，供 verifyPage 做主题核对。
// 只返回从 PDF 中真实提取出的文本；扫描件/无文本层时返回 null，绝不伪造正文。
import { spawn } from 'node:child_process';

/** 仅把路径以 .pdf 结尾（忽略查询参数）的地址视为 PDF 原文。 */
export function isPdfAddress(value){
  if(typeof value!=='string'||value.length>1500||!URL.canParse(value))return false;
  try{return /\.pdf$/i.test(decodeURIComponent(new URL(value).pathname));}catch{return false;}
}

export const PDF_MAX_BYTES=25*1024*1024;
const PDF_TEXT_LIMIT=1_500_000;

const PY_SCRIPT=[
  'import sys',
  'data=sys.stdin.buffer.read()',
  'text=""',
  'try:',
  '    import pymupdf',
  '    doc=pymupdf.open(stream=data,filetype="pdf")',
  '    text="\\n".join(page.get_text() for page in doc)',
  'except Exception:',
  '    try:',
  '        import io',
  '        from pypdf import PdfReader',
  '        reader=PdfReader(io.BytesIO(data))',
  '        text="\\n".join((p.extract_text() or "") for p in reader.pages)',
  '    except Exception:',
  '        sys.exit(3)',
  'sys.stdout.reconfigure(encoding="utf-8")',
  'sys.stdout.write(text)',
].join('\n');

function pdfPython(){
  return process.env.DSH_PDF_PYTHON||process.env.DSH_PYTHON||'python';
}

/**
 * 从 PDF 字节流中提取文本层。任何解析失败/超时/无文本都返回 null，不抛错。
 * @param {Buffer|Uint8Array} bytes
 * @param {{signal?:AbortSignal,timeoutMs?:number, python?:string}} options
 * @returns {Promise<string|null>}
 */
export function parsePdfText(bytes,{signal,timeoutMs=20000,python=pdfPython()}={}){
  const buffer=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes??[]);
  if(!buffer.length||buffer.length>PDF_MAX_BYTES)return Promise.resolve(null);
  // 只接受真实 PDF 头，避免把 HTML 错误页当论文/标准正文。
  if(buffer.subarray(0,5).toString('latin1')!=='%PDF-')return Promise.resolve(null);
  if(signal?.aborted)return Promise.resolve(null);
  return new Promise(resolve=>{
    let done=false, out='', child;
    const finish=value=>{
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort',onAbort);
      try{child?.kill?.();}catch{}
      resolve(value);
    };
    const onAbort=()=>finish(null);
    const timer=setTimeout(()=>finish(null),timeoutMs);
    try{
      child=spawn(python,['-X','utf8','-c',PY_SCRIPT],{stdio:['pipe','pipe','ignore'],windowsHide:true,
        env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1'}});
    }catch{return finish(null);}
    signal?.addEventListener?.('abort',onAbort,{once:true});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      if(out.length<PDF_TEXT_LIMIT)out+=chunk.slice(0,PDF_TEXT_LIMIT-out.length);
    });
    child.on('error',()=>finish(null));
    child.on('close',code=>{
      const text=code===0?out.trim():'';
      finish(text||null);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(buffer);
  });
}

/**
 * 下载官方 PDF 并取文本。供 web-research 在宿主不支持 PDF 时调用；
 * 调用方负责先做官方来源校验，并在重定向后再核验最终地址。
 * @param {string} url
 * @param {{signal?:AbortSignal, timeoutMs?:number, fetchImpl?:typeof fetch, python?:string}} options
 * @returns {Promise<{text:string, url:string}|null>}
 */
export async function fetchPdfText(url,{signal,timeoutMs=15000,fetchImpl=globalThis.fetch,python=pdfPython()}={}){
  if(typeof fetchImpl!=='function'||!isPdfAddress(url))return null;
  const timeout=AbortSignal.timeout(timeoutMs);
  const combined=signal?AbortSignal.any([signal,timeout]):timeout;
  let response;
  try{
    response=await fetchImpl(url,{redirect:'follow',signal:combined,
      headers:{'user-agent':'Mozilla/5.0','accept':'application/pdf,application/octet-stream;q=0.9,*/*;q=0.5'}});
  }catch{return null;}
  try{
    if(!(response.status>=200&&response.status<300))return null;
    const declared=Number(response.headers.get('content-length'));
    if(Number.isFinite(declared)&&declared>PDF_MAX_BYTES)return null;
    const type=(response.headers.get('content-type')||'').toLowerCase();
    // 不少机构把 PDF 标成 octet-stream；HTML 或图片等非 PDF 响应不进入解析。
    if(type&&!/(?:application\/pdf|application\/octet-stream|binary\/octet-stream)/.test(type))return null;
    const buffer=Buffer.from(await response.arrayBuffer());
    if(buffer.length>PDF_MAX_BYTES)return null;
    const text=await parsePdfText(buffer,{signal:combined,python});
    if(!text)return null;
    return {text,url:response.url||url};
  }catch{return null;}
}
