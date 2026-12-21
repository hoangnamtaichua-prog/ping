import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const PORT = Number(process.env.PING_PORT || 8100);
const HOST = process.env.PING_HOST || "127.0.0.1";
const DB_PATH = process.env.PING_DB_PATH || "/root/.gemini/antigravity-cli/scratch/ping/apps/server/ping.db";
const BOT_TOKEN = process.env.BOT_TOKEN || "";

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  email TEXT UNIQUE COLLATE NOCASE,
  telegram_id TEXT UNIQUE,
  password_hash TEXT,
  password_salt TEXT,
  public_key TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('direct', 'group', 'escrow', 'bot')),
  title TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_members (
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  unread INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_id INTEGER REFERENCES users(id),
  sender_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  text TEXT,
  amount TEXT,
  asset TEXT DEFAULT 'USDC',
  note TEXT,
  tx_hash TEXT,
  balance_id TEXT,
  shares_total INTEGER,
  shares_claimed INTEGER DEFAULT 0,
  goal REAL,
  collected REAL DEFAULT 0,
  claimed_by TEXT,
  created_at TEXT NOT NULL
);
`);

// --- Helpers ---
function nowIso() {
  return new Date().toISOString();
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { hash, salt };
}

function verifyPassword(password, salt, expectedHash) {
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(derived, "hex"), Buffer.from(expectedHash, "hex"));
}

function validateTelegramInitData(initData, botToken) {
  if (!botToken || !initData) return { valid: false };
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { valid: false };
  params.delete("hash");
  const dataCheck = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const computed = crypto.createHmac("sha256", secretKey).update(dataCheck).digest("hex");
  if (computed.length !== hash.length) return { valid: false };
  const ok = crypto.timingSafeEqual(Buffer.from(computed, "hex"), Buffer.from(hash, "hex"));
  if (!ok) return { valid: false };
  let user = null;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    return { valid: false };
  }
  return user && user.id ? { valid: true, user } : { valid: false };
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)").run(
    token,
    userId,
    nowIso()
  );
  return token;
}

function getAuthUser(req, urlObj) {
  const auth = req.headers.authorization || "";
  const headerToken = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const token = headerToken || urlObj.searchParams.get("token") || "";
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.email, u.telegram_id, u.public_key, u.created_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`
    )
    .get(token);
  return row ? { ...row, token } : null;
}

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    email: u.email || null,
    telegramId: u.telegram_id || null,
    publicKey: u.public_key || null,
    createdAt: u.created_at,
  };
}

function seedWelcomeChat(userId, displayName) {
  const chat = db
    .prepare("INSERT INTO chats (kind, title, created_by, created_at) VALUES ('bot', 'Ping Vault', ?, ?)")
    .run(userId, nowIso());
  const chatId = Number(chat.lastInsertRowid);
  db.prepare("INSERT INTO chat_members (chat_id, user_id, unread) VALUES (?, ?, 1)").run(
    chatId,
    userId
  );
  db.prepare(
    `INSERT INTO messages (chat_id, sender_id, sender_name, kind, text, created_at)
     VALUES (?, NULL, 'Ping Vault', 'text', ?, ?)`
  ).run(
    chatId,
    `Welcome, ${displayName}! You're live on Ping USDC Messenger. Tap "New Chat" to message anyone by @username or email, or attach instant USDC drops right inside any chat.`,
    nowIso()
  );
  db.prepare(
    `INSERT INTO messages (chat_id, sender_id, sender_name, kind, amount, asset, note, created_at)
     VALUES (?, NULL, 'Ping Vault', 'drop', '25.00', 'USDC', 'Welcome testnet drop', ?)`
  ).run(chatId, nowIso());
}

// --- Real-time SSE hub ---
const sseClients = new Map(); // userId -> Set<res>

function addSse(userId, res) {
  if (!sseClients.has(userId)) sseClients.set(userId, new Set());
  sseClients.get(userId).add(res);
}

function removeSse(userId, res) {
  const set = sseClients.get(userId);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) sseClients.delete(userId);
}

function broadcastToUsers(userIds, event, payload) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const uid of userIds) {
    const set = sseClients.get(uid);
    if (!set) continue;
    for (const res of set) {
      try {
        res.write(data);
      } catch {
        set.delete(res);
      }
    }
  }
}

function getChatMemberIds(chatId) {
  return db
    .prepare("SELECT user_id FROM chat_members WHERE chat_id = ?")
    .all(chatId)
    .map((r) => r.user_id);
}

