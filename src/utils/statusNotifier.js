const { EmbedBuilder, Events } = require('discord.js');

/**
 * Lấy thời gian định dạng chuẩn Việt Nam (Asia/Ho_Chi_Minh)
 */
function getVietnamTime() {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(new Date());
}

/**
 * Định dạng số giây sang dạng ngày, giờ, phút, giây
 */
function formatDuration(seconds) {
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor((seconds / 3600) % 24);
  const d = Math.floor(seconds / 86400);
  const parts = [];
  if (d > 0) parts.push(`${d} ngày`);
  if (h > 0) parts.push(`${h} giờ`);
  if (m > 0) parts.push(`${m} phút`);
  parts.push(`${s} giây`);
  return parts.length > 0 ? parts.join(' ') : '0 giây';
}

const config = require('../config');
const ERROR_LOG_CHANNEL_ID = process.env.ERROR_LOG_CHANNEL_ID || config.errorLogChannelId || '1547449482835394640';

/**
 * Gửi thông báo / cảnh báo lỗi tới Kênh Log (1547449482835394640) kèm tag Admin
 */
async function sendAdminDM(client, adminId, { title, description, color, fields }) {
  if (!client) return;
  const targetAdminId = adminId || config.adminId || '875358286487097395';
  const targetChannelId = ERROR_LOG_CHANNEL_ID;

  try {
    const embed = new EmbedBuilder()
      .setTitle(title)
      .setDescription(description || null)
      .setColor(color)
      .setTimestamp(new Date());

    if (fields && Array.isArray(fields) && fields.length > 0) {
      embed.addFields(fields);
    }

    // Gửi trực tiếp vào Kênh Log 1547449482835394640 kèm tag Admin để Admin nhận thông báo
    let channel = client.channels.cache.get(targetChannelId)
      || await client.channels.fetch(targetChannelId).catch(() => null);

    if (channel && channel.isTextBased && channel.isTextBased()) {
      const mentionText = targetAdminId ? `<@${targetAdminId}>` : '';
      await channel.send({
        content: mentionText || undefined,
        embeds: [embed],
        allowedMentions: targetAdminId ? { users: [targetAdminId] } : { parse: [] }
      }).catch((sendErr) => {
        console.warn(`[StatusNotifier] Không thể gửi vào kênh log ${targetChannelId}:`, sendErr.message);
      });
      console.log(`[StatusNotifier] Đã gửi thông báo ("${title}") tới kênh log ${targetChannelId} và tag Admin ID ${targetAdminId}`);
      return;
    }

    console.warn(`[StatusNotifier] Kênh log ${targetChannelId} không khả dụng hoặc bot không có quyền truy cập.`);
  } catch (err) {
    console.warn('[StatusNotifier Alert Error]:', err.message);
  }
}

const ytdlp = require('yt-dlp-exec');
const path = require('path');
const fs = require('fs');

let lastCookieAlertTime = 0;
const COOKIE_ALERT_COOLDOWN = 6 * 60 * 60 * 1000; // 6 tiếng chống spam kênh log

/**
 * Gửi cảnh báo khi phát hiện Cookie YouTube bị hết hạn hoặc không khả dụng
 */
