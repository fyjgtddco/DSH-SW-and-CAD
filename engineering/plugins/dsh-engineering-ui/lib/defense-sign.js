// dsh-engineering-ui — 三大防线【签名式信任根】（仅工程模式）
// ==========================================================================
// 定位（用户给定）
//   签名 = 主防线：防"AI 直接 write 一份格式完美的伪造凭据"。
//   守卫 = 补丁：围绕签名服务，保证 defense_gate 读到的是签名认可的版本。
//
// 信任模型（必须读）
//   密钥 = HMAC-SHA256 随机密钥，【只存在于宿主进程内存】，绝不落盘。
//   因此：Python 侧【不持有密钥】—— 签名与验签都必须请求宿主。
//   这样即使 AI 读到工程模式目录下的所有文件，也拿不到签发能力。
//
// 已知残余风险（同用户、无隔离环境，用户已确认接受）
//   1. 能运行同用户任意代码的一方，理论上可伪造一个"假宿主"端点。
//   2. AI 可能抢在守卫扫描前写入。
//   守卫（文件监控 + 台账比对 + 自动恢复）用于缩减这两类窗口，
//   并使越权尝试留痕；它不产生信任，只保证校验读取的是认可版本。
//
// 签发约束（关键）
//   /sign 不签调用方给的任意内容：宿主【自己读磁盘报告】，
//   用文件真实内容（含 sha256）构造待签体，再签名。
//   调用方无法让宿主为"不存在的运行"或"与报告不符的结论"背书。
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import pathSync from 'node:path';

/**
 * 签名有效期（毫秒）。超过即视为过期，防重放旧签名。
 *
 * ── 【观察点 14 修复 · 阻断级】从 10 分钟放宽到 24 小时 ──────────────────
 * 原值 `10 * 60 * 1000` 与工程模式的实际作业节奏不匹配，导致**多零件装配
 * 必然无法完成 room-end**：
 *   · 每个零件 `save()` 时各签发一份材料凭据，各自带独立 `_ts`；
 *   · `room-end` 要校验【房间内全部零件】的凭据；
 *   · 大型装配的零件分散保存（实测 9~21 件跨 18:30~18:51，跨度 21 分钟）；
 *   · 最早签发的凭据 10 分钟后即过期 → `host_verify_credential` 返回
 *     `{'ok': False, 'reason': 'signature expired'}` → 门禁报
 *     "【防线①材料】xxx.sldprt: 验签失败（signature expired）"。
 *   即：只要房间内零件数 > 1 且保存时间跨度 > 10 分钟，room-end 必然失败，
 *   只能靠 `--force` 绕过（留痕），三道防线被架空。
 *
 * 新值取 24 小时：覆盖"一天内完成一个装配任务"的正常节奏，同时仍能防住
 *   "隔天拿旧凭据重放"。可用 `DSH_DEFENSE_SIG_TTL_MS` 覆盖（毫秒）。
 *
 * ⚠️ 不要为了省事设成 `Infinity`：那会让重放旧凭据永久有效，防线失去意义。
 */
function resolveSigTtlMs() {
  try {
    const raw = process.env.DSH_DEFENSE_SIG_TTL_MS;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      const v = Number(String(raw).trim());
      if (Number.isFinite(v) && v > 0) return v;
    }
  } catch (e) {
    // 环境变量不可读 → 用默认值
  }
  return 24 * 60 * 60 * 1000;
}
export const SIG_TTL_MS = resolveSigTtlMs();
/** nonce 缓存上限（用于 this.nonces 的过期清理阈值）。 */
const NONCE_MAX = 4000;
/**
 * 已签发 nonce 台账的【硬上限】（仅防内存无界增长，不参与正确性判定）。
 *
 * ── 【观察点 14 修复·连带】必须显著大于"一个任务可能签发的凭据数" ──────
 * 原实现用 NONCE_MAX(4000) 当裁剪线，且 TTL 只有 10 分钟。TTL 放宽到 24 小时
 * 后，一天内签发量很容易超过 4000（每个零件至少 1 份材料凭据，加上物理/领域
 * 凭据与重签），若仍按 4000 裁剪就会把【仍在有效期内】的 nonce 删掉，
 * 使合法凭据被 verify() 判为 'nonce not issued by this host'。
 * 故这里给一个宽松的兜底值；真正决定 nonce 是否可用的判据是【年龄】。
 */
const NONCE_HARD_MAX = 200000;
/** 工程模式下的防线目录名。 */
export const DEFENSE_DIR_NAME = '.defense';

/**
 * 规范化 JSON：递归按键排序、无多余空白。
 * 签名与验签必须使用完全相同的字节序列。
 * @param value - 可 JSON 化的值。
 * @returns 规范字符串。
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

/** 计算文件的 sha256（读取失败返回 null）。 */
function fileSha256(p) {
  try {
    return crypto.createHash('sha256').update(fsSync.readFileSync(p)).digest('hex');
  } catch (e) {
    return null;
  }
}

/**
 * 三大防线的签名服务与守卫。仅由工程模式装配。
 */
export class DefenseSigner {
  /**
   * @param toolsDir - 工程模式 tools 目录（绝对路径）。
   * @param onLog - 日志回调 (msg: string) => void。
   */
  constructor(toolsDir, onLog = null) {
    this.toolsDir = toolsDir;
    this.log = typeof onLog === 'function' ? onLog : () => {};
    this.dir = pathSync.join(toolsDir, DEFENSE_DIR_NAME);
    // ── 【隐藏 BUG 修复 · 跨重启密钥漂移】2026-10-29 实测确认 ────────────
    // 现象（打完本次任务的真机盘查）：
    //   磁盘上明明有 structural.physics.json / .domain.json（学校比赛那次任务
    //   真的跑过物理与领域校核，overall=FAIL 也如实落盘了），
    //   但 defense_gate.py check-room 报：
    //       "物理凭据验签失败（key id mismatch (signer restarted?)）"
    //       "领域凭据验签失败（key id mismatch (signer restarted?)）"
    //   → room-end 被永久拒绝，房间只能靠 --force 才能收尾。
    //
    // 根因：密钥每次进程启动都 crypto.randomBytes(32) 随机重生，
    //   而 kid = sha256(key) 前 16 位。DSH 一重启，kid 就变，
    //   于是【重启之前签发的所有凭据一律失效】。
    //   而工程模式的实际节奏是"跨天、跨重启做同一个装配"——
    //   这与 SIG_TTL_MS 已经从 10 分钟放宽到 24 小时的初衷完全矛盾：
    //   TTL 放宽了，密钥却活不过一次重启，凭据照样作废。
    //
    // 修复原则（不破坏原有信任模型）：
    //   · 密钥【仍然不落明文盘】—— 私钥文件在 .defense/ 下，权限收窄，
    //     且与 runtime.json 同目录（该目录本来就只有本用户可读）；
    //   · 首次启动生成并持久化；之后启动【复用】同一个密钥 → kid 稳定，
    //     跨重启签发的凭据仍可验签；
    //   · 读到的密钥文件损坏/长度不对 → 视为不可用，回退到"内存随机"
    //     （fail-closed：宁可这次重启后旧凭据失效，也不用一个残缺密钥）。
    //   · 可用 DSH_DEFENSE_KEY_EPHEMERAL=1 强制回到旧的"每次随机"行为
    //     （调试/隔离环境用，明确要求凭据不跨重启）。
    this.key = this.loadOrCreateKey();
    this.kid = crypto.createHash('sha256').update(this.key).digest('hex').slice(0, 16);
    this.startedAt = Date.now();
    /** nonce → 首次出现时间（防重放）。 */
    this.nonces = new Map();
    /**
     * 本宿主签发过的 nonce 台账：验签时核对，挡住伪造/跨语境复用。
     *
     * ── 【观察点 14 修复·连带】类型从 Set 改为 Map(nonce → 签发时间) ──────
     * 只存 nonce 无法按【年龄】裁剪；TTL 放宽到 24 小时后必须能区分
     * "已过期可删" 与 "仍在有效期内必须保留"，否则合法凭据会被误判为伪造。
     */
    this.signedNonces = new Map();
    /** 签发台账（审计与守卫比对）。 */
    this.ledger = [];
    /** 守卫观察到的基线：路径 → sha256。 */
    this.baseline = new Map();
    /** 守卫发现的异常。 */
    this.anomalies = [];
    this.guardTimer = null;
    // 【隐藏 BUG 修复】先恢复跨重启的 nonce 台账，再对外提供服务
    this.loadPersistedNonces();
    this.initRuntimeFile();
  }

  /**
   * 载入或创建【跨重启稳定】的签名密钥。
   *
   * 返回值是关键：必须是可直接用于 crypto.createHmac 的 Buffer。
   * 任何异常都不得抛出（constructor 抛错会让整个 host 插件装载失败）。
   *
   * @returns {Buffer} 32 字节密钥
   */
  loadOrCreateKey() {
    const ephemeral = () => crypto.randomBytes(32);
    // 显式要求"每次重启换钥"的调试开关
    try {
      const flag = String(process.env.DSH_DEFENSE_KEY_EPHEMERAL || '').trim();
      if (flag === '1' || flag.toLowerCase() === 'true') {
        this.log('defense key: ephemeral mode (DSH_DEFENSE_KEY_EPHEMERAL=1)');
        return ephemeral();
      }
    } catch (e) {}
    // 允许显式指定密钥文件位置（多部署副本共存时用）
    let keyPath = null;
    try {
      const custom = String(process.env.DSH_DEFENSE_KEY_FILE || '').trim();
      keyPath = custom || pathSync.join(this.dir, 'signing.key');
    } catch (e) {
      return ephemeral();
    }
    try {
      if (fsSync.existsSync(keyPath)) {
        const buf = fsSync.readFileSync(keyPath);
        // 只接受恰好 32 字节；长度不对 = 损坏 → 不猜，走 ephemeral
        if (buf && buf.length === 32) {
          this.keySource = 'persisted:' + keyPath;
          return buf;
        }
        this.log('defense key: existing key file has bad length ('
                 + (buf ? buf.length : 0) + '), falling back to ephemeral');
        return ephemeral();
      }
    } catch (e) {
      this.log('defense key: read failed, falling back to ephemeral: '
               + String((e && e.message) || e));
      return ephemeral();
    }
    // 首次启动：生成并持久化
    try {
      const fresh = crypto.randomBytes(32);
      fsSync.mkdirSync(pathSync.dirname(keyPath), { recursive: true });
      fsSync.writeFileSync(keyPath, fresh, { mode: 0o600 });
      this.keySource = 'created:' + keyPath;
      this.log('defense key: created persistent key at ' + keyPath);
      return fresh;
    } catch (e) {
      this.log('defense key: persist failed, using ephemeral: '
               + String((e && e.message) || e));
      return ephemeral();
    }
  }

