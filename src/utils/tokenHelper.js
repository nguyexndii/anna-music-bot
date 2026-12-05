const crypto = require('crypto');
const config = require('../config');

// In-memory global token/PIN store with auto cleanup
global._tokenStore = global._tokenStore || new Map();
global._revokedUsersMap = global._revokedUsersMap || new Map();
const tokenStore = global._tokenStore;

const MAX_TOKEN_STORE_SIZE = 1000;
const MAX_FAILED_IP_SIZE = 2000;

function enforceMapLimit(map, limit) {
  while (map.size >= limit) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    } else {
      break;
    }
  }
}

// Periodic cleanup of expired tokens every 1 minute
if (!global._tokenStoreCleaner) {
  global._tokenStoreCleaner = setInterval(() => {
    const now = Date.now();
    for (const [key, data] of tokenStore.entries()) {
      if (data.exp < now) {
        tokenStore.delete(key);
      }
    }
  }, 60 * 1000);
}

let secretKeySource = config.webJwtSecret || process.env.WEB_JWT_SECRET;
if (!secretKeySource) {
  if (!global._ephemeralSecretKey) {
    global._ephemeralSecretKey = crypto.randomBytes(64).toString('hex');
    console.warn('[TokenHelper Security] Chưa cấu hình WEB_JWT_SECRET trong .env! Đã tự động tạo khóa mật mã ngẫu nhiên 64-byte trong RAM để bảo vệ hệ thống.');
  }
  secretKeySource = global._ephemeralSecretKey;
}

const SECRET_KEY = crypto.createHash('sha256').update(secretKeySource).digest();

/**
 * Tạo Mã PIN 6 số và Token dùng 1 lần (One-Time Token) cho User khi gõ lệnh /web
 * @param {Object} userData - { userId, username, displayName, avatar, guildId, guildName }
 * @param {number} pinExpiryMinutes - Thời hạn mã PIN (mặc định 2 phút)
 * @param {number} sessionExpiryHours - Thời hạn phiên đăng nhập khi đổi mã (mặc định 24 tiếng)
 * @returns {{ token: string, pin: string }}
 */
function generateWebToken(userData, pinExpiryMinutes = 2, sessionExpiryHours = 24) {
  const userIdStr = String(userData.userId);

  // 0. Dọn dẹp các mã một lần cũ của user này
  const now = Date.now();
  for (const [key, val] of tokenStore.entries()) {
    if (val && String(val.userId) === userIdStr) {
      if (val.exp < now || val.isOneTime) {
        tokenStore.delete(key);
      }
    }
  }

  // Thống nhất thời hạn của cả PIN và Link dùng 1 lần là đúng 2 phút (120 giây)
  const pinExp = now + pinExpiryMinutes * 60 * 1000;
  const linkExp = pinExp;

  // 1. Tạo mã PIN 6 số ngẫu nhiên an toàn chuẩn mật mã học (CSPRNG)
  const pin = crypto.randomInt(100000, 1000000).toString();

  // 2. Tạo Mã Dùng 1 Lần cho đường Link Web (One-Time Access Token)
  const oneTimeCode = `otc_${crypto.randomBytes(24).toString('base64url')}`;

  const baseData = {
    userId: String(userData.userId),
    username: userData.username,
    displayName: userData.displayName || userData.username,
    avatar: userData.avatar,
    guildId: String(userData.guildId),
    guildName: userData.guildName || 'Server',
    isAdmin: Boolean(userData.isAdmin),
    sessionExpiryHours,
    iat: now
  };

  // Lưu PIN và OTC vào store, liên kết chéo cặp khóa linkedCode và đánh dấu isOneTime = true
  enforceMapLimit(tokenStore, MAX_TOKEN_STORE_SIZE);
  tokenStore.set(pin, { ...baseData, pin, linkedCode: oneTimeCode, isOneTime: true, exp: pinExp });
  enforceMapLimit(tokenStore, MAX_TOKEN_STORE_SIZE);
  tokenStore.set(oneTimeCode, { ...baseData, pin, linkedCode: pin, isOneTime: true, exp: linkExp });

  return { token: oneTimeCode, pin };
}

/**
 * Tạo/Gia hạn một Session Token HMAC mới (lưu vào thiết bị của user sau khi đổi mã 1 lần)
 * @param {Object} userData
 * @param {number} sessionExpiryHours (mặc định 24 tiếng)
 * @returns {string} HMAC Token
 */
function createSessionToken(userData, sessionExpiryHours = 24) {
  const sessionExp = Date.now() + sessionExpiryHours * 60 * 60 * 1000;
  const sessionPayload = {
    userId: String(userData.userId),
    username: userData.username,
    displayName: userData.displayName || userData.username,
    avatar: userData.avatar,
    guildId: String(userData.guildId),
    guildName: userData.guildName || 'Server',
    isAdmin: Boolean(userData.isAdmin),
    iat: Date.now(),
    exp: sessionExp
  };
  const base64Payload = Buffer.from(JSON.stringify(sessionPayload)).toString('base64url');
  const signature = crypto.createHmac('sha256', SECRET_KEY).update(base64Payload).digest('base64url');
  const token = `${base64Payload}.${signature}`;
  enforceMapLimit(tokenStore, MAX_TOKEN_STORE_SIZE);
  tokenStore.set(token, sessionPayload);
  return token;
}

/**
 * Xác thực PIN 6 số hoặc Token từ Web.
 * Nếu là mã dùng 1 lần (OTC hoặc PIN) và consume = true, mã sẽ bị XÓA HỦY ngay lập tức và trả về sessionToken mới.
 * @param {string|number} tokenOrPin
 * @param {boolean} consume - Có tiêu hủy mã dùng 1 lần hay không
 * @returns {Object|null} Payload nếu hợp lệ, null nếu không hợp lệ
 */