async function notifyCookieExpired(client, adminId, reason = 'Cookie không hợp lệ hoặc đã bị Google thu hồi') {
  const now = Date.now();
  if (now - lastCookieAlertTime < COOKIE_ALERT_COOLDOWN) {
    return;
  }
  lastCookieAlertTime = now;

  const vnTime = getVietnamTime();
  const cleanReason = String(reason || 'Phiên đăng nhập đã hết hạn').slice(0, 300);

  await sendAdminDM(client, adminId, {
    title: '🍪 [Anna Music Bot] Cảnh Báo: Cookie YouTube Đã Hết Hạn!',
    color: 0xe67e22, // Cam cảnh báo
    description: 'Hệ thống kiểm tra phát hiện file **Cookie YouTube** trên VPS đã hết hạn hoặc bị Google chặn đăng nhập.',
    fields: [
      { name: '⏰ Thời gian phát hiện', value: `\`${vnTime}\` (Giờ VN)`, inline: true },
      { name: '⚠️ Chi tiết lỗi', value: `\`\`\`${cleanReason}\`\`\``, inline: false },
      { name: '💡 Ảnh hưởng', value: 'Tính năng YouTube Mix, gợi ý bài hát cá nhân hóa và một số bài YouTube có thể bị chậm hoặc không phát được.', inline: false },
      { name: '🛠️ Hướng dẫn cập nhật', value: '1. Mở trình duyệt chứa tài khoản clone.\n2. Dùng tiện ích xuất file cookie mới (đuôi `.txt`).\n3. Upload đè file cookie mới lên VPS (`/root/anna-music-bot/youtube.cookies`) và restart bot.', inline: false }
    ]
  });
}

/**
 * Kiểm tra thực tế xem cookie YouTube trên VPS có còn hợp lệ hay không
 */
async function checkYouTubeCookieHealth(client, adminId) {
  try {
    const musicManager = require('../structures/MusicManager');
    if (musicManager && musicManager.queues) {
      let isAnyPlaying = false;
      for (const [, q] of musicManager.queues.entries()) {
        if (q?.currentSong && q?.player?.state?.status === 'playing') {
          isAnyPlaying = true;
          break;
        }
      }
      if (isAnyPlaying) {
        console.log('[Cookie Checker] Bot đang phát nhạc ổn định, tạm hoãn test cookie để không chiếm dụng CPU 1 core.');
        return true;
      }
    }
  } catch (e) {}

  const cookiePath = process.env.YTDLP_COOKIES_FILE || '/root/anna-music-bot/youtube.cookies';
  const bakPath = cookiePath + '.bak';

  if (!fs.existsSync(cookiePath)) {
    if (fs.existsSync(bakPath) && fs.statSync(bakPath).size > 100) {
      console.log(`[Cookie Checker Auto-Heal] Khôi phục file cookie bị thiếu từ: ${bakPath}`);
      try {
        fs.copyFileSync(bakPath, cookiePath);
        fs.chmodSync(cookiePath, 0o444);
      } catch (e) {}
    } else {
      console.warn(`[Cookie Checker] Không tìm thấy file cookie tại: ${cookiePath}`);
      await notifyCookieExpired(client, adminId, `Không tìm thấy file cookie tại đường dẫn: ${cookiePath}`);
      return false;
    }
  }

  try {
    const stat = fs.statSync(cookiePath);
    if (!stat.isFile() || stat.size < 100) {
      if (fs.existsSync(bakPath) && fs.statSync(bakPath).size > 100) {
        console.log(`[Cookie Checker Auto-Heal] Khôi phục file cookie bị 0 byte từ: ${bakPath}`);
        fs.chmodSync(cookiePath, 0o666);
        fs.copyFileSync(bakPath, cookiePath);
        fs.chmodSync(cookiePath, 0o444);
      } else {
        console.warn(`[Cookie Checker] File cookie bị rỗng hoặc không đúng định dạng (kích thước: ${stat.size} bytes)`);
        return false;
      }
    }
  } catch (e) {
    return false;
  }

  try {
    const testUrl = 'https://www.youtube.com/watch?v=kJQP7kiw5Fk&list=RDkJQP7kiw5Fk';
    const res = await ytdlp('', {
      dumpSingleJson: true,
      flatPlaylist: true,
      playlistEnd: 2,
      cookies: cookiePath,
      noWarnings: true,
      '--': [testUrl]
    });

    if (res && res.entries && res.entries.length > 0) {
      console.log(`[Cookie Checker] Cookie YouTube đang hoạt động tốt (${res.entries.length} items verified)`);
      return true;
    } else {
      throw new Error('YouTube Mix không trả về danh sách bài hát (Có thể cookie bị chặn)');
    }
  } catch (err) {
    const errMsg = err.message || String(err);
    console.warn('[Cookie Checker Warning]: Cookie YouTube kiểm tra thất bại:', errMsg);

    // Kiểm tra chính xác các dấu hiệu cookie bị chết / hết hạn thực sự (tránh false-positive từ tên cờ --cookies)
    const isActualCookieIssue = /(?:sign in to confirm|confirm you(?:'|re|\s*are)\s*not\s*a\s*bot|this content isn(?:'|t)\s*available|bot verification|cookie.*(?:expired|invalid)|(?:expired|invalid).*cookie|login\s*required|http error 429)/i.test(errMsg);
    if (isActualCookieIssue) {
      await notifyCookieExpired(client, adminId, errMsg);
    }
    return false;
  }
}

