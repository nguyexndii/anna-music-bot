const os = require('os');
const fs = require('fs');
const path = require('path');
const ytdlp = require('yt-dlp-exec');

// Đường dẫn file cookies YouTube (Netscape format). Cài trong .env: YTDLP_COOKIES_FILE=/root/anna-music-bot/youtube.cookies
// File này giúp yt-dlp xác thực để bypass kiểm tra bot của YouTube trên Datacenter IP
function getCookiesFile() {
  const candidates = [
    process.env.YTDLP_COOKIES_FILE,
    path.resolve(__dirname, '../../../youtube.cookies'),
    path.resolve(__dirname, '../../youtube.cookies'),
    path.resolve(process.cwd(), 'youtube.cookies'),
    '/root/anna-music-bot/youtube.cookies'
  ].filter(Boolean);

  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        const stat = fs.statSync(c);
        if (stat.isFile() && stat.size > 100) {
          const sample = fs.readFileSync(c, 'utf8').slice(0, 300);
          if (sample.includes('NETSCAPE') || sample.includes('.youtube.com') || sample.includes('# HTTP Cookie File')) {
            return c;
          }
        } else if (stat.isFile() && stat.size <= 100) {
          // Cơ chế Auto-Heal: Tự động khôi phục nếu file cookie bị tiến trình truncate về 0 byte
          const bakFile = c + '.bak';
          if (fs.existsSync(bakFile) && fs.statSync(bakFile).size > 100) {
            console.log(`[Cookie Auto-Heal] Phát hiện file cookie bị rỗng, tự động khôi phục từ: ${bakFile}`);
            try {
              fs.chmodSync(c, 0o666);
              fs.copyFileSync(bakFile, c);
              fs.chmodSync(c, 0o444);
              return c;
            } catch (healErr) {
              return bakFile;
            }
          }
        }
      }
    } catch (e) {}
  }
  return null;
}

// Cấu hình player client bypass kiểm tra bot của YouTube trên Datacenter IP (ưu tiên android trả về luồng HTTP phẳng)
const YTDLP_EXTRACTOR_ARGS = 'youtube:player_client=android,mweb,ios';

/**
 * Hàng đợi ưu tiên 2 làn (Priority Semaphore) cho trích xuất nhạc:
 * Hàng đợi 'high' dành cho lệnh trực tiếp của người dùng (/play, /skip, playNow).
 * Hàng đợi 'low' dành cho tác vụ chạy ngầm (preload, autoplay, health check).
 */
class PrioritySemaphore {
  constructor(limit = 3) {
    this.limit = limit;
    this.current = 0;
    this.high = [];
    this.low = [];
  }

