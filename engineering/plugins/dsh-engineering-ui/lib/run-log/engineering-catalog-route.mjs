/**
 * engineering-catalog-route.mjs — GET /dsh-engineering-ui/engineering-plugins
 * ==========================================================================
 * 「工程模型插件」面板的数据源：把目录条目与磁盘上的**真实安装状态**
 * 合成一份可下发的 JSON。
 *
 * 为什么状态要在宿主侧算，而不是浏览器自己 fetch 一堆路径：
 *   ① 浏览器拿不到文件系统，只能靠"猜"——猜错就会把"没装"说成"已启用"，
 *      这正是历史上最容易误导人的那种错；
 *   ② 包版本必须从 package.json 读，硬编码在界面里一定会和实际跑的那份脱节；
 *   ③ 本路由是**只读**的，因此不进 SENSITIVE_ROUTES（与 /monitor-log 同款理由：
 *      面板一打开就要数据，若加本机令牌则环境里通常没配 → 一进页面就 403）。
 *
 * ⚠️ 本模块【刻意不 import 任何本地文件】（目录数据由调用方注入）。
 *   原因：本仓库的多份宿主测试会把 lib/index.js 的 import 整行剥掉再丢进 vm /
 *   data: URL 求值，而它们的相对路径内联器只认 './x.js' 与 './x.mjs'，
 *   不认 '../x.mjs'。留一条 '../' 就会让那一整批用例在加载阶段就
 *   ERR_UNSUPPORTED_RESOLVE_REQUEST —— 那是"跑到哪行崩哪行"的老坑。
 *   所以这里只做 I/O 与形状，数据从 deps.catalog 进来。
 *
 * 降级（永不假装成功）：
 *   任何异常都返回 200 + { ok:false, code, error, hint }，
 *   面板据此显示"目录不可用"，而不是渲染一张空表假装"没有插件"。
 */

/**
 * @param {object} deps
 * @param {object} deps.fs      node:fs
 * @param {object} deps.path    node:path
 * @param {object} deps.catalog { CATALOG, STAGES, resolveCatalog, summarize }
 * @param {() => (string|null)} deps.packageRoot 本插件包根（lib/ 的上一级）
 * @param {() => (string|null)} deps.dshHome
 * @param {() => (string|null)} deps.profileDir  当前 profile 目录
 * @param {(res:any, status:number, body:any)=>void} deps.send
 * @param {Function} [deps.resolve] 可注入的解析器（默认 catalog.resolveCatalog）
 * @returns {(req:any, res:any)=>Promise<void>}
 */
export function createEngineeringCatalogHandler({ fs, path, catalog, packageRoot, dshHome, profileDir, send, resolve }) {
  const data = catalog || {};
  // resolve 是可注入的接缝（默认就是 resolveCatalog）。留这个口子只有一个原因：
  //   "解析整体炸了"这条降级分支必须能被测到 —— 否则它永远只在生产事故里跑，
  //   而那时没人确认过它到底吐的是 ok:false 还是一张空表。
  const resolveRows = typeof resolve === 'function' ? resolve : data.resolveCatalog;
  const safe = (fn, fallback) => {
    try { return fn(); } catch (e) { return fallback; }
  };
  return async function engineeringCatalogHandler(req, res) {
    if (req.method !== 'GET') {
      try { res.setHeader('allow', 'GET'); } catch (e) {}
      return send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'GET only' });
    }
    try {
      res.setHeader('cross-origin-resource-policy', 'same-origin');
      res.setHeader('x-content-type-options', 'nosniff');
    } catch (e) {}
    try {
      if (typeof resolveRows !== 'function') throw new Error('catalog.resolveCatalog 未注入');
      const rows = resolveRows({
        fs,
        path,
        packageRoot: safe(packageRoot, null),
        dshHome: safe(dshHome, null),
        profileDir: safe(profileDir, null),
      });
      return send(res, 200, {
        ok: true,
        // 面板要能在"目录里写错了路径"时自己说出来，而不是显示成"未安装"。
        generatedAt: new Date().toISOString(),
        stages: Array.isArray(data.STAGES) ? data.STAGES : [],
        summary: typeof data.summarize === 'function' ? data.summarize(rows) : null,
        entries: rows,
      });
    } catch (error) {
      return send(res, 200, {
        ok: false,
        code: 'CATALOG_UNAVAILABLE',
        error: String((error && error.message) || error),
        hint: '工程插件目录读取失败：多为包根/DSH_HOME 解析异常，可先看宿主日志。',
      });
    }
  };
}