function verifyWebToken(tokenOrPin, consume = false) {
  if (!tokenOrPin) {
    return null;
  }

  const cleanInput = String(tokenOrPin).trim().replace(/\s+/g, '');
  if (!cleanInput) return null;

  // 1. Kiểm tra trong memory store (PIN 6 số hoặc One-Time Token)
  const stored = tokenStore.get(cleanInput);
  if (stored) {
    if (Date.now() > stored.exp) {
      tokenStore.delete(cleanInput);
      return null;
    }

    const revokedAt = global._revokedUsersMap?.get(String(stored.userId)) || 0;
    if (revokedAt && (!stored.iat || stored.iat <= revokedAt)) {
      tokenStore.delete(cleanInput);
      return null;
    }

    if (stored.isOneTime) {
      if (!consume) {
        return null;
      }

      // Tiêu hủy mã 1 lần ngay lập tức và hủy luôn mã liên kết (cặp PIN & OTC)
      tokenStore.delete(cleanInput);
      if (stored.linkedCode && tokenStore.has(stored.linkedCode)) {
        tokenStore.delete(stored.linkedCode);
      }

      // Thông báo cho webSessionManager cập nhật tin nhắn Discord nếu có
      try {
        const { notifyWebSessionSuccess } = require('./webSessionManager');
        notifyWebSessionSuccess(stored.userId, stored.guildId, stored.pin);
      } catch (_) {}

      const sessionToken = createSessionToken(stored, stored.sessionExpiryHours || 24);
      return { ...stored, sessionToken };
    }

    return stored;
  }

  // 2. Fallback kiểm tra HMAC signature nếu là token dài (Session Token đã cấp cho thiết bị)
  if (cleanInput.includes('.')) {
    const [base64Payload, signature] = cleanInput.split('.');
    if (!base64Payload || !signature) return null;

    const expectedSignature = crypto.createHmac('sha256', SECRET_KEY).update(base64Payload).digest('base64url');
    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSignature);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;

    try {
      const payload = JSON.parse(Buffer.from(base64Payload, 'base64url').toString('utf8'));
      if (Date.now() > payload.exp) return null;
      const revokedAt = global._revokedUsersMap?.get(String(payload.userId)) || 0;
      if (revokedAt && (!payload.iat || payload.iat <= revokedAt)) return null;
      return payload;
    } catch (e) {
      return null;
    }
  }

  return null;
}

// Quản lý số lần nhập sai PIN để chống Brute-force vét cạn 6 chữ số
const failedPinAttempts = new Map();

// Tự động dọn dẹp các IP đã hết hạn khóa sau mỗi 5 phút
setInterval(() => {
  const now = Date.now();
  for (const [ip, data] of failedPinAttempts.entries()) {
    if (data.lockedUntil && data.lockedUntil < now) {
      failedPinAttempts.delete(ip);
    }
  }
}, 5 * 60 * 1000);

function getPinAttemptStatus(ip) {
  const cleanIp = String(ip || 'unknown').trim();
  const data = failedPinAttempts.get(cleanIp);
  const now = Date.now();
  if (data && data.lockedUntil > now) {
    const remainingMinutes = Math.ceil((data.lockedUntil - now) / 60000);
    return { locked: true, remainingMinutes };
  }
  return { locked: false, count: data?.count || 0 };
}

function recordPinFailure(ip, inputPin) {
  const cleanIp = String(ip || 'unknown').trim();
  const cleanPin = String(inputPin || '').trim();
  const now = Date.now();
  const current = failedPinAttempts.get(cleanIp);
  const isLockExpired = current && current.lockedUntil > 0 && current.lockedUntil <= now;
  const currentCount = (isLockExpired ? 0 : (current?.count || 0)) + 1;

  if (currentCount >= 5) {
    // Khóa IP kẻ tấn công trong 5 phút mà không làm ảnh hưởng tới các phiên hợp lệ của người dùng khác
    enforceMapLimit(failedPinAttempts, MAX_FAILED_IP_SIZE);
    failedPinAttempts.set(cleanIp, { count: currentCount, lockedUntil: now + 5 * 60 * 1000 });
    return { locked: true, remainingMinutes: 5, remainingAttempts: 0 };
  }

  enforceMapLimit(failedPinAttempts, MAX_FAILED_IP_SIZE);
  failedPinAttempts.set(cleanIp, { count: currentCount, lockedUntil: 0 });
  return { locked: false, remainingAttempts: 5 - currentCount };
}

function clearPinFailures(ip) {
  const cleanIp = String(ip || 'unknown').trim();
  failedPinAttempts.delete(cleanIp);
}

function invalidateUserTokens(userId) {
  if (!userId) return;
  const userIdStr = String(userId);
  if (global._revokedUsersMap) {
    enforceMapLimit(global._revokedUsersMap, 1000);
    global._revokedUsersMap.set(userIdStr, Date.now());
  }
  for (const [key, val] of tokenStore.entries()) {
    if (val && String(val.userId) === userIdStr) {
      tokenStore.delete(key);
    }
  }
}

function signTunnelUrl(tunnelUrl, secret) {
  if (!tunnelUrl || !secret) return '';
  try {
    return crypto
      .createHmac('sha256', String(secret))
      .update(String(tunnelUrl).trim().replace(/\/$/, ''))
      .digest('hex');
  } catch (e) {
    return '';
  }
}

module.exports = {
  generateWebToken,
  createSessionToken,
  verifyWebToken,
  getPinAttemptStatus,
  recordPinFailure,
  clearPinFailures,
  invalidateUserTokens,
  enforceMapLimit,
  signTunnelUrl
};
