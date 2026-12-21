import dotenv from "dotenv";
dotenv.config();

import express, { type Request, type Response } from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import { Bot, InlineKeyboard } from "grammy";
import { StrKey } from "@stellar/stellar-sdk";
import { validateTelegramInitData } from "./telegramAuth.js";
import {
  checkHorizonHealth,
  ensureFundedTestnetAccount,
  getAccountBalances,
  getClaimableBalance,
  TESTNET_HORIZON_URL,
  TESTNET_USDC_ISSUER,
} from "./stellar.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PLACEHOLDER_TOKEN = "test_token_placeholder";
const token = process.env.BOT_TOKEN || PLACEHOLDER_TOKEN;
const isProduction = process.env.NODE_ENV === "production";
const allowMockAuth = !isProduction && process.env.ALLOW_MOCK_AUTH === "true";
const appUrl =
  process.env.MINIAPP_URL ||
  "https://markankamaransheogarat-sys.github.io/ping";
const port = Number(process.env.PORT || 3000);

if (isProduction && (!process.env.BOT_TOKEN || token === PLACEHOLDER_TOKEN)) {
  throw new Error(
    "BOT_TOKEN must be set to a valid Telegram bot token in production.",
  );
}

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

function sendError(res: Response, status: number, code: string, error: string) {
  return res.status(status).json({ error, code });
}

// Simple in-memory sliding-window rate limiter for /api/faucet
const FAUCET_WINDOW_MS = 60_000;
const FAUCET_MAX_REQUESTS = 5;
const faucetBuckets = new Map<string, number[]>();

export function isFaucetRateLimited(key: string, now = Date.now()): boolean {
  const hits = (faucetBuckets.get(key) || []).filter(
    (ts) => now - ts < FAUCET_WINDOW_MS,
  );
  if (hits.length >= FAUCET_MAX_REQUESTS) {
    faucetBuckets.set(key, hits);
    return true;
  }
  hits.push(now);
  faucetBuckets.set(key, hits);
  return false;
}

// Initialize grammY Bot
export const bot = new Bot(token);

bot.command("start", async (ctx) => {
  const text = ctx.message?.text || "";
  const parts = text.split(" ");
  const payload = parts.length > 1 ? parts[1] : null;

  if (payload) {
    if (payload.startsWith("drop_")) {
      const dropId = payload.replace("drop_", "");
      const kb = new InlineKeyboard().webApp(
        "🎁 Open & Claim USDC",
        `${appUrl}?drop=${encodeURIComponent(dropId)}`,
      );
      return ctx.reply(
        `🎉 You received a **Ping USDC Drop**!\n\nTap below to claim it straight to your Stellar wallet.`,
        { reply_markup: kb, parse_mode: "Markdown" },
      );
    }

    if (payload.startsWith("split_")) {
      const splitId = payload.replace("split_", "");
      const kb = new InlineKeyboard().webApp(
        "🧾 View & Chip In",
        `${appUrl}?split=${encodeURIComponent(splitId)}`,
      );
      return ctx.reply(
        `🧾 You are invited to join a **Ping Split**!\n\nTap below to check the USDC goal and chip in your share.`,
        { reply_markup: kb, parse_mode: "Markdown" },
      );
    }
  }

  const kb = new InlineKeyboard()
    .webApp("⚡ Open Ping Wallet", `${appUrl}`)
    .row()
    .webApp("💵 Send USDC Drop", `${appUrl}?view=drop&asset=USDC`)
    .webApp("🧧 Red Envelope", `${appUrl}?view=envelope&asset=USDC`)
    .row()
    .webApp("🧾 Start Split Escrow", `${appUrl}?view=split&asset=USDC`);

  return ctx.reply(
    "⚡ **Ping**: Money that flies like messages.\n\nSend **USDC** (or XLM) as fast as a text on Stellar. Multi-claim Red Envelopes & trustless split escrows right inside Telegram.",
    { reply_markup: kb, parse_mode: "Markdown" },
  );
});

bot.command("drop", async (ctx) => {
  const kb = new InlineKeyboard().webApp(
    "💵 Send USDC Drop",
    `${appUrl}?view=drop&asset=USDC`,
  );
  return ctx.reply(
    "Create a Ping Drop link and send USDC to anyone instantly:",
    {
      reply_markup: kb,
    },
  );
});