function serializeMessage(m) {
  return {
    id: m.id,
    chatId: m.chat_id,
    senderId: m.sender_id,
    senderName: m.sender_name,
    kind: m.kind,
    text: m.text || undefined,
    amount: m.amount || undefined,
    asset: m.asset || "USDC",
    note: m.note || undefined,
    txHash: m.tx_hash || undefined,
    balanceId: m.balance_id || undefined,
    sharesTotal: m.shares_total ?? undefined,
    sharesClaimed: m.shares_claimed ?? 0,
    goal: m.goal ?? undefined,
    collected: m.collected ?? 0,
    claimedBy: m.claimed_by ? JSON.parse(m.claimed_by) : [],
    createdAt: m.created_at,
  };
}

function listUserChats(userId) {
  const rows = db
    .prepare(
      `SELECT c.id, c.kind, c.title, c.created_at, cm.unread
       FROM chat_members cm JOIN chats c ON c.id = cm.chat_id
       WHERE cm.user_id = ?
       ORDER BY c.id DESC`
    )
    .all(userId);

  return rows.map((c) => {
    const members = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.public_key
         FROM chat_members cm JOIN users u ON u.id = cm.user_id
         WHERE cm.chat_id = ?`
      )
      .all(c.id);
    const peer = c.kind === "direct" ? members.find((m) => m.id !== userId) : null;
    const title = c.kind === "direct" && peer ? peer.display_name : c.title || "Chat";
    const handle =
      c.kind === "direct" && peer
        ? `@${peer.username}`
        : c.kind === "bot"
          ? "@ping_usdc_bot"
          : `${members.length} members · Soroban Escrow`;
    const initials = title
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase() || "")
      .join("") || "P";
    const lastRow = db
      .prepare("SELECT * FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT 1")
      .get(c.id);
    return {
      id: c.id,
      kind: c.kind,
      title,
      handle,
      initials,
      unread: c.unread,
      peerPublicKey: peer?.public_key || null,
      lastMessage: lastRow ? serializeMessage(lastRow) : null,
      createdAt: c.created_at,
    };
  });
}

// --- HTTP helpers ---
function setCors(req, res) {
  const origin = req.headers.origin || "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 256_000) {
        req.destroy();
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

// --- Rate limit (lightweight in-memory) ---
const authHits = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const arr = (authHits.get(ip) || []).filter((t) => now - t < 60_000);
  if (arr.length >= 25) {
    authHits.set(ip, arr);
    return true;
  }
  arr.push(now);
  authHits.set(ip, arr);
  return false;
}

const server = http.createServer(async (req, res) => {
  setCors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const p = urlObj.pathname;
  const ip = req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "unknown";

  try {
    if (req.method === "GET" && p === "/health") {
      const users = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
      const messages = db.prepare("SELECT COUNT(*) AS c FROM messages").get().c;
      return sendJson(res, 200, {
        status: "ok",
        service: "ping-messenger-api",
        users,
        messages,
        uptimeSec: Math.floor(process.uptime()),
      });
    }

    // --- Email Register ---
    if (req.method === "POST" && p === "/api/auth/register") {
      if (isRateLimited(ip)) return sendJson(res, 429, { error: "Too many requests" });
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const rawUser = String(body.username || "").trim().toLowerCase().replace(/^@/, "");
      const displayName = String(body.displayName || rawUser || "Ping User").trim().slice(0, 48);
      const publicKey = body.publicKey ? String(body.publicKey).trim() : null;

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { error: "Enter a valid email address" });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: "Password must be at least 6 characters" });
      }
      if (!/^[a-z0-9_]{3,24}$/.test(rawUser)) {
        return sendJson(res, 400, {
          error: "Username must be 3–24 chars (letters, numbers, underscore)",
        });
      }
      if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
        return sendJson(res, 409, { error: "Email already registered" });
      }
      if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(rawUser)) {
        return sendJson(res, 409, { error: "Username already taken" });
      }

      const { hash, salt } = hashPassword(password);
      const ins = db
        .prepare(
          `INSERT INTO users (username, display_name, email, password_hash, password_salt, public_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(rawUser, displayName, email, hash, salt, publicKey, nowIso());
      const userId = Number(ins.lastInsertRowid);
      seedWelcomeChat(userId, displayName);
      const token = createSession(userId);
      const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
      return sendJson(res, 201, { token, user: publicUser(user) });
    }

    // --- Email Login ---
    if (req.method === "POST" && p === "/api/auth/login") {
      if (isRateLimited(ip)) return sendJson(res, 429, { error: "Too many requests" });
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
      if (!user || !user.password_hash || !verifyPassword(password, user.password_salt, user.password_hash)) {
        return sendJson(res, 401, { error: "Invalid email or password" });
      }
      if (body.publicKey && !user.public_key) {
        db.prepare("UPDATE users SET public_key = ? WHERE id = ?").run(String(body.publicKey), user.id);
        user.public_key = String(body.publicKey);
      }
      const token = createSession(user.id);
      return sendJson(res, 200, { token, user: publicUser(user) });
    }

    // --- Telegram Mini App Login ---
    if (req.method === "POST" && p === "/api/auth/telegram") {
      if (isRateLimited(ip)) return sendJson(res, 429, { error: "Too many requests" });
      const body = await readBody(req);
      const initData = String(body.initData || "");
      const publicKey = body.publicKey ? String(body.publicKey).trim() : null;
      if (!BOT_TOKEN) {
        return sendJson(res, 503, { error: "Telegram auth requires BOT_TOKEN on the server. Use Email sign-in." });
      }
      const check = validateTelegramInitData(initData, BOT_TOKEN);
      if (!check.valid) return sendJson(res, 401, { error: "Invalid Telegram initData signature" });

      const tgId = String(check.user.id);
      let user = db.prepare("SELECT * FROM users WHERE telegram_id = ?").get(tgId);
      if (!user) {
        const base = (check.user.username || `tg_${tgId}`).toLowerCase().replace(/[^a-z0-9_]/g, "");
        let username = base.slice(0, 20) || `tg_${tgId}`;
        if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) {
          username = `${username}_${tgId.slice(-4)}`;
        }
        const displayName = [check.user.first_name, check.user.last_name].filter(Boolean).join(" ") || username;
        const ins = db
          .prepare(
            `INSERT INTO users (username, display_name, telegram_id, public_key, created_at)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(username, displayName, tgId, publicKey, nowIso());
        const userId = Number(ins.lastInsertRowid);
        seedWelcomeChat(userId, displayName);
        user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
      }
      const token = createSession(user.id);
      return sendJson(res, 200, { token, user: publicUser(user) });
    }

    // --- Authenticated routes ---
    const me = getAuthUser(req, urlObj);
    if (!me) return sendJson(res, 401, { error: "Unauthorized" });

    if (req.method === "GET" && p === "/api/me") {
      return sendJson(res, 200, { user: publicUser(me) });
    }

    if (req.method === "PATCH" && p === "/api/me") {
      const body = await readBody(req);
      const displayName = body.displayName ? String(body.displayName).trim().slice(0, 48) : me.display_name;
      const publicKey = body.publicKey ? String(body.publicKey).trim() : me.public_key;
      db.prepare("UPDATE users SET display_name = ?, public_key = ? WHERE id = ?").run(
        displayName,
        publicKey,
        me.id
      );
      const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(me.id);
      return sendJson(res, 200, { user: publicUser(updated) });
    }

    if (req.method === "POST" && p === "/api/auth/logout") {
      db.prepare("DELETE FROM sessions WHERE token = ?").run(me.token);
      return sendJson(res, 200, { ok: true });
    }

    // --- SSE Live Stream ---
    if (req.method === "GET" && p === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ userId: me.id })}\n\n`);
      addSse(me.id, res);
      const ka = setInterval(() => {
        try {
          res.write(": ping\n\n");
        } catch {
          clearInterval(ka);
        }
      }, 25_000);
      req.on("close", () => {
        clearInterval(ka);
        removeSse(me.id, res);
      });
      return;
    }

    // --- User search (by @username or email) ---
    if (req.method === "GET" && p === "/api/users/search") {
      const q = (urlObj.searchParams.get("q") || "").trim().toLowerCase().replace(/^@/, "");
      if (!q) return sendJson(res, 200, { users: [] });
      const rows = db
        .prepare(
          `SELECT id, username, display_name, email, public_key, created_at
           FROM users
           WHERE id != ? AND (LOWER(username) LIKE ? OR LOWER(email) LIKE ? OR LOWER(display_name) LIKE ?)
           LIMIT 15`
        )
        .all(me.id, `%${q}%`, `%${q}%`, `%${q}%`);
      return sendJson(res, 200, { users: rows.map(publicUser) });
    }

    // --- Chats ---
    if (req.method === "GET" && p === "/api/chats") {
      return sendJson(res, 200, { chats: listUserChats(me.id) });
    }

    if (req.method === "POST" && p === "/api/chats/direct") {
      const body = await readBody(req);
      const target = String(body.username || body.email || "").trim().toLowerCase().replace(/^@/, "");
      const peer = db
        .prepare("SELECT * FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?")
        .get(target, target);
      if (!peer) return sendJson(res, 404, { error: "User not found" });
      if (peer.id === me.id) return sendJson(res, 400, { error: "Cannot start a chat with yourself" });

      const existing = db
        .prepare(
          `SELECT c.id FROM chats c
           JOIN chat_members a ON a.chat_id = c.id AND a.user_id = ?
           JOIN chat_members b ON b.chat_id = c.id AND b.user_id = ?
           WHERE c.kind = 'direct' LIMIT 1`
        )
        .get(me.id, peer.id);
      let chatId;
      if (existing) {
        chatId = existing.id;
      } else {
        const ins = db
          .prepare("INSERT INTO chats (kind, title, created_by, created_at) VALUES ('direct', NULL, ?, ?)")
          .run(me.id, nowIso());
        chatId = Number(ins.lastInsertRowid);
        db.prepare("INSERT INTO chat_members (chat_id, user_id, unread) VALUES (?, ?, 0)").run(chatId, me.id);
        db.prepare("INSERT INTO chat_members (chat_id, user_id, unread) VALUES (?, ?, 0)").run(chatId, peer.id);
        broadcastToUsers([me.id, peer.id], "chat_updated", { chatId });
      }
      return sendJson(res, 200, { chatId });
    }

    const msgMatch = p.match(/^\/api\/chats\/(\d+)\/messages$/);
    if (msgMatch) {
      const chatId = Number(msgMatch[1]);
      const isMember = db
        .prepare("SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?")
        .get(chatId, me.id);
      if (!isMember) return sendJson(res, 403, { error: "Forbidden" });

      if (req.method === "GET") {
        db.prepare("UPDATE chat_members SET unread = 0 WHERE chat_id = ? AND user_id = ?").run(chatId, me.id);
        const rows = db
          .prepare("SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC LIMIT 200")
          .all(chatId);
        return sendJson(res, 200, { messages: rows.map(serializeMessage) });
      }

      if (req.method === "POST") {
        const body = await readBody(req);
        const kind = ["text", "drop", "envelope", "split"].includes(body.kind) ? body.kind : "text";
        const text = body.text ? String(body.text).slice(0, 4000) : null;
        if (kind === "text" && !text?.trim()) {
          return sendJson(res, 400, { error: "Message text is required" });
        }
        const amount = body.amount ? String(Number(body.amount).toFixed(2)) : null;
        const asset = body.asset === "XLM" ? "XLM" : "USDC";
        const note = body.note ? String(body.note).slice(0, 200) : null;
        const txHash = body.txHash ? String(body.txHash).slice(0, 128) : null;
        const balanceId = body.balanceId ? String(body.balanceId).slice(0, 128) : null;
        const sharesTotal = kind === "envelope" ? Math.max(1, Number(body.sharesTotal) || 4) : null;
        const goal = kind === "split" ? Math.max(1, Number(body.goal) || Number(amount || 10) * 4) : null;
        const collected = kind === "split" ? Number(amount || 0) : 0;

        const ins = db
          .prepare(
            `INSERT INTO messages (chat_id, sender_id, sender_name, kind, text, amount, asset, note, tx_hash, balance_id, shares_total, shares_claimed, goal, collected, claimed_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, '[]', ?)`
          )
          .run(chatId, me.id, me.display_name, kind, text, amount, asset, note, txHash, balanceId, sharesTotal, goal, collected, nowIso());
        const saved = db.prepare("SELECT * FROM messages WHERE id = ?").get(Number(ins.lastInsertRowid));
        const msg = serializeMessage(saved);

        db.prepare("UPDATE chat_members SET unread = unread + 1 WHERE chat_id = ? AND user_id != ?").run(
          chatId,
          me.id
        );
        broadcastToUsers(getChatMemberIds(chatId), "message", msg);
        return sendJson(res, 201, { message: msg });
      }
    }

    const claimMatch = p.match(/^\/api\/messages\/(\d+)\/claim$/);
    if (req.method === "POST" && claimMatch) {
      const messageId = Number(claimMatch[1]);
      const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId);
      if (!row) return sendJson(res, 404, { error: "Message not found" });
      const isMember = db
        .prepare("SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?")
        .get(row.chat_id, me.id);
      if (!isMember) return sendJson(res, 403, { error: "Forbidden" });

      const claimedBy = row.claimed_by ? JSON.parse(row.claimed_by) : [];
      if (claimedBy.includes(me.id)) {
        return sendJson(res, 409, { error: "Already claimed" });
      }
      claimedBy.push(me.id);
      const nextShares = row.kind === "envelope" ? (row.shares_claimed || 0) + 1 : row.shares_claimed || 0;
      const nextCollected =
        row.kind === "split" && row.goal
          ? Math.min(row.goal, (row.collected || 0) + Number(row.amount || 0))
          : row.collected || 0;

      db.prepare(
        "UPDATE messages SET claimed_by = ?, shares_claimed = ?, collected = ? WHERE id = ?"
      ).run(JSON.stringify(claimedBy), nextShares, nextCollected, messageId);

      const updated = serializeMessage(db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId));
      broadcastToUsers(getChatMemberIds(row.chat_id), "message_updated", updated);
      return sendJson(res, 200, { message: updated });
    }

    return sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    return sendJson(res, 500, { error: err?.message || "Internal server error" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[Ping API] listening on http://${HOST}:${PORT} (db: ${DB_PATH})`);
});