/**
 * Khởi tạo bộ giám sát trạng thái và tự động thông báo qua Kênh Log Lỗi
 * @param {import('discord.js').Client} client 
 * @param {Object} options 
 * @param {string} options.adminId ID tài khoản Admin để tag thông báo
 * @param {string} options.botName Tên định danh của bot
 * @param {string} options.platform Nền tảng hosting (vd: VPS Ubuntu, Discloud)
 */
function initStatusNotifier(client, options = {}) {
  const {
    adminId = '875358286487097395',
    botName = 'Anna Music Bot',
    platform = 'VPS Ubuntu (PM2)'
  } = options;

  let isShuttingDown = false;
  let lastDisconnectAlert = 0;
  let disconnectTime = 0; // Biến lưu thời gian bắt đầu rớt mạng

  // 1. Khi Bot đã sẵn sàng và Online
  client.once(Events.ClientReady, async () => {
    // Đợi 2 giây để các kết nối ổn định và ping sẵn sàng
    setTimeout(async () => {
      try {
        const vnTime = getVietnamTime();
        const ping = client.ws?.ping != null ? `${client.ws.ping}ms` : 'Đang đo...';
        const memMB = Math.round(process.memoryUsage().rss / 1024 / 1024);
        const guildCount = client.guilds?.cache?.size || 0;

        await sendAdminDM(client, adminId, {
          title: `🟢 [${botName}] Đã Online Trở Lại`,
          color: 0x2ecc71, // Green
          fields: [
            { name: '⏰ Thời gian', value: `\`${vnTime}\` (Giờ VN)`, inline: true },
            { name: '⚡ Ping Gateway', value: `\`${ping}\``, inline: true },
            { name: '🖥️ Nền tảng', value: `\`${platform}\``, inline: true },
            { name: '💾 RAM', value: `\`${memMB} MB\``, inline: true },
            { name: '🌐 Máy chủ', value: `\`${guildCount} servers\``, inline: true },
            { name: '📋 Trạng thái', value: 'Sẵn sàng phục vụ 24/7!', inline: false }
          ]
        });
      } catch (e) {
        console.warn('[StatusNotifier Ready Alert Error]:', e.message);
      }
    }, 2000);
  });

  // 2. Ghi nhận khi mất kết nối Gateway
  client.on(Events.ShardDisconnect, async (event, shardId) => {
    disconnectTime = Date.now();
    // Tạm hoãn thông báo ngay lúc này để tránh spam rớt mạng lặt vặt.
    // Nếu rớt thật thì hàm bên dưới (ShardResume) sẽ báo kèm tổng thời gian sập.
  });

  // 3. Thông báo khi phục hồi phiên kết nối thành công (Shard Resume)
  client.on(Events.ShardResume, async (shardId, replayedEvents) => {
    const now = Date.now();
    const downtimeMs = disconnectTime > 0 ? (now - disconnectTime) : 0;
    
    // BỘ LỌC CHỐNG SPAM: Nếu rớt mạng dưới 15 giây (mạng chớp nháy/bảo trì siêu tốc), bỏ qua.
    if (downtimeMs < 15000) {
      console.log(`[StatusNotifier] Đã bỏ qua 1 tin nhắn spam rớt mạng (${Math.round(downtimeMs/1000)}s)`);
      return; 
    }

    const vnTime = getVietnamTime();
    const downtimeStr = formatDuration(downtimeMs / 1000);
    
    await sendAdminDM(client, adminId, {
      title: `🔄 [${botName}] Đã Khôi Phục Kết Nối Gateway`,
      color: 0x3498db, // Blue
      description: `Hệ thống vừa bị gián đoạn mạng và đã tự động kết nối lại.`,
      fields: [
        { name: '⏰ Khôi phục lúc', value: `\`${vnTime}\` (Giờ VN)`, inline: true },
        { name: '⏳ Tổng thời gian sập', value: `\`${downtimeStr}\``, inline: true }
      ]
    });
    disconnectTime = 0; // Reset
  });

  // 4. Xử lý Shutdown / Tắt Bot / Restart (Được quản lý tập trung từ src/index.js)
  // 5. Cảnh báo khi gặp ngoại lệ nghiêm trọng (Crash)
  process.on('uncaughtException', async (err) => {
    if (err.code === 'EPIPE' || err.code === 'ECONNRESET') return;
    console.error('[Uncaught Exception]', err);

    const vnTime = getVietnamTime();
    const errMsg = (err.message || String(err)).slice(0, 500);

    const sendPromise = sendAdminDM(client, adminId, {
      title: `💥 [${botName}] Gặp Lỗi Nghiêm Trọng (Crash)`,
      color: 0xe74c3c,
      fields: [
        { name: '⏰ Thời gian xảy ra', value: `\`${vnTime}\` (Giờ VN)`, inline: true },
        { name: '❌ Chi tiết lỗi', value: `\`\`\`${errMsg}\`\`\``, inline: false },
        { name: '🖥️ Nền tảng', value: `\`${platform}\``, inline: true }
      ]
    });

    await Promise.race([
      sendPromise,
      new Promise((resolve) => setTimeout(resolve, 2500))
    ]).catch(() => {});
  });

  // 6. Lập lịch tự động kiểm tra sức khỏe Cookie YouTube
  // Kiểm tra lần đầu sau 90 giây khi bot và âm thanh đã ổn định hoàn toàn
  setTimeout(() => {
    checkYouTubeCookieHealth(client, adminId).catch(() => {});
  }, 90000);

  // Kiểm tra định kỳ mỗi 6 giờ
  setInterval(() => {
    checkYouTubeCookieHealth(client, adminId).catch(() => {});
  }, 6 * 60 * 60 * 1000);

  // 7. Lập lịch tự động giám sát Web Player (/web) & Cloudflare Tunnel
  // Làm mới cache Tunnel URL bất đồng bộ ngay khi khởi động và định kỳ mỗi 60 giây
  refreshActiveTunnelUrlAsync().catch(() => {});
  setInterval(() => {
    refreshActiveTunnelUrlAsync().catch(() => {});
  }, 60 * 1000);

  // Kiểm tra sức khỏe Web Player lần đầu sau 30 giây, sau đó kiểm tra định kỳ mỗi 5 phút
  setTimeout(() => {
    checkWebPlayerHealth(client, adminId).catch(() => {});
    checkTunnelUrlChange(client, adminId).catch(() => {});
  }, 30000);

  setInterval(() => {
    checkWebPlayerHealth(client, adminId).catch(() => {});
    checkTunnelUrlChange(client, adminId).catch(() => {});
  }, 5 * 60 * 1000);
}