bot.command("envelope", async (ctx) => {
  const kb = new InlineKeyboard().webApp(
    "🧧 Create Red Envelope",
    `${appUrl}?view=envelope&asset=USDC`,
  );
  return ctx.reply(
    "Drop a multi-claim USDC Red Envelope into any group chat:",
    {
      reply_markup: kb,
    },
  );
});

bot.command("split", async (ctx) => {
  const kb = new InlineKeyboard().webApp(
    "🧾 Start a Split",
    `${appUrl}?view=split&asset=USDC`,
  );
  return ctx.reply(
    "Pool USDC with friends with automated smart-contract escrow refunds:",
    { reply_markup: kb },
  );
});

// Inline queries: @ping_stellar_pay_bot 25 5 [USDC|XLM]
bot.on("inline_query", async (ctx) => {
  const query = ctx.inlineQuery.query.trim();
  const parts = query.split(/\s+/).filter(Boolean);

  const amountNum =
    parts[0] && !isNaN(parseFloat(parts[0])) ? parseFloat(parts[0]) : 10;
  const amount = amountNum > 0 ? String(amountNum) : "10";
  const sharesNum =
    parts[1] && !isNaN(parseInt(parts[1], 10)) ? parseInt(parts[1], 10) : 5;
  const shares = sharesNum > 0 ? String(sharesNum) : "5";
  const rawAsset = (parts[2] || "USDC").toUpperCase();
  const asset = rawAsset === "XLM" ? "XLM" : "USDC";

  const results: any[] = [
    {
      type: "article",
      id: "inline_envelope",
      title: `🧧 Red Envelope: ${amount} ${asset} (${shares} shares)`,
      description: `Share ${amount} ${asset} among the first ${shares} friends who tap to claim!`,
      input_message_content: {
        message_text: `🧧 **Ping Red Envelope**\n\nI just dropped **${amount} ${asset}** for the first **${shares}** friends to claim!\n\nTap below to claim your share straight into your Stellar wallet:`,
        parse_mode: "Markdown",
      },
      reply_markup: new InlineKeyboard().webApp(
        `🧧 Claim Share (${(parseFloat(amount) / parseInt(shares, 10)).toFixed(2)} ${asset})`,
        `${appUrl}?view=envelope&asset=${asset}&amount=${encodeURIComponent(amount)}&shares=${encodeURIComponent(shares)}`,
      ),
    },
    {
      type: "article",
      id: "inline_drop",
      title: `💵 Direct Drop: ${amount} ${asset}`,
      description: `Single claimable payment link for ${amount} ${asset}`,
      input_message_content: {
        message_text: `💵 **Ping Direct Drop**\n\nHere is a payment of **${amount} ${asset}** on Stellar!\n\nTap below to claim it instantly:`,
        parse_mode: "Markdown",
      },
      reply_markup: new InlineKeyboard().webApp(
        `💵 Claim ${amount} ${asset}`,
        `${appUrl}?view=drop&asset=${asset}&amount=${encodeURIComponent(amount)}`,
      ),
    },
    {
      type: "article",
      id: "inline_split",
      title: `🧾 Group Split Escrow: ${amount} ${asset}`,
      description: `Start a shared ${asset} pooling escrow with auto-refund`,
      input_message_content: {
        message_text: `🧾 **Ping Split Escrow**\n\nLet's chip in together! Total goal: **${amount} ${asset}** with smart-contract escrow refunds.\n\nTap below to join and chip in:`,
        parse_mode: "Markdown",
      },
      reply_markup: new InlineKeyboard().webApp(
        `🧾 View & Chip In`,
        `${appUrl}?view=split&asset=${asset}&amount=${encodeURIComponent(amount)}`,
      ),
    },
  ];

  await ctx.answerInlineQuery(results, { cache_time: 10 });
});

// Express Server for Mini App Backend
export const app = express();
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || (allowedOrigins.length === 0 && !isProduction)) {
        return callback(null, true);
      }
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Origin not allowed by CORS"));
    },
  }),
);
app.use(express.json({ limit: "64kb" }));

// Serve static Mini App frontend
const miniappDistPath = path.resolve(__dirname, "../../miniapp/dist");
app.use(express.static(miniappDistPath));