  async acquire(priority = 'high', signal = null) {
    if (signal?.aborted) {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (this.current < this.limit) {
      this.current++;
      return;
    }
    return new Promise((resolve, reject) => {
      let abortHandler = null;
      const entry = { resolve, reject, signal, abortHandler };
      if (signal) {
        abortHandler = () => {
          const hIdx = this.high.indexOf(entry);
          if (hIdx !== -1) this.high.splice(hIdx, 1);
          const lIdx = this.low.indexOf(entry);
          if (lIdx !== -1) this.low.splice(lIdx, 1);
          signal.removeEventListener('abort', abortHandler);
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        };
        entry.abortHandler = abortHandler;
        signal.addEventListener('abort', abortHandler, { once: true });
      }

      if (priority === 'high') {
        this.high.push(entry);
      } else {
        this.low.push(entry);
      }
    });
  }

  release() {
    this.current--;
    if (this.current < 0) this.current = 0;
    while (this.high.length > 0) {
      const next = this.high.shift();
      if (next.abortHandler && next.signal) {
        next.signal.removeEventListener('abort', next.abortHandler);
      }
      if (next.signal?.aborted) continue;
      this.current++;
      next.resolve();
      return;
    }
    while (this.low.length > 0) {
      const next = this.low.shift();
      if (next.abortHandler && next.signal) {
        next.signal.removeEventListener('abort', next.abortHandler);
      }
      if (next.signal?.aborted) continue;
      this.current++;
      next.resolve();
      return;
    }
  }

  async run(taskFn, priority = 'high', signal = null) {
    await this.acquire(priority, signal);
    try {
      return await taskFn();
    } finally {
      this.release();
    }
  }
}

const MAX_CONCURRENT_EXTRACTION = process.env.MAX_CONCURRENT_EXTRACTION ? parseInt(process.env.MAX_CONCURRENT_EXTRACTION, 10) : 1;
const extractionSemaphore = new PrioritySemaphore(MAX_CONCURRENT_EXTRACTION);

// RAM Cache tái sử dụng Metadata & Direct Stream URL (tối đa 200 mục, TTL theo tham số expire còn hạn >= 30p)
const streamUrlCache = new Map();
const MAX_STREAM_CACHE_SIZE = 200;

function getCachedStreamUrl(targetUrl) {
  if (!targetUrl || typeof targetUrl !== 'string') return null;
  const cached = streamUrlCache.get(targetUrl);
  if (!cached) return null;
  const now = Date.now();
  if (cached.expiresAt - now < 30 * 60 * 1000) {
    streamUrlCache.delete(targetUrl);
    return null;
  }
  return cached.streamUrl;
}

function setCachedStreamUrl(targetUrl, streamUrl) {
  if (!targetUrl || !streamUrl || typeof streamUrl !== 'string') return;
  const expireMatch = streamUrl.match(/[?&]expire=(\d+)/);
  let expiresAt = 0;
  if (expireMatch && expireMatch[1]) {
    expiresAt = Number(expireMatch[1]) * 1000;
  } else {
    expiresAt = Date.now() + 4 * 60 * 60 * 1000;
  }

  // Bắt buộc còn hạn ít nhất 30 phút
  if (expiresAt - Date.now() < 30 * 60 * 1000) return;

  while (streamUrlCache.size >= MAX_STREAM_CACHE_SIZE) {
    const oldestKey = streamUrlCache.keys().next().value;
    if (oldestKey !== undefined) streamUrlCache.delete(oldestKey);
    else break;
  }
  streamUrlCache.set(targetUrl, { streamUrl, expiresAt });
}

// Danh sách động các cụm Google Global Cache (GGC) đang bị lỗi/đứt định tuyến từ VPS (TTL 30 phút)
const deadGgcNodes = new Map([['sn-42u-i5osl', Infinity]]);
const DEAD_GGC_TTL_MS = 30 * 60 * 1000;

function isGgcNodeDead(hostname) {
  if (!hostname) return false;
  const now = Date.now();
  for (const [node, expireAt] of deadGgcNodes.entries()) {
    if (expireAt !== Infinity && now > expireAt) {
      deadGgcNodes.delete(node);
      continue;
    }
    if (hostname.includes(node)) return true;
  }
  return false;
}

function markDeadGgcNode(streamUrl) {
  if (!streamUrl || typeof streamUrl !== 'string') return;
  try {
    const parsed = new URL(streamUrl);
    const m = parsed.hostname.match(/(sn-[a-z0-9-]+)/i);
    if (m && m[1]) {
      deadGgcNodes.set(m[1].toLowerCase(), Date.now() + DEAD_GGC_TTL_MS);
      console.warn(`[YouTube GGC] Đánh dấu node CDN lỗi trong 30 phút: ${m[1]}`);
    }
  } catch (e) {}
}

/**
 * Tạo danh sách các URL mirror từ tham số mn= & fvip= (ưu tiên các node sống trước)
 */
function getMirrorCandidates(streamUrl) {
  if (!streamUrl || typeof streamUrl !== 'string') return [];
  const results = [];
  const seen = new Set();
  const pushUnique = (u) => {
    if (u && !seen.has(u)) {
      seen.add(u);
      results.push(u);
    }
  };

  try {
    const parsed = new URL(streamUrl);
    if (!parsed.hostname.endsWith('.googlevideo.com')) {
      return [streamUrl];
    }

    const origDead = isGgcNodeDead(parsed.hostname);
    if (!origDead) pushUnique(streamUrl);

    const fvip = parsed.searchParams.get('fvip');
    const mnRaw = parsed.searchParams.get('mn');
    if (fvip && mnRaw) {
      const mirrors = mnRaw.split(',').map(s => s.trim()).filter(Boolean);
      for (const mirrorNode of mirrors) {
        if (parsed.hostname.includes(mirrorNode)) continue;
        if (isGgcNodeDead(mirrorNode)) continue;
        const alt = new URL(streamUrl);
        alt.hostname = `rr${fvip}---${mirrorNode}.googlevideo.com`;
        pushUnique(alt.toString());
      }
    }

    if (origDead) pushUnique(streamUrl);
  } catch (e) {
    return [streamUrl];
  }
  return results;
}

/**
 * Tự động chuyển đổi hostname của googlevideo.com sang máy chủ Mirror dự phòng (rr<fvip>---<mn[1]>.googlevideo.com)
 */
function applyGgcMirrorFallback(streamUrl, forceFallback = false) {
  if (!streamUrl || typeof streamUrl !== 'string') return streamUrl;
  try {
    const parsed = new URL(streamUrl);
    if (!parsed.hostname.endsWith('.googlevideo.com')) return streamUrl;
    const isKnownDeadNode = isGgcNodeDead(parsed.hostname);
    if (!forceFallback && !isKnownDeadNode) return streamUrl;

    const candidates = getMirrorCandidates(streamUrl);
    const chosen = forceFallback
      ? (candidates.find(u => u !== streamUrl) || candidates[0] || streamUrl)
      : (candidates[0] || streamUrl);

    if (chosen !== streamUrl) {
      try {
        console.log(`[YouTube GGC Failover] Chuyển đổi CDN từ ${parsed.hostname} -> ${new URL(chosen).hostname}`);
      } catch (_) {}
    }
    return chosen;
  } catch (e) {}
  return streamUrl;
}

/**
 * Phân giải Direct Stream URL (googlevideo.com) kèm User-Agent qua yt-dlp và lưu vào streamUrlCache
 */
async function resolveDirectStreamUrl(targetUrl, forceMirror = false) {
  if (!targetUrl || typeof targetUrl !== 'string') return null;
  const cleanTarget = targetUrl.trim();
  if (!cleanTarget) return null;

  const cached = getCachedStreamUrl(cleanTarget);
  if (cached) {
    const finalCached = applyGgcMirrorFallback(cached, forceMirror);
    if (finalCached !== cached) setCachedStreamUrl(cleanTarget, finalCached);
    return finalCached;
  }

  const baseOpts = {
    getUrl: true,
    format: 'bestaudio/best',
    noPlaylist: true,
    noWarnings: true,
    preferFreeFormats: true,
    socketTimeout: 6,
    retries: 1,
    jsRuntimes: `node:${process.execPath}`,
    noCheckCertificates: true,
    '--': [cleanTarget]
  };

  const parseUrl = (raw) => {
    if (typeof raw !== 'string') return null;
    const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    return lines.find(s => s.startsWith('http')) || null;
  };

  const execLowPriorityYtdlp = async (opts) => {
    const proc = ytdlp.exec('', opts, { detached: process.platform !== 'win32' });
    registerProcess(proc);
    if (process.platform === 'linux' && proc?.pid) {
      try { os.setPriority(proc.pid, 10); } catch (e) {}
    }
    const res = await proc;
    return typeof res === 'string' ? res : (res?.stdout || '');
  };

  // Ưu tiên 1: player_client=android không cookie (nhanh ~2-4s, phát trực tiếp FFmpeg không bị 403/PO-Token như android_vr)
  try {
    const fastOpts = { ...baseOpts, extractorArgs: 'youtube:player_client=android' };
    const directUrl = await execLowPriorityYtdlp(fastOpts);
    let urlStr = parseUrl(directUrl);
    if (urlStr) {
      urlStr = applyGgcMirrorFallback(urlStr, forceMirror);
      setCachedStreamUrl(cleanTarget, urlStr);
      return urlStr;
    }
  } catch (fastErr) {}

  // Ưu tiên 2: Fallback dùng cookies với tv,web_embedded,mweb (dành cho video giới hạn tuổi / bot-check)
  try {
    const opts = { ...baseOpts, extractorArgs: 'youtube:player_client=tv,web_embedded,mweb' };
    const cFile = getCookiesFile();
    if (cFile) opts.cookies = cFile;
    const directUrl = await execLowPriorityYtdlp(opts);
    let urlStr = parseUrl(directUrl);
    if (urlStr) {
      urlStr = applyGgcMirrorFallback(urlStr, forceMirror);
      setCachedStreamUrl(cleanTarget, urlStr);
      return urlStr;
    }
  } catch (e) {}

  return null;
}

// Circuit Breaker (Cầu chì tự ngắt YouTube khi lỗi 3 bài liên tiếp)
let ytStreamFailures = 0;
let skipYouTubeStreamUntil = 0;

function isYouTubeCircuitOpen(options = {}) {
  // Nếu là yêu cầu trực tiếp từ người dùng (/play, web playNow), cho phép thử phát YouTube ngay để kiểm tra phục hồi (Half-Open)
  if (options?.priority === 'high') {
    return false;
  }
  return Date.now() < skipYouTubeStreamUntil;
}

function recordYouTubeFailure(errorMsg) {
  ytStreamFailures++;
  console.warn(`[YouTube Circuit Breaker] Ghi nhận lỗi phát YouTube (${ytStreamFailures}/3): ${errorMsg}`);
  if (ytStreamFailures >= 3) {
    skipYouTubeStreamUntil = Date.now() + 3 * 60 * 1000; // Ngắt 3 phút (thay vì 10 phút để tránh kẹt SoundCloud quá lâu)
    console.warn('[YouTube Circuit Breaker] Đã lỗi 3 bài liên tiếp! Kích hoạt cầu chì tạm ngắt YouTube 3 phút, chuyển sang SoundCloud.');
    try {
      const { notifyCookieExpired, checkYouTubeCookieHealth } = require('../../utils/statusNotifier');
      const client = global._discordClient;
      const isActualCookieIssue = /sign in to confirm|confirm you're not a bot|this content isn't available|login|cookie|bot verification|429/i.test(errorMsg);
      if (isActualCookieIssue && typeof notifyCookieExpired === 'function') {
        notifyCookieExpired(client, null, `YouTube từ chối luồng âm thanh 3 lần liên tiếp: ${errorMsg}`);
      } else if (typeof checkYouTubeCookieHealth === 'function') {
        // Kiểm tra thực tế xem cookie có hỏng thật không trước khi gửi cảnh báo
        checkYouTubeCookieHealth(client, null).catch(() => {});
      }
    } catch (e) {}
  }
}

function recordYouTubeSuccess() {
  if (ytStreamFailures > 0) {
    console.log('[YouTube Circuit Breaker] Phát YouTube thành công, reset bộ đếm lỗi về 0.');
    ytStreamFailures = 0;
  }
}

function getYouTubeCircuitRemainingMinutes() {
  return Math.max(0, Math.ceil((skipYouTubeStreamUntil - Date.now()) / 60000));
}

// Bộ quản lý tiến trình con (FFmpeg & yt-dlp) để chống tràn / rò rỉ RAM (Zombie processes)
const activeProcesses = new Set();

function registerProcess(proc) {
  if (!proc) return;
  activeProcesses.add(proc);
  const cleanup = () => {
    activeProcesses.delete(proc);
  };
  proc.on('exit', cleanup);
  proc.on('close', cleanup);
  proc.on('error', cleanup);
}

function killProcess(proc) {
  if (!proc) return;
  activeProcesses.delete(proc);
  try {
    if (proc.stdin && typeof proc.stdin.destroy === 'function') {
      try { proc.stdin.destroy(); } catch (e) {}
    }
    if (proc.stdout && typeof proc.stdout.destroy === 'function') {
      try { proc.stdout.destroy(); } catch (e) {}
    }
    if (proc.stderr && typeof proc.stderr.destroy === 'function') {
      try { proc.stderr.destroy(); } catch (e) {}
    }
    if (proc.pid) {
      if (process.platform !== 'win32') {
        try { process.kill(-proc.pid, 'SIGKILL'); } catch (e) {}
      }
      try { process.kill(proc.pid, 'SIGKILL'); } catch (e) {}
    } else if (typeof proc.kill === 'function') {
      try { proc.kill('SIGKILL'); } catch (e) {}
    }
  } catch (e) {}
}

function cleanupAllProcesses() {
  for (const proc of activeProcesses) {
    killProcess(proc);
  }
}

// Tự động dọn dẹp tiến trình con khi Node.js process thoát (Ủy quyền SIGINT/SIGTERM cho index.js gracefulShutdown)
process.on('exit', cleanupAllProcesses);

module.exports = {
  getCookiesFile,
  YTDLP_EXTRACTOR_ARGS,
  PrioritySemaphore,
  extractionSemaphore,
  streamUrlCache,
  MAX_STREAM_CACHE_SIZE,
  getCachedStreamUrl,
  setCachedStreamUrl,
  markDeadGgcNode,
  getMirrorCandidates,
  applyGgcMirrorFallback,
  resolveDirectStreamUrl,
  isYouTubeCircuitOpen,
  recordYouTubeFailure,
  recordYouTubeSuccess,
  getYouTubeCircuitRemainingMinutes,
  activeProcesses,
  registerProcess,
  killProcess,
  cleanupAllProcesses
};