/**
 * Đọc tối đa bytes cuối cùng của file log để tiết kiệm RAM, tránh đọc cả file lớn.
 * Nâng bộ đệm mặc định lên 512KB (đủ bao quát các log ngắt kết nối kéo dài nhiều ngày).
 */
function readLastBytesSync(filePath, maxBytes = 524288) {
  try {
    if (!filePath || typeof filePath !== 'string' || !fs.existsSync(filePath)) return '';
    const fd = fs.openSync(filePath, 'r');
    try {
      const stat = fs.fstatSync(fd);
      const fileSize = stat.size;
      if (fileSize === 0) return '';
      const bytesToRead = Math.min(fileSize, maxBytes);
      const buffer = Buffer.alloc(bytesToRead);
      const position = fileSize - bytesToRead;
      fs.readSync(fd, buffer, 0, bytesToRead, position);
      return buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return '';
  }
}

/**
 * Đọc tối đa bytes đầu tiên của file log (nơi Cloudflare Tunnel in banner khởi tạo ban đầu).
 */
function readFirstBytesSync(filePath, maxBytes = 65536) {
  try {
    if (!filePath || typeof filePath !== 'string' || !fs.existsSync(filePath)) return '';
    const fd = fs.openSync(filePath, 'r');
    try {
      const stat = fs.fstatSync(fd);
      const fileSize = stat.size;
      if (fileSize === 0) return '';
      const bytesToRead = Math.min(fileSize, maxBytes);
      const buffer = Buffer.alloc(bytesToRead);
      fs.readSync(fd, buffer, 0, bytesToRead, 0);
      return buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return '';
  }
}

/**
 * Gửi thông báo khi bot đang tắt an toàn
 */
async function notifyBotShutdown(client, adminId = null, signal = 'SIGTERM') {
  if (!client) return;
  const targetAdminId = adminId || config.adminId || '875358286487097395';
  const vnTime = getVietnamTime();
  const uptimeStr = formatDuration(process.uptime());

  const sendPromise = sendAdminDM(client, targetAdminId, {
    title: '🔴 [Anna Music Bot] Đang Tắt / Ngoại Tuyến (Shutdown)',
    color: 0xe74c3c, // Red
    fields: [
      { name: '⏰ Thời gian out', value: `\`${vnTime}\` (Giờ VN)`, inline: true },
      { name: '⏱️ Thời gian đã chạy (Uptime)', value: `\`${uptimeStr}\``, inline: true },
      { name: '🛑 Lý do', value: `Tín hiệu dừng hệ điều hành (\`${signal}\`)`, inline: false },
      { name: '🖥️ Nền tảng', value: 'VPS Ubuntu (PM2)', inline: true }
    ]
  });

  await Promise.race([
    sendPromise,
    new Promise((resolve) => setTimeout(resolve, 2000))
  ]).catch(() => {});
}

let isWebDown = false;
let lastWebAlertTime = 0;
const WEB_ALERT_COOLDOWN = 60 * 60 * 1000; // 1 tiếng cảnh báo 1 lần nếu vẫn lỗi để tránh spam kênh log

/**
 * Kiểm tra trạng thái hoạt động thực tế của Web Player proxy
 */
async function checkWebPlayerHealth(client, adminId) {
  const currentTunnel = getActiveTunnelUrl();
  const secret = config.webJwtSecret || '';
  const crypto = require('crypto');
  const sig = currentTunnel && secret ? crypto.createHmac('sha256', secret).update(currentTunnel.trim().replace(/\/$/, '')).digest('hex') : '';

  const headers = {};
  if (currentTunnel) {
    headers['x-vps-tunnel'] = currentTunnel;
    if (sig) headers['x-vps-tunnel-sig'] = sig;
  }

  try {
    let isHealthy = false;

    // 1. Kiểm tra trực tiếp qua Cloudflare Tunnel thực tế của VPS (chuẩn xác nhất)
    if (currentTunnel) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);
        const tunnelRes = await fetch(`${currentTunnel}/health`, { signal: controller.signal });
        clearTimeout(timeout);
        if (tunnelRes.ok) {
          isHealthy = true;
        }
      } catch (tErr) {}
    }

    // 2. Nếu kiểm tra tunnel chưa thành công, thử kiểm tra qua domain gateway pages.dev
    if (!isHealthy) {
      const webHealthUrl = 'https://anna-music-bot-ui.pages.dev/api/health';
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const res = await fetch(webHealthUrl, { headers, signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok) {
        isHealthy = true;
      }
    }

    if (isHealthy) {
      if (isWebDown) {
        isWebDown = false;
        const vnTime = getVietnamTime();
        await sendAdminDM(client, adminId, {
          title: '🟢 [Anna Music Bot] Web Player Đã Khôi Phục Kết Nối!',
          color: 0x2ecc71,
          description: 'Giao diện **Web Player** (`/web`) đã kết nối thành công tới bot và hoạt động bình thường trở lại.',
          fields: [
            { name: '⏰ Thời gian khôi phục', value: `\`${vnTime}\` (Giờ VN)`, inline: true },
            { name: '🌐 Địa chỉ Web', value: 'https://anna-music-bot-ui.pages.dev', inline: false }
          ]
        });
      }
      return true;
    } else {
      throw new Error('Cả Cloudflare Tunnel và Web Gateway đều không phản hồi');
    }
  } catch (err) {
    const now = Date.now();
    if (!isWebDown || (now - lastWebAlertTime >= WEB_ALERT_COOLDOWN)) {
      isWebDown = true;
      lastWebAlertTime = now;
      const vnTime = getVietnamTime();
      await sendAdminDM(client, adminId, {
        title: '⚠️ [Anna Music Bot] Cảnh Báo: Web Player (/web) Bị Mất Kết Nối!',
        color: 0xe74c3c,
        description: 'Hệ thống giám sát phát hiện trang điều khiển Web Player không thể kết nối tới bot (Lỗi 502 hoặc Timeout).',
        fields: [
          { name: '⏰ Thời gian phát hiện', value: `\`${vnTime}\` (Giờ VN)`, inline: true },
          { name: '⚠️ Chi tiết lỗi', value: `\`\`\`${err.message || String(err)}\`\`\``, inline: false },
          { name: '💡 Nguyên nhân thường gặp', value: '1. Tiến trình Express server trên VPS bị dừng hoặc quá tải.\n2. Cloudflare Tunnel ngắt kết nối hoặc chưa cập nhật.', inline: false },
          { name: '🛠️ Hướng dẫn xử lý', value: `1. Kiểm tra VPS: \`pm2 list\` và \`pm2 logs anna-music-bot\`\n2. Thử truy cập trực tiếp: \`${process.env.VPS_HEALTH_URL || 'trực tiếp trên VPS (cổng 3000)/health'}\``, inline: false }
        ]
      });
    }
    return false;
  }
}