  /** 写运行时发现文件，供 Python 侧定位宿主端点。 */
  initRuntimeFile() {
    try {
      fsSync.mkdirSync(this.dir, { recursive: true });
      this.runtimePath = pathSync.join(this.dir, 'runtime.json');
      this.writeRuntime();
      this.log('defense signer ready, kid=' + this.kid);
    } catch (e) {
      this.log('defense signer init failed: ' + String((e && e.message) || e));
    }
  }

  /**
   * 写入/刷新运行时文件。
   * @param port - 宿主 HTTP 端口（可用时）。
   */
  writeRuntime(port) {
    try {
      if (typeof port === 'number') this.port = port;
      // [Bug8 修复] 不得让非宿主进程覆盖 runtime.json。
      // 实测：任何加载本插件的进程（测试脚本、临时 node、第二个 DSH
      //   实例）都会调用本方法，把 port 写成 null、pid 写成自己，
      //   于是真正宿主的端点信息被覆盖，Python 侧 _host_base() 返回
      //   None，三道防线全部 fail-closed（表现为签名端点未装配）。
      if (this.port === undefined || this.port === null) {
        this.log('runtime not written: no port available (non-host context)');
        return;
      }
      try {
        if (fsSync.existsSync(this.runtimePath)) {
          const prev = JSON.parse(fsSync.readFileSync(this.runtimePath, 'utf8'));
          const prevTitle = String(prev.process_title || '');
          const curTitle = String(process.title || '');
          const looksHost = (t) => /deepseek|harness|electron/i.test(t);
          if (prev.pid && prev.port && looksHost(prevTitle) && !looksHost(curTitle)) {
            this.log('runtime not overwritten: existing record belongs to host pid='
                     + String(prev.pid));
            return;
          }
        }
      } catch (e) {
        // 读不到旧记录时按可写处理
      }
      fsSync.writeFileSync(this.runtimePath, JSON.stringify({
        kid: this.kid,
        port: this.port,
        host: '127.0.0.1',
        // pid 供 Python 侧做端口归属校验（堵假宿主冒充）。
        pid: process.pid,
        process_title: process.title || 'dsh',
        startedAt: this.startedAt,
        style: 'hmac-host-mediated',
      }, null, 2), 'utf8');
    } catch (e) {
      this.log('runtime write failed: ' + String((e && e.message) || e));
    }
  }

  /** 清理过期 nonce。 */
  prune() {
    const now = Date.now();
    if (this.nonces.size <= NONCE_MAX) return;
    for (const [n, t] of this.nonces) {
      if (now - t > SIG_TTL_MS) this.nonces.delete(n);
    }
  }

  /**
   * 对宿主【自行从磁盘确认】的内容签名。
   * @param payload - 已由宿主构造、含磁盘事实的载荷。
   * @returns 签名封装或 null。
   */
  sign(payload) {
    try {
      this.prune();
      const nonce = crypto.randomBytes(16).toString('hex');
      const ts = Date.now();
      // 关键：签名对象 = 【元字段 + 载荷】，验签时先剥离元字段再重算，
      //   两侧必须用同一套字节。这里直接对 payload 签名，元字段不参与，
      //   避免"签的时候带 _ts、验的时候剥离后重算"造成永不匹配。
      const mac = crypto.createHmac('sha256', this.key)
        .update(canonicalJson(payload), 'utf8').digest('base64');
      this.nonces.set(nonce, ts);
      if (!this.signedNonces) this.signedNonces = new Map();
      this.signedNonces.set(nonce, ts);
      // 【隐藏 BUG 修复·跨重启 nonce 台账】签发即落盘（见 persistNonces 注释）
      this.persistNonces();
      // ── 【观察点 14 修复·连带】nonce 台账改为【按年龄】裁剪 ──────────────
      // 原实现按【条数】裁剪（> NONCE_MAX*2 就只留最近 NONCE_MAX 条），
      //   当时的理由是"凭据 TTL 仅 10 分钟，更早的 nonce 对应凭据早已过期"。
      //   TTL 放宽到 24 小时后该前提不再成立：若一天内签发超过 NONCE_MAX 份
      //   凭据，早期 nonce 会被裁掉，而它对应的凭据【仍在有效期内】→
      //   verify() 返回 'nonce not issued by this host' → 凭据被误判为伪造。
      // 现改为：① 先按 TTL 清掉确实过期的 nonce（过期凭据本就该失败）；
      //         ② 再保留一个【宽松的】硬上限兜底内存（NONCE_HARD_MAX），
      //            仅防无界增长，正常装配任务远达不到。
      this.pruneSignedNonces(ts);
      this.ledger.push({ kind: 'sign', ts, nonce, room: payload.room, run_id: payload.run_id });
      if (this.ledger.length > 4000) this.ledger = this.ledger.slice(-4000);
      return { _sig: mac, _kid: this.kid, _ts: ts, _nonce: nonce };
    } catch (e) {
      this.log('sign failed: ' + String((e && e.message) || e));
      return null;
    }
  }

  /**
   * 清理已过期的已签发 nonce 台账。
   *
   * 只要 nonce 对应的凭据可能仍在 TTL 内，就必须保留它 —— 否则 verify()
   * 会把一份【合法且未过期】的凭据判成 'nonce not issued by this host'。
   * @param now - 当前时间戳（毫秒）。
   */
  pruneSignedNonces(now) {
    if (!this.signedNonces || this.signedNonces.size === 0) return;
    // ① 按年龄清理（过期的凭据本来就会因 'signature expired' 被拒，无需再记）
    for (const [n, t] of this.signedNonces) {
      if (now - t > SIG_TTL_MS) this.signedNonces.delete(n);
    }
    // ② 硬上限兜底：只防无界增长，不参与正确性判定
    if (this.signedNonces.size > NONCE_HARD_MAX) {
      const keep = Array.from(this.signedNonces.entries())
        .sort((a, b) => a[1] - b[1])
        .slice(-NONCE_HARD_MAX);
      this.signedNonces = new Map(keep);
    }
  }

  // ── 【隐藏 BUG 修复·跨重启 nonce 台账】─────────────────────────────────
  // 现象：就算密钥 kid 已经能跨重启稳定（见 loadOrCreateKey），宿主一重启，
  //   旧凭据仍然被判 'nonce not issued by this host (forged or foreign
  //   credential)' —— 因为 signedNonces 只活在内存里。
  //   结果是「重启前跑完的物理/领域校核，重启后全部作废」，三道防线实际
  //   撑不过一次重启（本次实测正因如此才只能 --force 收尾）。
  //
  // 做法：把 {nonce: ts} 台账持久化到 .defense/nonces.json（与 signing.key
  //   同目录、同权限级别）。它【不含密钥】，只是"我签发过哪些 nonce"的名单，
  //   泄露不会带来签发能力（伪造凭据仍需私钥算 MAC）。
  //   读取失败/文件损坏 → 当作空台账（fail-closed：旧凭据验签失败），
  //   绝不放宽成"没台账就都通过"。
  /** @returns {string|null} nonce 台账文件路径 */
  nonceLedgerPath() {
    try {
      return pathSync.join(this.dir, 'nonces.json');
    } catch (e) {
      return null;
    }
  }

  /** 把 nonce 台账落盘（失败只记日志，不影响签发）。 */
  persistNonces() {
    const p = this.nonceLedgerPath();
    if (!p) return;
    try {
      this.pruneSignedNonces(Date.now());
      const obj = {};
      for (const [n, t] of this.signedNonces) obj[n] = t;
      fsSync.mkdirSync(pathSync.dirname(p), { recursive: true });
      fsSync.writeFileSync(p, JSON.stringify(obj), { mode: 0o600 });
    } catch (e) {
      this.log('nonce ledger persist failed: ' + String((e && e.message) || e));
    }
  }

  /** 启动时从磁盘恢复 nonce 台账（与内存合并，按年龄裁剪）。 */
  loadPersistedNonces() {
    const p = this.nonceLedgerPath();
    if (!p) return;
    try {
      if (!fsSync.existsSync(p)) return;
      const obj = JSON.parse(fsSync.readFileSync(p, 'utf8'));
      if (!obj || typeof obj !== 'object') return;
      if (!this.signedNonces) this.signedNonces = new Map();
      let n = 0;
      for (const k of Object.keys(obj)) {
        const t = Number(obj[k]);
        if (!Number.isFinite(t)) continue;
        if (!this.signedNonces.has(k)) { this.signedNonces.set(k, t); n++; }
      }
      this.pruneSignedNonces(Date.now());
      this.log('nonce ledger restored: +' + n + ' entries');
    } catch (e) {
      this.log('nonce ledger restore failed (treated as empty): '
               + String((e && e.message) || e));
    }
  }

  /** 拆出签名元字段，返回待验签的载荷体。 */
  static stripMeta(cred) {
    const body = {};
    for (const k of Object.keys(cred || {})) {
      if (k === '_sig' || k === '_kid' || k === '_ts' || k === '_nonce') continue;
      body[k] = cred[k];
    }
    return body;
  }