// Auth verification endpoint (never falls back to mock auth in production)
app.post("/api/auth/verify", (req: Request, res: Response) => {
  const { initData } = req.body || {};
  if (!initData || typeof initData !== "string") {
    return sendError(res, 400, "MISSING_INIT_DATA", "Missing initData");
  }

  if (token === PLACEHOLDER_TOKEN) {
    if (allowMockAuth) {
      return res.json({
        valid: true,
        mock: true,
        user: { id: 12345, first_name: "TestUser" },
      });
    }
    return sendError(
      res,
      503,
      "BOT_TOKEN_NOT_CONFIGURED",
      "Telegram auth is not configured on this server",
    );
  }

  const result = validateTelegramInitData(initData, token);
  if (!result.valid) {
    return sendError(
      res,
      401,
      "INVALID_INIT_DATA",
      result.error || "Invalid initData",
    );
  }
  return res.json(result);
});

// Wallet balances (XLM + USDC)
app.get(
  "/api/wallet/:publicKey/balances",
  async (req: Request, res: Response) => {
    const publicKey = String(req.params.publicKey || "");
    if (!StrKey.isValidEd25519PublicKey(publicKey)) {
      return sendError(
        res,
        400,
        "INVALID_PUBLIC_KEY",
        "Invalid Stellar public key",
      );
    }
    try {
      const balances = await getAccountBalances(publicKey);
      return res.json({
        publicKey,
        usdcIssuer: TESTNET_USDC_ISSUER,
        ...balances,
      });
    } catch (err: any) {
      return sendError(
        res,
        502,
        "HORIZON_ERROR",
        err?.message || "Failed to fetch wallet balances",
      );
    }
  },
);

// Testnet faucet helper with StrKey validation and rate limiting
app.post("/api/faucet", async (req: Request, res: Response) => {
  const { publicKey } = req.body || {};
  if (!publicKey || typeof publicKey !== "string") {
    return sendError(res, 400, "MISSING_PUBLIC_KEY", "Missing publicKey");
  }
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    return sendError(
      res,
      400,
      "INVALID_PUBLIC_KEY",
      "Invalid Stellar public key",
    );
  }

  const clientKey = `${req.ip || "unknown"}:${publicKey}`;
  if (isFaucetRateLimited(clientKey)) {
    return sendError(
      res,
      429,
      "RATE_LIMITED",
      "Too many faucet requests. Please wait a minute.",
    );
  }

  try {
    const funded = await ensureFundedTestnetAccount(publicKey);
    return res.json({ success: funded });
  } catch (err: any) {
    return sendError(
      res,
      500,
      "FAUCET_ERROR",
      err?.message || "Failed to fund account",
    );
  }
});

// Claimable balance query
app.get("/api/balance/:id", async (req: Request, res: Response) => {
  try {
    const balance = await getClaimableBalance(String(req.params.id));
    return res.json({ balance });
  } catch {
    return sendError(
      res,
      404,
      "BALANCE_NOT_FOUND",
      "Balance not found or already claimed",
    );
  }
});

// Health endpoint with cached bounded-timeout Horizon check
let healthCache: { checkedAt: number; ok: boolean } = {
  checkedAt: 0,
  ok: false,
};
app.get("/health", async (_req: Request, res: Response) => {
  const now = Date.now();
  if (now - healthCache.checkedAt > 15_000) {
    const ok = await checkHorizonHealth();
    healthCache = { checkedAt: now, ok };
  }
  const status = healthCache.ok ? 200 : 503;
  return res.status(status).json({
    status: healthCache.ok ? "ok" : "degraded",
    app: "Ping USDC Bot & API",
    horizon: healthCache.ok ? "reachable" : "unreachable",
    horizonUrl: TESTNET_HORIZON_URL,
    usdcIssuer: TESTNET_USDC_ISSUER,
    uptimeSec: Math.floor(process.uptime()),
  });
});

// SPA fallback for Mini App routing (Express v5 compatible)
app.use((req, res, next) => {
  if (req.method === "GET" && !req.path.startsWith("/api")) {
    return res.sendFile(path.join(miniappDistPath, "index.html"));
  }
  next();
});

// Start bot and server if not testing
if (process.env.NODE_ENV !== "test") {
  app.listen(port, () => {
    console.log(`[Ping] USDC API Server listening on port ${port}`);
  });

  if (process.env.BOT_TOKEN && token !== PLACEHOLDER_TOKEN) {
    bot.start();
    console.log("[Ping] Telegram bot started successfully");
  } else {
    console.log("[Ping] Telegram bot skipped (BOT_TOKEN not provided)");
  }
}