const DEAD_TUNNEL_DOMAINS = [
  'asking-grain-result-knew.trycloudflare.com',
  'difficulties-proudly-animals-ryan.trycloudflare.com',
  'pockets-morrison-sells-nurse'
];

/**
 * Kiểm tra xem URL tunnel có hợp lệ và không nằm trong danh sách domain chết
 */
function isCleanTunnelUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim().replace(/\/$/, '');
  if (!/^https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/i.test(trimmed)) return false;
  if (trimmed.includes('127.0.0.1') || trimmed.includes('localhost') || trimmed.includes('0.0.0.0')) return false;
  for (const dead of DEAD_TUNNEL_DOMAINS) {
    if (trimmed.includes(dead)) return false;
  }
  return true;
}

let currentKnownTunnelUrl = '';
let cachedTunnelUrl = '';
let isRefreshingTunnelUrl = false;

async function readLastBytesAsync(filePath, maxBytes = 524288) {
  let fh = null;
  try {
    fh = await fs.promises.open(filePath, 'r');
    const stat = await fh.stat();
    const fileSize = stat.size;
    if (fileSize === 0) return '';
    const bytesToRead = Math.min(fileSize, maxBytes);
    const buffer = Buffer.alloc(bytesToRead);
    const position = fileSize - bytesToRead;
    await fh.read(buffer, 0, bytesToRead, position);
    return buffer.toString('utf8');
  } catch (e) {
    return '';
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function readFirstBytesAsync(filePath, maxBytes = 65536) {
  let fh = null;
  try {
    fh = await fs.promises.open(filePath, 'r');
    const stat = await fh.stat();
    const fileSize = stat.size;
    if (fileSize === 0) return '';
    const bytesToRead = Math.min(fileSize, maxBytes);
    const buffer = Buffer.alloc(bytesToRead);
    await fh.read(buffer, 0, bytesToRead, 0);
    return buffer.toString('utf8');
  } catch (e) {
    return '';
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function refreshActiveTunnelUrlAsync() {
  if (process.env.TUNNEL_URL && isCleanTunnelUrl(process.env.TUNNEL_URL)) {
    cachedTunnelUrl = process.env.TUNNEL_URL.trim().replace(/\/$/, '');
    return cachedTunnelUrl;
  }
  if (isRefreshingTunnelUrl) return cachedTunnelUrl;
  isRefreshingTunnelUrl = true;

  try {
    const candidateUrlFiles = [
      process.env.TUNNEL_URL_FILE,
      process.env.ACTIVE_TUNNEL_FILE,
      path.resolve(__dirname, '../../data/active_tunnel.url'),
      path.resolve(process.cwd(), 'data/active_tunnel.url'),
      path.resolve(process.cwd(), 'anna/anna-music-bot/data/active_tunnel.url'),
      path.resolve(__dirname, '../../../../data/active_tunnel.url'),
      '/root/anna-music-bot/data/active_tunnel.url',
      '/root/data/active_tunnel.url'
    ].filter(Boolean);

    const logFiles = [
      process.env.TUNNEL_LOG_FILE,
      '/root/.pm2/logs/anna-tunnel-error.log',
      '/root/.pm2/logs/anna-tunnel-out.log',
      path.join(process.env.HOME || process.env.USERPROFILE || '', '.pm2/logs/anna-tunnel-error.log'),
      path.join(process.env.HOME || process.env.USERPROFILE || '', '.pm2/logs/anna-tunnel-out.log')
    ].filter(Boolean);

    let latestFromLog = '';
    for (const logPath of logFiles) {
      try {
        const stat = await fs.promises.stat(logPath).catch(() => null);
        if (!stat || !stat.isFile()) continue;

        const tailContent = await readLastBytesAsync(logPath, 524288);
        let matches = [...tailContent.matchAll(/https:\/\/[a-zA-Z0-9.-]+\.trycloudflare\.com/gi)];

        if ((!matches || matches.length === 0) && stat.size > 524288) {
          const headContent = await readFirstBytesAsync(logPath, 65536);
          matches = [...headContent.matchAll(/https:\/\/[a-zA-Z0-9.-]+\.trycloudflare\.com/gi)];
        }

        if (matches && matches.length > 0) {
          for (let i = matches.length - 1; i >= 0; i--) {
            const candidate = matches[i][0];
            if (isCleanTunnelUrl(candidate)) {
              latestFromLog = candidate.replace(/\/$/, '');
              break;
            }
          }
        }
        if (latestFromLog) break;
      } catch (e) {}
    }

    if (latestFromLog) {
      cachedTunnelUrl = latestFromLog;
      for (const filePath of candidateUrlFiles) {
        try {
          const dir = path.dirname(filePath);
          const dirStat = await fs.promises.stat(dir).catch(() => null);
          if (dirStat && dirStat.isDirectory()) {
            const currentContent = await fs.promises.readFile(filePath, 'utf8').then(s => s.trim()).catch(() => '');
            if (currentContent !== latestFromLog) {
              await fs.promises.writeFile(filePath, latestFromLog + '\n', 'utf8');
            }
          }
        } catch (e) {}
      }
      return cachedTunnelUrl;
    }

    for (const filePath of candidateUrlFiles) {
      try {
        const rawContent = await fs.promises.readFile(filePath, 'utf8').then(s => s.trim()).catch(() => '');
        if (!rawContent) continue;
        const lines = rawContent.split(/\r?\n/);
        for (const line of lines) {
          const match = line.match(/https:\/\/[a-zA-Z0-9.-]+\.trycloudflare\.com/i)
            || line.match(/https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?/i);
          if (match && isCleanTunnelUrl(match[0])) {
            cachedTunnelUrl = match[0].replace(/\/$/, '');
            return cachedTunnelUrl;
          }
        }
      } catch (e) {}
    }
  } finally {
    isRefreshingTunnelUrl = false;
  }

  return cachedTunnelUrl;
}

/**
 * Trả về URL Tunnel từ bộ nhớ RAM (0ms, không chặn Event Loop Node.js khi đang phát nhạc).
 * Tự động kích hoạt làm mới bất đồng bộ nếu RAM cache chưa khởi tạo.
 */
function getActiveTunnelUrl() {
  if (process.env.TUNNEL_URL && isCleanTunnelUrl(process.env.TUNNEL_URL)) {
    return process.env.TUNNEL_URL.trim().replace(/\/$/, '');
  }
  if (cachedTunnelUrl) {
    return cachedTunnelUrl;
  }

  // Fallback siêu nhẹ lần đầu tiên đọc file active_tunnel.url nhỏ (<100 byte) và kích hoạt quét async
  try {
    const primaryFile = process.env.TUNNEL_URL_FILE || path.resolve(__dirname, '../../data/active_tunnel.url');
    if (fs.existsSync(primaryFile)) {
      const raw = fs.readFileSync(primaryFile, 'utf8').trim();
      const match = raw.match(/https:\/\/[a-zA-Z0-9.-]+\.trycloudflare\.com/i)
        || raw.match(/https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?/i);
      if (match && isCleanTunnelUrl(match[0])) {
        cachedTunnelUrl = match[0].replace(/\/$/, '');
      }
    }
  } catch (e) {}

  refreshActiveTunnelUrlAsync().catch(() => {});
  return cachedTunnelUrl;
}

/**
 * Theo dõi và thông báo khi Cloudflare Tunnel trên VPS đổi subdomain ngẫu nhiên
 */
async function checkTunnelUrlChange(client, adminId) {
  try {
    const latestUrl = await refreshActiveTunnelUrlAsync();
    if (latestUrl && isCleanTunnelUrl(latestUrl)) {
      if (!currentKnownTunnelUrl) {
        currentKnownTunnelUrl = latestUrl;
      } else if (currentKnownTunnelUrl !== latestUrl) {
        const oldUrl = currentKnownTunnelUrl;
        currentKnownTunnelUrl = latestUrl;
        const vnTime = getVietnamTime();

        // Tự động ghi đè URL mới vào active_tunnel.url
        try {
          const targetFile = path.resolve(__dirname, '../../data/active_tunnel.url');
          fs.writeFileSync(targetFile, latestUrl + '\n', 'utf8');
        } catch (_) {}

        await sendAdminDM(client, adminId, {
          title: '🔄 [Anna Music Bot] Cloudflare Tunnel Vừa Cấp URL Mới!',
          color: 0x3498db,
          description: 'Tiến trình `anna-tunnel` trên VPS vừa khởi động lại hoặc Cloudflare đã cấp phát một subdomain mới.',
          fields: [
            { name: '⏰ Thời gian phát hiện', value: `\`${vnTime}\` (Giờ VN)`, inline: true },
            { name: '🌐 URL Tunnel mới', value: `\`${latestUrl}\``, inline: false },
            { name: '⏮️ URL cũ', value: `\`${oldUrl}\``, inline: false },
            { name: '💡 Tình trạng', value: 'Hệ thống đã tự động cập nhật URL mới vào file active_tunnel.url và đồng bộ Web Player.', inline: false }
          ]
        });
      }
    }
  } catch (err) {
    console.warn('[Tunnel Checker Warning]:', err.message);
  }
}

module.exports = {
  initStatusNotifier,
  sendAdminDM,
  getVietnamTime,
  checkYouTubeCookieHealth,
  notifyCookieExpired,
  notifyBotShutdown,
  checkWebPlayerHealth,
  checkTunnelUrlChange,
  getActiveTunnelUrl
};