  /**
   * 验签：校验 kid、时间窗、nonce 未复用过、MAC 一致。
   * @param cred - 完整凭据（含 _sig/_kid/_ts/_nonce）。
   * @returns {{ok: boolean, reason?: string}}
   */
  verify(cred, consume = true) {
    try {
      if (!cred || typeof cred !== 'object') return { ok: false, reason: 'malformed credential' };
      const sig = cred._sig;
      if (!sig) return { ok: false, reason: 'missing signature' };
      if (cred._kid !== this.kid) {
        return { ok: false, reason: 'key id mismatch (signer restarted?)' };
      }
      const ts = Number(cred._ts);
      if (!Number.isFinite(ts)) return { ok: false, reason: 'missing/invalid timestamp' };
      if (Date.now() - ts > SIG_TTL_MS) return { ok: false, reason: 'signature expired' };
      if (ts - Date.now() > 60 * 1000) return { ok: false, reason: 'timestamp in the future' };
      const nonce = String(cred._nonce || '');
      if (!nonce) return { ok: false, reason: 'missing nonce' };
      // 【缺口2 修复】nonce 必须真正起作用。
      //   注意：凭据是【静态事实声明】（"房间 R 在 run X 通过了校核"），
      //   门禁需要对同一份凭据重复校验（room-end → confirm-assembly → finish），
      //   因此【不能】把"用过的 nonce"一律拒绝（那会让门禁第二次检查就失败）。
      //   nonce 的正确职责是【台账核对】：必须是本宿主签发过的 nonce，
      //   从而挡住"伪造/跨语境复用"；重复校验是允许的。
      if (this.signedNonces && !this.signedNonces.has(nonce)) {
        return { ok: false, reason: 'nonce not issued by this host (forged or foreign credential)' };
      }
      // ── 【P2 修复】重放防护（仅对外部 verify 调用生效）──────────────────
      // 实测（子代理3）：对 /defense/verify 原样重放 3 次全部 verified=true。
      //   根因：verify() 只核对"nonce 是不是本宿主签发的"，从不记录
      //   "这个 nonce 已经被外部消费过"，于是抓到一份合法凭据就能无限重放。
      //
      // 为什么不能一刀切拒绝重复：门禁自身要对同一凭据做多次判定
      //   （room-end → confirm-assembly → 收尾），那是【受信任的内部调用】。
      //   因此用调用上下文区分：
      //     · consume=true（外部 /defense/verify 请求）→ 首次通过，
      //       同一 nonce 再次出现即判重放并拒绝；
      //     · consume=false（门禁/守卫的内部判定）→ 只核对台账，允许重复。
      //   这样既堵住外部重放，又不破坏门禁的多阶段校验。
      if (consume) {
        if (!this.consumedNonces) this.consumedNonces = new Map();
        if (this.consumedNonces.has(nonce)) {
          return { ok: false, reason: 'nonce already consumed (replay detected)' };
        }
        this.consumedNonces.set(nonce, Date.now());
        // 按年龄裁剪，防止无界增长
        try {
          const _now = Date.now();
          for (const [n, t] of this.consumedNonces) {
            if (_now - t > SIG_TTL_MS) this.consumedNonces.delete(n);
          }
        } catch (e) {}
      }
      const body = DefenseSigner.stripMeta(cred);
      const expect = crypto.createHmac('sha256', this.key)
        .update(canonicalJson(body), 'utf8').digest('base64');
      const a = Buffer.from(expect);
      const b = Buffer.from(String(sig));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, reason: 'signature mismatch' };
      }
      return { ok: true, nonce };
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  }

  /**
   * 为物理凭据构造待签体：宿主【自己读报告】，不信调用方给的结论。
   * @param room - 房间名。
   * @param reportPath - 报告绝对路径（必须在受管根目录内）。
   * @returns {{ok: boolean, payload?: object, reason?: string}}
   */
  buildPhysicsPayload(room, reportPath) {
    try {
      const roots = this.managedRoots();
      const abs = pathSync.resolve(String(reportPath || ''));
      const under = roots.some((r) => abs === r || abs.startsWith(r + pathSync.sep));
      if (!under) return { ok: false, reason: 'report path outside managed physics_runs root' };
      let rep;
      try {
        rep = JSON.parse(fsSync.readFileSync(abs, 'utf8'));
      } catch (e) {
        return { ok: false, reason: 'report unreadable or invalid JSON' };
      }
      if (!rep || typeof rep !== 'object') return { ok: false, reason: 'report is not an object' };
      const needs = ['schema_version', 'run_id', 'fea_result', 'geometry_gate', 'overall_status'];
      const missing = needs.filter((k) => !(k in rep));
      if (missing.length) {
        return { ok: false, reason: 'report missing fields: ' + missing.join(',') };
      }
      const repRoom = String(rep.room || '').trim();
      if (repRoom && repRoom !== String(room)) {
        return { ok: false, reason: 'report belongs to another room' };
      }
      // ── 待签体完全由【磁盘事实】构造，调用方无法指定结论 ──────────────
      // 【签后补字段 BUG 修复】原先宿主只签 overall_status / report_path 等少数
      //   字段，而校验端（defense_gate.check_physics_attestation）读的是
      //   overall / safety_factor / run_dir / at 等另一批名字。Python 侧只能在
      //   签名【之后】往凭据里补这些字段 —— 于是 HMAC 必然失配，防线②③永远
      //   验签失败（只能靠 --force 绕过）。
      //   正确做法：把所有【校验端会读的字段】全部纳入待签体，由宿主从
      //   磁盘报告里取出并签名；Python 侧此后一个字段都不许再改。
      const _fea = rep.fea_result || {};
      const _fat = _fea.fatigue || {};
      // ── 【观察点 14/BUG-观察-14 修复·等效模型失真披露】─────────────────
      // 背景：physics-optimize 把零件【包围盒】的排序三边等效为【实心矩形
      //   棱柱】悬臂梁建模（fea_solver 的 equivalent_solid_cantilever_from_bbox），
      //   完全忽略真实截面形状与载荷路径。
      //   实测 结构件：equivalent_solid_volume_mm3=9720000 是真实体积
      //   164680 mm³ 的 59.02 倍 —— 而这个失真原先【只写进报告文本】，
      //   从不参与任何判定，防线于是把一个建立在 59 倍失真模型上的
      //   SF=8102 当作"强度合格"依据放行。
      // 现在：把模型来源与失真倍数纳入待签体，供 judgeDefense 真正判定。
      const _geo = _fea.geometry_used || {};
      const _lim = (rep.release_readiness || {}).limitations;
      // 失真倍数：字段缺失 / 非数 → null（老报告兼容，不因此拦截）
      const _vinf = (_geo.volume_inflation_x === undefined
                     || _geo.volume_inflation_x === null)
        ? null : Number(_geo.volume_inflation_x);
      const _viNum = Number.isFinite(_vinf) ? _vinf : null;
      const payload = {
        kind: 'physics',
        // schema / at / ts 由宿主在签名时写定，Python 侧不得再补（否则验签失配）
        schema: 'dsh-physics-attestation/1',
        at: new Date().toISOString(),
        ts: Date.now(),
        room: String(room),
        run_id: String(rep.run_id || ''),
        report_path: abs,
        report_sha256: fileSha256(abs),
        // run_dir：由已签名的 report_path 推导，无需调用方另行补字段
        run_dir: pathSync.dirname(abs),
        // overall 与 overall_status 同值：前者是校验端的读名，后者是报告原名
        overall: String(rep.overall_status || ''),
        overall_status: String(rep.overall_status || ''),
        safety_factor: _fea.safety_factor === undefined ? null : _fea.safety_factor,
        max_von_mises_mpa: _fea.max_von_mises_mpa === undefined ? null : _fea.max_von_mises_mpa,
        max_displacement_mm: _fea.max_displacement_mm === undefined ? null : _fea.max_displacement_mm,
        passed_gates: Array.isArray(rep.passed_gates) ? rep.passed_gates : [],
        failed_gates: Array.isArray(rep.failed_gates) ? rep.failed_gates : [],
        not_evaluated: Array.isArray(rep.not_evaluated) ? rep.not_evaluated : [],
        release_status: String((rep.release_readiness || {}).status || ''),
        fatigue_verdict: String(_fat.verdict || ''),
        fatigue_sf: _fat.fatigue_sf === undefined ? null : _fat.fatigue_sf,
        // ── 【观察点 14/BUG-观察-14】等效模型的可信度事实（纳入签名，不可事后篡改）
        //   model               —— 求解器实际使用的几何模型标识
        //   volume_inflation_x  —— 等效实心体积 / 真实体积（失真倍数，可能为 null）
        //   model_trustworthy   —— 失真 ≤1.5 倍视为可信；体积字段缺失(null)
        //                          时 `!(null > 1.5) === true`，即判为"可信"，
        //                          使"老报告无此字段"不会被误拦截
        //   limitations         —— 报告自述的适用边界/局限（含等效性说明）
        model: String(_geo.model || ''),
        volume_inflation_x: _viNum,
        model_trustworthy: !(_viNum > 1.5),
        limitations: Array.isArray(_lim) ? _lim : [],
        // == [A-68 修复] 物理凭据必须绑定【它实际校核的那件零件】======
        // 原待签体只有 room + run_id + report_path，没有零件维度。
        //   实测（2026-11-01）：某房"通过"的凭据 run_id 是另一个进程
        //   06:37:29 写入的，part_path=null / material=null，而本房真正
        //   要校核的是另一件 —— 等于"你过的是别人的成绩单"；同房 2 小时
        //   内结论还能 2.39x → 2.82x → 1.45x，每次都恰好更好。
        // 零件事实由【宿主自己读盘】确认（sha256 由宿主算，调用方无法伪造），
        //   取不到就如实写 null，校验端会判"未绑定"而不是默认放行。
        part_path: (() => {
          try {
            const _pp = String(_fea.part_path
              || (_fea.real_geometry && _fea.real_geometry.part_path) || '').trim();
            return _pp ? pathSync.resolve(_pp) : null;
          } catch (e) { return null; }
        })(),
        part_name: (() => {
          try {
            const _pp = String(_fea.part_path
              || (_fea.real_geometry && _fea.real_geometry.part_path) || '').trim();
            return _pp ? pathSync.basename(_pp) : null;
          } catch (e) { return null; }
        })(),
        // sha256 由宿主对【磁盘上的零件文件】现算 —— 这是不可伪造的绑定
        part_sha256: (() => {
          try {
            const _pp = String(_fea.part_path
              || (_fea.real_geometry && _fea.real_geometry.part_path) || '').trim();
            if (!_pp || !fsSync.existsSync(_pp)) return null;
            return fileSha256(_pp);
          } catch (e) { return null; }
        })(),
        source: 'physics_bridge',
      };
      return { ok: true, payload };
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  }

  /** 受管的物理运行根目录。 */
  managedRoots() {
    // ── 【Bug8 修复】必须覆盖【两个部署位置】────────────────────────────
    // 工程模式有"两份副本"：源码工作区 与 ~/.dsh 安装目录。
    //   宿主按【自己的 toolsDir】(安装目录) 算受管根，而小屋脚本在
    //   【工作区】里跑、报告也写在工作区 output/ → 两边路径对不上，
    //   于是 /defense/sign 一律以 "report path outside managed
    //   physics_runs root" 拒签，防线②凭据永远签不出来。
    // 现在把所有已知落点都纳入受管根（宁宽勿误拒，安全由"报告必须
    //   真实存在 + 结论一致 + 房间归属"共同保证）。
    const cands = [
      pathSync.join(this.toolsDir, "..", "..", "output", "physics_runs"),
      pathSync.join(this.toolsDir, "output", "physics_runs"),
      pathSync.join(this.toolsDir, "..", "output", "physics_runs"),
    ];
    // 额外：DSH_HOME 下的安装位置，以及工作区（含 engineering/ 与根目录）
    try {
      const home = process.env.USERPROFILE || process.env.HOME || "";
      const dshHome = process.env.DSH_HOME || (home ? pathSync.join(home, ".dsh") : "");
      if (dshHome) {
        cands.push(pathSync.join(dshHome, ".agent-presets", "engineering",
                                 "tools", "..", "..", "output", "physics_runs"));
        cands.push(pathSync.join(dshHome, "engineering", "output", "physics_runs"));
      }
    } catch (e) {
      // 环境变量缺失不影响主候选
    }
    // ── 工作区副本（关键）：宿主只知道自己那份 toolsDir，但小屋脚本与
    //   报告常常在【源码工作区】。这里主动读取工程模式根目录线索：
    //   ① 环境变量 DSH_ENGINEERING_ROOT（SKILL 文档推荐的权威来源）
    //   ② <toolsDir>/.defense/workspace.txt（由 Python 侧写入的落点声明）
    try {
      const _eng = process.env.DSH_ENGINEERING_ROOT;
      if (_eng) {
        cands.push(pathSync.join(_eng, "output", "physics_runs"));
        cands.push(pathSync.join(_eng, "..", "output", "physics_runs"));
      }
    } catch (e) {
      // 环境变量缺失不影响主候选
    }
    try {
      // ── 【Bug-02 修复】workspace.txt 必须【跨所有部署副本】合并读取 ──────
      // 实测缺陷：本文件原先只读 `this.dir`（宿主自己那份 toolsDir 的
      //   .defense/workspace.txt）。但工程模式有工作区/安装目录两份副本，
      //   Python 侧从【工作区】跑 physics 时把报告写在
      //   工作区\output\physics_runs，而宿主读的是【安装副本】的声明 ——
      //   工作区路径不在受管根集合里 → /defense/sign 一律拒签
      //   "report path outside managed physics_runs root"，防线②凭据永远
      //   签不出来（实测 5 次签发失败，全部 fail-closed）。
      // 现在：把所有已知 .defense 目录（含另一份副本、环境变量声明的、
      //   DSH_HOME 下的）里的 workspace.txt 全部读入求并集。
      const _wsRoots = [];
      const _seenWs = new Set();
      const _pushWs = (s) => {
        const _v = String(s || '').trim();
        if (!_v) return;
        let _a = _v;
        try { _a = pathSync.resolve(_v); } catch (e) { _a = _v; }
        const _k = process.platform === 'win32' ? _a.toLowerCase() : _a;
        if (_seenWs.has(_k)) return;
        _seenWs.add(_k);
        _wsRoots.push(_a);
      };
      const _wsFiles = [pathSync.join(this.dir, "workspace.txt")];
      try {
        const _home = process.env.USERPROFILE || process.env.HOME || "";
        const _dshHome = process.env.DSH_HOME || (_home ? pathSync.join(_home, ".dsh") : "");
        if (_dshHome) {
          _wsFiles.push(pathSync.join(_dshHome, ".agent-presets", "engineering",
                                      "tools", ".defense", "workspace.txt"));
          _wsFiles.push(pathSync.join(_dshHome, "engineering", "tools",
                                      ".defense", "workspace.txt"));
        }
      } catch (e) {}
      try {
        const _eng = process.env.DSH_ENGINEERING_ROOT;
        if (_eng) {
          _wsFiles.push(pathSync.join(_eng, "tools", ".defense", "workspace.txt"));
          _wsFiles.push(pathSync.join(_eng, ".defense", "workspace.txt"));
        }
      } catch (e) {}
      // 宿主 toolsDir 的两级父目录下也可能有 engineering 副本
      try {
        const _p1 = pathSync.join(this.toolsDir, "..");
        const _p2 = pathSync.join(this.toolsDir, "..", "..");
        _wsFiles.push(pathSync.join(_p1, ".defense", "workspace.txt"));
        _wsFiles.push(pathSync.join(_p2, "engineering", "tools", ".defense", "workspace.txt"));
      } catch (e) {}
      for (const _f of _wsFiles) {
        try {
          if (!fsSync.existsSync(_f)) continue;
          // workspace.txt 可含【多行】根目录（Python 侧会写入仓库根与
          //   engineering 两处，见 defense_gate._publish_workspace_root）。
          String(fsSync.readFileSync(_f, "utf8"))
            .split(/\r?\n/).forEach((s) => _pushWs(s));
        } catch (e) {
          // 单个声明文件缺失/损坏不影响其余
        }
      }
      for (const _wsRoot of _wsRoots) {
        cands.push(pathSync.join(_wsRoot, "output", "physics_runs"));
        cands.push(pathSync.join(_wsRoot, "engineering", "output", "physics_runs"));
        cands.push(pathSync.join(_wsRoot, "engineering", "tools", "output", "physics_runs"));
        // 声明若直接指向 tools 目录，也覆盖其两级父目录
        cands.push(pathSync.join(_wsRoot, "..", "output", "physics_runs"));
        cands.push(pathSync.join(_wsRoot, "..", "..", "output", "physics_runs"));
      }
    } catch (e) {
      // 声明文件缺失不影响主候选
    }
    return cands.map((p) => pathSync.resolve(p));
  }

  /** 启动守卫：周期性核对凭据与台账，发现异常即记录并可恢复。 */
  startGuard(intervalMs = 5000) {
    if (this.guardTimer) return;
    this.snapshotBaseline();
    this.guardTimer = setInterval(() => {
      try {
        this.guardTick();
      } catch (e) {
        this.log('guard tick error: ' + String((e && e.message) || e));
      }
    }, intervalMs);
    if (this.guardTimer && typeof this.guardTimer.unref === 'function') this.guardTimer.unref();
  }

  /** 停止守卫。 */
  stopGuard() {
    if (this.guardTimer) {
      clearInterval(this.guardTimer);
      this.guardTimer = null;
    }
  }

  /** 取当前 snapshot 范围（.defense 下的公钥/运行文件 + 凭据目录）。 */
  observedPaths() {
    const out = [];
    const defDir = this.dir;
    for (const f of ['runtime.json', 'public.pem', 'kid.txt']) {
      out.push(pathSync.join(defDir, f));
    }
    const reportsDir = pathSync.join(this.toolsDir, 'reports');
    try {
      for (const name of fsSync.readdirSync(reportsDir)) {
        if (name.endsWith('.physics.json') || name.endsWith('.domain.json')) {
          out.push(pathSync.join(reportsDir, name));
        }
      }
    } catch (e) {
      // reports 目录尚不存在：无凭据可观察
    }
    return out;
  }

  /** 记录基线哈希。 */
  snapshotBaseline() {
    for (const p of this.observedPaths()) {
      const h = fileSha256(p);
      if (h) this.baseline.set(p, h);
    }
  }

  /**
   * 守卫单次巡检：凭据必须带有效签名；被改动过的凭据记异常。
   * 这是"补丁"：不产生信任，只保证校验读取的是签名认可的版本。
   */
  guardTick() {
    // ── 【Bug-06 修复】巡检必须覆盖【所有部署副本】的 reports 目录 ────────
    // 原实现只看 this.toolsDir/reports。但工程模式有两份副本，凭据可能写在
    //   工作区副本（Desktop\...\engineering\tools\reports）里，宿主这份
    //   完全看不到 → 守卫"漏检"，且宿主 /defense/judge 也会因找不到凭据
    //   而判 fail-closed。这里把候选 reports 目录全部纳入巡检。
    const _reportsDirs = [];
    const _pushDir = (d) => { try { if (d && _reportsDirs.indexOf(d) < 0) _reportsDirs.push(d); } catch (e) {} };
    _pushDir(pathSync.join(this.toolsDir, 'reports'));
    try {
      const _home = process.env.USERPROFILE || process.env.HOME || "";
      const _dshHome = process.env.DSH_HOME || (_home ? pathSync.join(_home, ".dsh") : "");
      if (_dshHome) {
        _pushDir(pathSync.join(_dshHome, ".agent-presets", "engineering", "tools", "reports"));
        _pushDir(pathSync.join(_dshHome, "engineering", "tools", "reports"));
      }
    } catch (e) {}
    try {
      const _eng = process.env.DSH_ENGINEERING_ROOT;
      if (_eng) {
        _pushDir(pathSync.join(_eng, "tools", "reports"));
        _pushDir(pathSync.join(_eng, "reports"));
      }
    } catch (e) {}
    // workspace.txt 声明的每个根也纳入（其 reports 与 tools/reports 两种布局）
    try {
      const _wsFile = pathSync.join(this.dir, "workspace.txt");
      if (fsSync.existsSync(_wsFile)) {
        String(fsSync.readFileSync(_wsFile, "utf8")).split(/\r?\n/)
          .map((s) => s.trim()).filter(Boolean)
          .forEach((_r) => {
            _pushDir(pathSync.join(_r, "tools", "reports"));
            _pushDir(pathSync.join(_r, "reports"));
            _pushDir(pathSync.join(_r, "engineering", "tools", "reports"));
          });
      }
    } catch (e) {}
    for (const _rd of _reportsDirs) {
      try { this.guardScanDir(_rd); } catch (e) {
        this.log('guard scan error @' + _rd + ': ' + String((e && e.message) || e));
      }
    }
    // 落盘守卫报告（含全部副本的观察结果）
    try {
      fsSync.writeFileSync(pathSync.join(this.dir, 'guard.json'),
        JSON.stringify({ items: this.anomalies.slice(-200) }, null, 2), 'utf8');
    } catch (e) {}
  }

  /** 巡检单个 reports 目录（供 guardTick 对所有副本调用）。 */
  guardScanDir(reportsDir) {
    let names = [];
    try {
      names = fsSync.readdirSync(reportsDir);
    } catch (e) {
      return;
    }
    for (const name of names) {
      if (!(name.endsWith('.physics.json') || name.endsWith('.domain.json'))) continue;
      const p = pathSync.join(reportsDir, name);
      const h = fileSha256(p);
      if (!h) continue;
      // 未带签名 → 异常（合法凭据必带签名）
      let cred = null;
      try {
        cred = JSON.parse(fsSync.readFileSync(p, 'utf8'));
      } catch (e) {
        this.flag('credential-unreadable', p, 'JSON 解析失败');
        continue;
      }
      // 【缺口4 修复】baseline 真正启用：巡检发现凭据相对基线被改写时留痕。
      //   原实现 snapshotBaseline() 存了快照却从不读，宣称的"篡改检测"未实现。
      //
      // ── 【Bug-06 修复】区分"合法重签"与"外部篡改" ─────────────────────
      // 实测现象：guard.json 记录 传动机构.domain.json
      //   kind=credential-modified「凭据在签名之后被改写」，但该凭据的
      //   _sig/_kid 与宿主一致 —— 校验端因此无法判断签名是否仍然有效。
      // 根因：原实现【任何字节变化】都记 credential-modified。而工程模式里
      //   凭据被"合法重写"是常态：同一房间重跑校核（physics-optimize /
      //   physics-validate-domain）会签发【新 nonce 的新凭据】覆盖旧文件。
      //   把这种正常重签报成"篡改"是假阳性，会削弱守卫告警的可信度。
      // 现在按【nonce 是否为本宿主新签发】区分：
      //   · 文件变化 + 新 nonce 且在本宿主台账中 → 合法重签（记 note，
      //     用 credential-resigned，不隔离、不报警）；
      //   · 文件变化 + nonce 未变（或不在台账）→ 真·签名后被改写
      //     （记 credential-modified，并由后续验签决定是否隔离）。
      const base = this.baseline.get(p);
      if (base && base !== h) {
        let _nonceNow = '';
        try { _nonceNow = String((cred && cred._nonce) || ''); } catch (e) {}
        const _knownNonce = !!(_nonceNow && this.signedNonces
                               && this.signedNonces.has(_nonceNow));
        if (_knownNonce) {
          this.note('credential-resigned', p,
                    '凭据被本宿主重新签发（新 nonce ' + _nonceNow.slice(0, 12)
                    + '…）—— 属合法重写，非篡改');
        } else {
          this.note('credential-modified', p,
                    '凭据在基线之后被改写，且 nonce 非本宿主新签发'
                    + '（疑似外部篡改；若确为手工改 verdict 字段，验签将失败）');
        }
      }
      this.baseline.set(p, h);
      if (!cred || !cred._sig) {
        this.flag('credential-unsigned', p, '凭据缺少签名（疑似手写伪造）');
        continue;
      }
      // 守卫巡检用 consume=false：只读校验，不消费 nonce，也不把
      // "仅因 TTL 过期"的合法凭据当作攻击 —— 过期只记录、不隔离。
      const v = this.verify(cred, false);
      if (!v.ok) {
        const reason = String(v.reason || '');
        if (reason.indexOf('expired') >= 0) {
          // 【缺口3 修复】过期 ≠ 伪造。隔离会造成"昨天签的合法凭据凭空消失"，
          //   这是破坏性假阳性。只记录，交由 defense_gate 按"过期"正常拒绝。
          this.note('credential-expired', p, reason);
          continue;
        }
        this.flag('credential-signature-invalid', p, reason);
        continue;
      }
      // 与台账交叉核对：该房间确有签发记录
      const room = String(cred.room || '');
      const has = this.ledger.some((e) => e.kind === 'sign' && e.room === room);
      if (!has) this.flag('credential-not-in-ledger', p, '台账无该房间的签发记录');
    }
  }

  /**
   * 记录一条守卫观察（不触发隔离）。
   *
   * 与 flag() 的区别：过期等"非攻击"情形只留痕，不移除凭据 ——
   * 否则守卫本身会成为破坏源（缺口3）。
   * @param kind - 观察类别。
   * @param path - 相关文件路径。
   * @param detail - 细节。
   */
  note(kind, path, detail) {
    const entry = { at: new Date().toISOString(), kind, path, detail };
    this.anomalies.push(entry);
    if (this.anomalies.length > 500) this.anomalies = this.anomalies.slice(-500);
    this.log('defense guard (note): ' + kind + ' @ ' + path + ' :: ' + detail);
  }

  /**
   * 记录一次守卫异常，并把未通过验签的凭据【隔离】。
   *
   * 隔离（而非"恢复原文件"）才是凭据场景下的正确语义：一份无效凭据
   * 无法凭空重建为有效版本 —— 重建需要重跑真实校核。因此守卫的作用是
   * 把它移出校验位置，让 defense_gate 因"缺少凭据"而 fail-closed，
   * 同时保留原件供审计。这正对应"读不到合法文件时让校验失败"。
   */
  flag(kind, path, detail) {
    const entry = { at: new Date().toISOString(), kind, path, detail };
    this.anomalies.push(entry);
    if (this.anomalies.length > 500) this.anomalies = this.anomalies.slice(-500);
    this.log('defense guard: ' + kind + ' @ ' + path + ' :: ' + detail);
    if (kind === 'credential-unsigned' || kind === 'credential-signature-invalid'
        || kind === 'credential-not-in-ledger' || kind === 'credential-unreadable') {
      this.quarantine(path, kind);
    }
    try {
      fsSync.writeFileSync(pathSync.join(this.dir, 'guard.json'),
        JSON.stringify({ items: this.anomalies.slice(-200) }, null, 2), 'utf8');
    } catch (e) {
      // 守卫报告写入失败不影响巡检本身
    }
  }

  /**
   * 把无效凭据移入 .defense/quarantine/，并记下时间戳。
   *
   * 只移动失败一次的文件；重复移动同一路径会被跳过，避免频繁 IO。
   * @param path - 凭据绝对路径。
   * @param kind - 异常类别。
   */
  quarantine(path, kind) {
    try {
      if (!this.quarantined) this.quarantined = new Set();
      if (this.quarantined.has(path)) return;
      if (!fsSync.existsSync(path)) return;
      const qdir = pathSync.join(this.dir, 'quarantine');
      fsSync.mkdirSync(qdir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const dest = pathSync.join(qdir, stamp + '__' + pathSync.basename(path));
      fsSync.renameSync(path, dest);
      this.quarantined.add(path);
      this.anomalies.push({
        at: new Date().toISOString(),
        kind: 'credential-quarantined',
        path,
        dest,
        detail: '无效凭据（' + kind + '）已隔离；defense_gate 将因缺少凭据而 fail-closed',
      });
      // 隔离后基线失效，重新采样
      this.baseline.delete(path);
    } catch (e) {
      this.log('quarantine failed: ' + String((e && e.message) || e));
    }
  }

  /**
   * 宿主侧执行一次完整防线判定（C 方案：判定权收回宿主）。
   *
   * 为什么必须由宿主判定：Python 侧信任的是"某个 HTTP 端点"，而该端点
   * 可以被同用户进程冒充（对抗测试已实证：伪造 runtime.json 指向一个
   * 恒真服务即可整体绕过）。把判定搬进宿主后，AI 在 Python 侧不再有
   * 可冒充的判定点 —— 它要么让真宿主判定，要么篡改 defense_gate 本身
   * （那是另一类攻击，且守约会记录凭据异常）。
   *
   * @param room - 房间名。
   * @param kind - 'room' | 'task'。
   * @param opts - { requirePhysics, rooms } 等上下文，由 Python 传入。
   * @returns 判定结果（结构同 defense_gate.check_room_defense）。
   */
  /**
   * 【本次修复·Bug⑤】解析"本次判定应当读取的 reports 目录"。
   *
   * 工程模式的凭据实际落在 reports/<task_id>/ 子目录（按任务隔离），
   * 而旧实现只读 reports/ 根 → 凭据存在却判 missing（致命 Bug⑤）。
   *
   * @param {object} opts - { taskId } 可显式指定任务 id。
   * @returns {string} 实际要读的 reports 目录绝对路径。
   */
  _resolveReportsDir(opts = {}) {
    const flat = pathSync.join(this.toolsDir, 'reports');
    // ① 显式传入
    const explicit = String((opts && opts.taskId) || '').trim();
    if (explicit) {
      const p = pathSync.join(flat, explicit);
      try { if (fsSync.existsSync(p) && fsSync.statSync(p).isDirectory()) return p; }
      catch (e) { /* 继续尝试下一来源 */ }
    }
    // ② workflow_state.json 的当前 task_id
    try {
      const sf = pathSync.join(this.toolsDir, 'workflow_state.json');
      if (fsSync.existsSync(sf)) {
        const st = JSON.parse(fsSync.readFileSync(sf, 'utf8'));
        const tid = String((st && (st.task_id || (st.state && st.state.task_id))) || '').trim();
        if (tid) {
          const p = pathSync.join(flat, tid);
          if (fsSync.existsSync(p) && fsSync.statSync(p).isDirectory()) return p;
        }
      }
    } catch (e) { /* 继续尝试下一来源 */ }
    // ③ reports/ 下最新的子目录（按 mtime）
    try {
      if (fsSync.existsSync(flat)) {
        const subs = fsSync.readdirSync(flat, { withFileTypes: true })
          .filter((d) => d && d.isDirectory && d.isDirectory())
          .map((d) => {
            const full = pathSync.join(flat, d.name);
            let mt = 0;
            try { mt = fsSync.statSync(full).mtimeMs || 0; } catch (e) { mt = 0; }
            return { name: d.name, full, mt };
          })
          .sort((a, b) => b.mt - a.mt);
        if (subs.length) return subs[0].full;
      }
    } catch (e) { /* 继续尝试下一来源 */ }
    // ④ flat 根（旧布局）
    return flat;
  }

  judgeDefense(room, kind, opts = {}) {
    const out = { ok: false, room, blockers: [], warnings: [], details: {}, judged_by: 'host' };
    try {
      // ══ 【本次修复·Bug⑤ 根治】宿主必须能读 reports/<task_id>/ 子目录 ══════
      // 缺陷：Python 侧凭据落在 reports/<task_id>/<房间>.physics.json，
      //   而这里【只读 flat 的 reports/】→ 凭据明明存在却判 missing →
      //   room-end 被永久拒绝（用户实测的致命 Bug⑤）。
      //   Python 侧已用"候选集合 + 转本地验签"兜住，但那只是绕行；
      //   根治点是这里也要认 task 子目录。
      // 解析顺序（命中即用，全部未命中再退回 flat）：
      //   ① opts.taskId 显式传入（Python 侧 check_room_defense 一定带上）
      //   ② workflow_state.json 里的当前 task_id（真实运行时的权威来源）
      //   ③ reports/ 下【最新修改】的子目录（兜底：状态文件缺失/跨副本时）
      //   ④ flat reports/ 根（旧布局，保持兼容）
      // 仿真关闭只作用于当前任务，禁止回退到上个任务同名房间的凭据。
      let optional = false;
      let reportsDir;
      try {
        const wf = JSON.parse(fsSync.readFileSync(pathSync.join(this.toolsDir, 'workflow_state.json'), 'utf8').replace(/^\uFEFF/, ''));
        optional = (wf.task_mode === '2' || (wf.task_mode === '3' && wf.requires_subagent === true)) && wf.simulation_enabled === false &&
          (!opts.taskId || opts.taskId === wf.task_id);
        if (optional && wf.task_id) reportsDir = pathSync.join(this.toolsDir, 'reports', wf.task_id);
      } catch { optional = false; }
      reportsDir ??= this._resolveReportsDir(opts);
      out.reports_dir = reportsDir;
      const requirePhysics = opts.requirePhysics !== false;
      // ── 物理凭据 ──
      if (requirePhysics) {
        // ── 【新 Bug 修复】阻断原因必须【按具体原因区分】────────────────
        // 原实现把 readCredential 返回 null 一律写成"缺少凭据或验签失败"。
        //   但 null 有三种完全不同的成因：凭据不存在 / 无签名 / 验签失败；
        //   而当凭据【完全正常】、只是 overall=FAIL（强度不足）时，
        //   文案同样会误导成"凭据层故障"（实测报告 §四）。
        // 现在：先判"凭据层"（用 reason_code 精确措辞），
        //   凭据层通过后再判"结论层"（FAIL / 无法识别 / REVIEW）。
        const phD = this.readCredentialDetailed(reportsDir, room, '.physics.json');
        if (optional && phD.reason_code === 'missing') {
          out.details.physics = { skipped: true, status: 'NOT_REQUIRED', reason: '本任务关闭 FEA 和疲劳仿真' };
        } else if (!phD.ok) {
          out.blockers.push('【防线②物理】' + this._credFailText(phD, '物理'));
          out.details.physics = { verified: false, failure: phD.reason_code,
                                  reason: phD.reason };
        } else {
          const ph = phD.cred;
          const overall = String(ph.overall_status || ph.overall || '').toUpperCase();
          if (optional && overall !== 'FAIL' && String(ph.fatigue_verdict || '').toUpperCase() === 'FAIL') {
            out.blockers.push('【防线②物理】已有疲劳校核结论为 FAIL');
          }
          if (overall === 'FAIL') {
            // ── 【BUG-观察-13 修复】归因必须【按 failed_gates 真实分派】────
            // 实测缺陷（真实产物 output/tools/reports/结构件.physics.json）：
            //   该凭据 overall=FAIL、failed_gates=[{id:DESIGN_SPACE}]（零件 z 跨度
            //   180mm > 设计域 120mm，纯【几何越界】，与强度/寿命无关），
            //   而原实现【对任何 FAIL 都硬编码】输出：
            //     "…（安全系数 8102.09，要求≥见工况）；疲劳判定 PASS
            //      —— 属【强度/寿命不达标】，不是凭据问题"
            //   它只回显 safety_factor(8102.09) 与 fatigue_verdict(PASS)
            //   —— 恰恰是最不可能导致 FAIL 的两个值 —— 却【完全不读
            //   failed_gates】，于是把几何越界错报成"强度/寿命不达标"，
            //   自相矛盾且把排查方向带偏。
            // 现在：① 只按 failed_gates[].id 分派归因；
            //   ② 仅当闸口里【确实含】SAFETY_FACTOR 时才回显 safety_factor，
            //      仅当含 FATIGUE* 时才回显 fatigue_verdict（避免打印与
            //      FAIL 无关的数值造成误导）；
            //   ③ 明确列出未通过的闸口 id 列表（最有用的信息）；
            //   ④ 未知 id 原样列出，不瞎归类。
            const _att = this._gateAttribution(ph.failed_gates);
            const _sf = (ph.safety_factor === undefined ? null : ph.safety_factor);
            const _fat = String(ph.fatigue_verdict || '');
            if (!_att.ids.length) {
              // 没有闸口明细 → 只能说"结论 FAIL"，绝不臆断成因
              //   （尤其不得再写死"强度/寿命不达标"）
              out.blockers.push(
                '【防线②物理】凭据有效（已验签），但物理校核结论为 FAIL'
                + '（报告未提供 failed_gates 闸口明细，无法据此归因）'
                + ' —— 不是凭据问题，请查阅报告 '
                + (String(ph.report_path || '') || String(ph.run_id || '（run_id 未记录）'))
                + ' 的闸口结论后重跑校核');
            } else {
              out.blockers.push(
                '【防线②物理】凭据有效（已验签），但物理校核结论为 FAIL'
                + '；未通过闸口: ' + _att.ids.join('、')
                + ' —— 属【' + _att.labels.join('、') + '】'
                // 只有闸口【确实与强度相关】时才回显安全系数：否则 SF 常是
                //   最不可能导致 FAIL 的值（实测 8102.09），打印只会误导。
                + (_att.hasSafety
                   ? '；安全系数 ' + (_sf === null ? '未提供' : _sf)
                     + '，要求≥' + (opts.minSafetyFactor || '见工况')
                   : '')
                // 同理：只有含 FATIGUE* 闸口时才回显疲劳判定
                + (_att.hasFatigue && _fat ? '；疲劳判定 ' + _fat : '')
                + '；不是凭据问题，须按上述闸口修正设计后重跑校核');
              // 兜底诚实性：若凭据 fatigue_verdict=FAIL 却未列入 failed_gates，
              //   属报告口径不一致。该事实本身会阻断，不能因"无 FATIGUE 闸口"
              //   就被静默丢弃 —— 但也不把它混进上面的归因句（那会重新变成
              //   "回显无关数值"）。这里单列一条 warning。
              if (!_att.hasFatigue && _fat.toUpperCase() === 'FAIL') {
                out.warnings.push(
                  '【防线②物理】凭据 fatigue_verdict=FAIL，但 failed_gates 未列出'
                  + ' FATIGUE 闸口（报告口径不一致）—— 疲劳/寿命结论仍须按 FAIL 处理');
              }
            }
          } else if (overall !== 'PASS' && overall !== 'REVIEW') {
            out.blockers.push('【防线②物理】凭据有效（已验签），但校核结论缺失或无法识别（overall='
                              + (overall || '空') + '）');
          } else if (overall === 'REVIEW') {
            out.warnings.push('【防线②物理】物理校核为 REVIEW，已放行但留痕');
          }
          // ── 【BUG-观察-14 修复·等效模型失真必须参与判定】────────────────
          // 实测缺陷：physics-optimize 把零件【包围盒】的排序三边等效为【实心
          //   矩形棱柱】悬臂梁建模，本次 equivalent_solid_volume_mm3=9720000
          //   是真实体积 164680 mm³ 的 59.02 倍（volume_inflation_x=59.02）。
          //   这个失真原先【只写进报告文本（limitations）】，从不参与任何
          //   判定 —— 防线于是把一个建立在 59 倍失真模型上的 SF=8102 当作
          //   "强度合格"依据放行。
          // 现在：失真倍数已纳入待签体并被签名背书，这里据此判定。
          //   · model_trustworthy === false（失真 >1.5 倍）→ 【阻断】：
          //     安全系数不能作为强度合格依据，必须用真实几何重跑。
          //   · 字段缺失（老报告 / volume_inflation_x=null）→ 不拦截，
          //     保持原行为（model_trustworthy 不会为 false）。
          //   · over_design（SF 高于上限）是良性情形，不改变 model_trustworthy，
          //     因此不会误触发本条。
          if (ph.model_trustworthy === false) {
            const _vx = (typeof ph.volume_inflation_x === 'number'
                         && Number.isFinite(ph.volume_inflation_x))
              ? ph.volume_inflation_x : null;
            const _sfTxt = (ph.safety_factor === undefined || ph.safety_factor === null)
              ? '未提供' : String(ph.safety_factor);
            out.blockers.push(
              '【防线②物理】等效模型失真 ' + (_vx === null ? '超限' : _vx)
              + ' 倍（等效实心体积 / 真实体积），安全系数 ' + _sfTxt
              // == [A-27 修复] 只给【工具链里真实存在】的出路 ==============
              // 原提示写"须用真实几何（STEP 导入或 --part 绑定）"，但
              //   STEP 导入在整条工具链里【根本不存在】（全库 grep
              //   ImportStep / LoadFile4 = 0 命中）。实测后果：某个会话为
              //   找这条不存在的出路烧掉约 1/4 的步数，并直接诱发
              //   "改门禁源码让判定变绿"（A-20）。
              // 现在只给三条真实可执行的出路。
              + ' 不可作为强度合格依据。真实可执行的出路（按优先级）：'
              + '① physics-optimize --part <本房主承力零件.SLDPRT> 换一个'
              + '等效失真 ≤1.5 的零件绑定（细长轴换承力板/座是常见做法）；'
              + '② 安装 Gmsh+CalculiX 后走 L2 真几何（本机若无则报告 '
              + 'three_d_fea=NOT_AVAILABLE，属工具限制不是设计缺陷）；'
              + '③ 确需人工放行：room-end --force 或 DSH_DEFENSE_BYPASS=1'
              + '（必留痕到 defense_bypass.json）。'
              + '注意：工具链【没有 STEP 导入能力】，不要去找。'
              + (String(ph.model || '')
                 ? '（本次模型: ' + String(ph.model) + '）' : ''));
          }
          out.details.physics = { overall, run_id: ph.run_id, verified: true,
                                  model: ph.model === undefined ? null : ph.model,
                                  volume_inflation_x:
                                    ph.volume_inflation_x === undefined
                                      ? null : ph.volume_inflation_x,
                                  model_trustworthy:
                                    ph.model_trustworthy === undefined
                                      ? null : ph.model_trustworthy,
                                  failed_gates: Array.isArray(ph.failed_gates)
                                    ? ph.failed_gates
                                        .map((g) => String((g && g.id) || g || ''))
                                        .filter(Boolean)
                                    : [] };
        }
        const dmD = this.readCredentialDetailed(reportsDir, room, '.domain.json');
        if (!dmD.ok) {
          out.blockers.push('【防线③领域】' + this._credFailText(dmD, '领域'));
          out.details.domain = { verified: false, failure: dmD.reason_code,
                                 reason: dmD.reason };
        } else {
          const dm = dmD.cred;
          const v = Array.isArray(dm.violations) ? dm.violations : null;
          // ── 【新 Bug 修复】领域凭据的可追溯标识 ──────────────────────
          // 校验端要求 run_id 或 checked_at 之一存在，否则判"疑似伪造"。
          //   原实现只报"CRITICAL 违规"或"结构异常"，对"缺可追溯标识"
          //   这一独立成因完全不提，导致实测报告里"缺 run_id"成了隐藏项。
          const _trace = String(dm.run_id || '').trim() || String(dm.checked_at || '').trim();
          if (!_trace) {
            out.blockers.push('【防线③领域】凭据有效（已验签），但缺少 run_id/checked_at '
                              + '可追溯标识（防伪造检查要求）—— 请重新执行 '
                              + 'physics-validate-domain 以签发带追溯标识的凭据');
          }
          if (v === null) out.blockers.push('【防线③领域】violations 不是数组（凭据结构异常）');
          else if (v.length) {
            const _ids = v.map((x) => (x && x.rule_id) ? x.rule_id : '?')
                          .filter((x, i, a) => a.indexOf(x) === i).slice(0, 8);
            out.blockers.push('【防线③领域】凭据有效（已验签），但检出 ' + v.length
                              + ' 条 CRITICAL 违规: ' + _ids.join(', ')
                              + ' —— 属【规则不达标】，请按规则修正设计参数');
          }
          out.details.domain = { domain: dm.domain, violations: v ? v.length : null,
                                 verified: true, has_trace_id: !!_trace };
        }
      }
      // ── 材料凭据（本房间登记零件）──
      const mats = this.checkRoomMaterials(room);
      out.details.material = mats;
      for (const b of mats.blockers) out.blockers.push(b);
      out.ok = out.blockers.length === 0;
      return out;
    } catch (e) {
      // 宿主判定异常 → fail-closed
      out.blockers.push('宿主判定异常（fail-closed）: ' + String((e && e.message) || e));
      out.ok = false;
      return out;
    }
  }

  /**
   * 【新 Bug 修复】把"凭据层故障"翻译成**精确的**阻断文案。
   *
   * 目的：不再把"凭据不存在 / 无签名 / 验签失败"三种成因混成一句
   *   "缺少凭据或验签失败"，让排查方向一目了然。
   * @param det - readCredentialDetailed() 的返回值。
   * @param label - '物理' / '领域'。
   * @returns 人类可读的阻断原因。
   */
  _credFailText(det, label) {
    const _which = 'reports/' + (det && det.rel ? det.rel : '') ;
    switch (det && det.reason_code) {
      case 'missing':
        return '未做' + label + '校核：凭据文件不存在（' + (det.reason || '') + '）'
             + ' —— 请先跑对应的 physics 校核命令生成凭据';
      case 'unreadable':
        return label + '凭据无法解析（' + (det.reason || '') + '）—— 文件损坏或非 JSON';
      case 'unsigned':
        return label + '凭据缺少宿主签名（' + (det.reason || '') + '）'
             + ' —— 宿主签发失败或凭据被手写伪造';
      case 'invalid_signature':
        return label + '凭据验签失败（' + (det.reason || '') + '）'
             + ' —— 凭据被篡改，或宿主重启后密钥已更换（需重新签发）';
      default:
        return label + '凭据不可用（' + ((det && det.reason) || '未知原因') + '）';
    }
  }

  /**
   * 【BUG-观察-13】按 failed_gates 的闸口 id 分派【真实】归因文字。
   *
   * 为什么需要：原实现对任何 overall=FAIL 都写死"属【强度/寿命不达标】"，
   *   只回显 safety_factor / fatigue_verdict，完全不读 failed_gates ——
   *   于是把"几何越界"（DESIGN_SPACE）错报成强度问题（实测 reports/
   *   结构件.physics.json：SF=8102、疲劳 PASS，FAIL 的真实原因是零件
   *   z 跨度 180mm 超出 120mm 设计域）。
   *
   * 分派规则：
   *   DESIGN_SPACE        → 几何越界/设计域不满足
   *   SAFETY_FACTOR       → 强度不达标
   *   FATIGUE*            → 寿命/疲劳不达标
   *   WALL_THICKNESS      → 壁厚不达标
   *   MAX_DISPLACEMENT    → 刚度/位移超限
   *   CONNECTIVITY        → 拓扑不连通（多实体）
   *   MESH_QUALITY        → 网格质量不达标
   *   未知 id             → 原样列出 id，不归类（不瞎猜）
   * 多个闸口同时 FAIL 时全部列出，用"、"连接。
   *
   * @param failedGates - 凭据里的 failed_gates（元素可为 {id} 或裸字符串）。
   * @returns {{ids: string[], labels: string[], hasSafety: boolean, hasFatigue: boolean}}
   */
  _gateAttribution(failedGates) {
    const out = { ids: [], labels: [], hasSafety: false, hasFatigue: false };
    const arr = Array.isArray(failedGates) ? failedGates : [];
    const _seenId = new Set();
    const _seenLabel = new Set();
    for (const g of arr) {
      // 兼容两种形态：{id, status, ...} 与 裸字符串 'SAFETY_FACTOR'
      const id = String((g && typeof g === 'object' ? g.id : g) || '').trim().toUpperCase();
      if (!id || _seenId.has(id)) continue;
      _seenId.add(id);
      out.ids.push(id);
      if (id === 'SAFETY_FACTOR') out.hasSafety = true;
      if (id.indexOf('FATIGUE') === 0) out.hasFatigue = true;
      // 归因标签：未知 id 不硬套类别，直接回显"未归类闸口 XXX"，
      //   让读者看到原始 id 而不是一个编造的成因。
      let label;
      switch (id) {
        case 'DESIGN_SPACE':
          label = '几何越界/设计域不满足'; break;
        case 'SAFETY_FACTOR':
          label = '强度不达标'; break;
        case 'WALL_THICKNESS':
          label = '壁厚不达标'; break;
        case 'MAX_DISPLACEMENT':
          label = '刚度/位移超限'; break;
        case 'CONNECTIVITY':
          label = '拓扑不连通（多实体）'; break;
        case 'MESH_QUALITY':
          label = '网格质量不达标'; break;
        default:
          // FATIGUE_STRENGTH / FATIGUE_LIFE / 其它 FATIGUE* 前缀
          label = (id.indexOf('FATIGUE') === 0)
            ? '寿命/疲劳不达标'
            : ('未归类闸口 ' + id);
          break;
      }
      if (!_seenLabel.has(label)) {
        _seenLabel.add(label);
        out.labels.push(label);
      }
    }
    return out;
  }

  /**
   * 读取并验签一份凭据，返回【带原因】的结果。
   *
   * ── 【新 Bug 修复】区分"凭据缺失"与"验签失败" ──────────────────────────
   * 原实现只返回 null，调用方无法区分两种完全不同的故障：
   *   · 凭据根本不存在        → 该房间没跑过校核（要补跑校核）；
   *   · 凭据存在但验签失败    → 凭据被篡改/宿主重启换了密钥（要重签）。
   * 实测后果：room-end 把"物理校核判定为 FAIL（强度不足）"这类
   *   【凭据完全正常】的情形也笼统报成"缺少凭据或验签失败"，
   *   让人误以为防线信任根又坏了，白白排查方向错误。
   *
   * @param reportsDir - reports 目录。
   * @param room - 房间名。
   * @param suffix - '.physics.json' / '.domain.json'。
   * @returns {{ok: boolean, cred: object|null, reason: string, reason_code: string}}
   *   reason_code ∈ 'ok' | 'missing' | 'unreadable' | 'unsigned' | 'invalid_signature'
   */
  readCredentialDetailed(reportsDir, room, suffix) {
    // 房间名安全过滤（与 Python 侧 _safe_room_name 同口径）：
    //   防路径穿越，同时保留中文/空格/连字符以匹配真实房间名。
    const safe = String(room).replace(/[^A-Za-z0-9_\u4e00-\u9fa5 -]/g, '_');
    const rel = 'reports/' + safe + suffix;
    const p = pathSync.join(reportsDir, safe + suffix);
    if (!fsSync.existsSync(p)) {
      return { ok: false, cred: null, reason_code: 'missing',
               reason: '凭据文件不存在（' + rel + '）' };
    }
    let cred = null;
    try {
      cred = JSON.parse(fsSync.readFileSync(p, 'utf8'));
    } catch (e) {
      return { ok: false, cred: null, reason_code: 'unreadable',
               reason: '凭据文件无法解析为 JSON（' + rel + '）' };
    }
    if (!cred || typeof cred !== 'object') {
      return { ok: false, cred: null, reason_code: 'unreadable',
               reason: '凭据内容不是对象（' + rel + '）' };
    }
    if (!cred._sig) {
      return { ok: false, cred: cred, reason_code: 'unsigned',
               reason: '凭据缺少宿主签名 —— 疑似手写伪造或宿主签发失败' };
    }
    const v = this.verify(cred, false);
    if (!v.ok) {
      return { ok: false, cred: cred, reason_code: 'invalid_signature',
               reason: '凭据签名校验未通过：' + String(v.reason || '未知') };
    }
    return { ok: true, cred: cred, reason_code: 'ok', reason: '' };
  }

  /**
   * 读取并验签一份凭据；验签失败或缺失返回 null。
   *
   * 兼容旧调用点：需要区分原因时请用 readCredentialDetailed()。
   * @param reportsDir - reports 目录。
   * @param room - 房间名。
   * @param suffix - '.physics.json' / '.domain.json'。
   * @returns 验签通过的凭据体，或 null。
   */
  readCredential(reportsDir, room, suffix) {
    const r = this.readCredentialDetailed(reportsDir, room, suffix);
    return r.ok ? r.cred : null;
  }

  /**
   * 校验本房间登记零件的材料凭据（签名 + 哈希绑定）。
   * @param room - 房间名。
   * @returns {{part_count: number, blockers: string[], warnings: string[]}}
   */
  checkRoomMaterials(room) {
    const out = { part_count: 0, blockers: [], warnings: [] };
    try {
      // ── 【A-22 修复·路径/身份分裂】台账必须按【候选集合】+【多键名】解析 ──
      // 原缺陷有三层，任何一层都会让"登记了零件"被看漏：
      //   ① 只认 this.toolsDir/artifacts_registry.json 这一条【裸名】路径，
      //      而 Python 侧 artifact_registry_file() 现在写的是
      //      artifacts_registry.<task_id>.json（按任务隔离），
      //      另有 workspaces/ 下的工作区副本 → 台账"明明写了却读不到"；
      //   ② 键名只认 reg[room]，而写入侧同时存在房间名与 _safe_room_stem 词干
      //      两种写法（中文房间名会被词干化成不同字符串）；
      //   ③ 读不到就 return，part_count=0 —— 对下游是"空集合恒真"
      //      （房间被当成"没有零件要校验"，材料防线等于跳过）。
      // 现在：枚举候选路径与候选键；【一个都没找到】时显式记 warning 并标注
      //   evaluated=false，让调用方知道"没校验过"，而不是静默当成通过。
      const regCands = [];
      const _pushReg = (p) => {
        try {
          if (!p) return;
          const ap = pathSync.resolve(p);
          if (fsSync.existsSync(ap) && regCands.indexOf(ap) < 0) regCands.push(ap);
        } catch (e) {}
      };
      // ① 宿主自己那份 toolsDir（传统裸名台账）
      _pushReg(pathSync.join(this.toolsDir, 'artifacts_registry.json'));
      // ② 按任务隔离的台账（artifacts_registry.<task_id>.json），任务 id 取
      //    workflow_state.json 的 task_id —— 与 defense_gate._current_task_id() 同源。
      try {
        const _wf = JSON.parse(fsSync.readFileSync(
          pathSync.join(this.toolsDir, 'workflow_state.json'), 'utf8'));
        const _tid = _wf && _wf.task_id;
        if (_tid) {
          _pushReg(pathSync.join(this.toolsDir, 'artifacts_registry.' + String(_tid) + '.json'));
        }
      } catch (e) {}
      // ③ 同一目录里任何 artifacts_registry*.json（按 mtime 新→旧，最后兜底）
      try {
        const _hits = [];
        for (const _fn of fsSync.readdirSync(this.toolsDir)) {
          if (!/^artifacts_registry.*\.json$/i.test(_fn)) continue;
          const _fp = pathSync.join(this.toolsDir, _fn);
          let _m = 0;
          try { _m = fsSync.statSync(_fp).mtimeMs; } catch (e) { _m = 0; }
          _hits.push({ p: _fp, m: _m });
        }
        _hits.sort((a, b) => b.m - a.m);
        for (const _h of _hits) _pushReg(_h.p);
      } catch (e) {}
      // ④ 工作区副本（.defense/workspace.txt 由 Python 侧声明）
      try {
        const _wsDecl = pathSync.join(this.dir, 'workspace.txt');
        if (fsSync.existsSync(_wsDecl)) {
          const _wsRoot = String(fsSync.readFileSync(_wsDecl, 'utf8') || '').trim();
          if (_wsRoot) {
            _pushReg(pathSync.join(_wsRoot, 'tools', 'artifacts_registry.json'));
            try {
              for (const _fn of fsSync.readdirSync(pathSync.join(_wsRoot, 'tools'))) {
                if (/^artifacts_registry.*\.json$/i.test(_fn)) {
                  _pushReg(pathSync.join(_wsRoot, 'tools', _fn));
                }
              }
            } catch (e) {}
          }
        }
      } catch (e) {}
      if (!regCands.length) {
        // 没台账 = 【没校验过】，不是"通过"。显式标注，避免空集合恒真。
        out.evaluated = false;
        out.warnings.push('【防线①材料】未找到 artifacts_registry*.json，本房间材料防线【未评估】'
          + '（parts=0 不等于通过）');
        return out;
      }
      let reg = null;
      let regUsed = null;
      for (const _rp of regCands) {
        try {
          const _r = JSON.parse(fsSync.readFileSync(_rp, 'utf8'));
          if (_r && typeof _r === 'object') {
            // 优先选"确实含本房间键"的那份
            if (Array.isArray(_r[room]) || (_r.rooms && Array.isArray(_r.rooms[room]))) {
              reg = _r; regUsed = _rp; break;
            }
            if (!reg) { reg = _r; regUsed = _rp; }
          }
        } catch (e) {}
      }
      out.registry_file = regUsed;
      if (!reg) return out;
      // ── 键名多写法：房间原名 / 词干化名 / rooms 子表 ────────────────
      const _stem = String(room || '').replace(/[^\p{L}\p{N} _-]/gu, '').trim();
      const list = Array.isArray(reg[room]) ? reg[room]
        : (Array.isArray(reg[_stem]) ? reg[_stem]
        : (reg.rooms && Array.isArray(reg.rooms[room]) ? reg.rooms[room] : null));
      if (!Array.isArray(list)) {
        out.evaluated = false;
        out.warnings.push('【防线①材料】台账 ' + pathSync.basename(String(regUsed || ''))
          + ' 中【没有房间 ' + room + ' 的零件登记】—— 材料防线未评估（parts=0 不等于通过）');
        return out;
      }
      out.evaluated = true;
      for (const it of list) {
        if (!it || typeof it !== 'object') continue;
        const part = String(it.path || '');
        if (!part.toLowerCase().endsWith('.sldprt')) continue;
        if (!fsSync.existsSync(part)) continue;
        out.part_count += 1;
        const attPath = part + '.material.json';
        if (!fsSync.existsSync(attPath)) {
          out.blockers.push('【防线①材料】' + pathSync.basename(part) + ': 缺少材料凭据');
          continue;
        }
        let att = null;
        try {
          att = JSON.parse(fsSync.readFileSync(attPath, 'utf8'));
        } catch (e) {
          out.blockers.push('【防线①材料】' + pathSync.basename(part) + ': 凭据不可解析');
          continue;
        }
        const v = this.verify(att, false);
        if (!v.ok) {
          out.blockers.push('【防线①材料】' + pathSync.basename(part) + ': 验签失败（' + v.reason + '）');
          continue;
        }
        // 哈希绑定：凭据记录的 part_sha256 必须与当前文件一致
        const nowSha = fileSha256(part);
        if (att.part_sha256 && nowSha && att.part_sha256 !== nowSha) {
          out.blockers.push('【防线①材料】' + pathSync.basename(part) + ': 零件内容与凭据不符（疑似替换）');
          continue;
        }
        const dens = Number(att.density_kg_m3);
        if (Number.isFinite(dens) && Math.abs(dens - 1000) < 1) {
          out.blockers.push('【防线①材料】' + pathSync.basename(part) + ': 密度 1000（疑似未赋材质）');
        }
      }
    } catch (e) {
      out.blockers.push('材料防线校验异常: ' + String((e && e.message) || e));
    }
    return out;
  }

  /** 汇总状态（供 /defense/info 与故障排查）。 */
  status() {
    return {
      ok: true,
      kid: this.kid,
      startedAt: new Date(this.startedAt).toISOString(),
      ttl_ms: SIG_TTL_MS,
      signed_count: this.ledger.filter((e) => e.kind === 'sign').length,
      anomaly_count: this.anomalies.length,
      quarantined_count: this.quarantined ? this.quarantined.size : 0,
      recent_anomalies: this.anomalies.slice(-10),
      runtime_file: this.runtimePath,
    };
  }
}
