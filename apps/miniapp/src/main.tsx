import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCheck,
  Copy,
  Droplets,
  Eye,
  EyeOff,
  Gift,
  LogOut,
  Mail,
  MessageCircle,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Smartphone,
  Split,
  Wallet,
  Zap,
} from "lucide-react";
import "./index.css";
import { applyTheme, loadTheme, THEMES, type ThemeId } from "./themes";
import {
  getSavedToken,
  openEventStream,
  pingApi,
  saveToken,
  type ApiChat,
  type ApiMessage,
  type ApiUser,
} from "./api";
import {
  claimDrop,
  createDropLink,
  enableUsdcTrustline,
  fetchBalance,
  fetchRecentPayments,
  fundTestnetWallet,
  getOrCreateWallet,
  type PaymentRecord,
  type SupportedAsset,
  type WalletBalances,
} from "./stellar";
import { getTelegramWebApp } from "./telegram";

type Tab = "chats" | "pay" | "wallet" | "settings";
type ChatFilter = "all" | "unread" | "escrow" | "bots";
type PayMode = "drop" | "envelope" | "split";
type AuthMode = "login" | "register";

function fmtTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function shortKey(key: string): string {
  if (key.length < 14) return key;
  return `${key.slice(0, 6)}…${key.slice(-5)}`;
}

function App() {
  const tg = getTelegramWebApp();
  const wallet = useMemo(() => getOrCreateWallet(), []);
  const [theme, setTheme] = useState<ThemeId>(() => loadTheme());
  const [tab, setTab] = useState<Tab>("chats");

  // Auth state
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<ApiUser | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode>("register");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authUsername, setAuthUsername] = useState("");
  const [authDisplay, setAuthDisplay] = useState("");
  const [authBusy, setAuthBusy] = useState(false);

  // Live chats state
  const [chats, setChats] = useState<ApiChat[]>([]);
  const [activeChatId, setActiveChatId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ApiMessage[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [draft, setDraft] = useState("");
  const [showAttach, setShowAttach] = useState(false);

  // New chat modal
  const [showNewChat, setShowNewChat] = useState(false);
  const [peerQuery, setPeerQuery] = useState("");
  const [peerResults, setPeerResults] = useState<ApiUser[]>([]);

  // Pay form state
  const [payMode, setPayMode] = useState<PayMode>("drop");
  const [payAsset, setPayAsset] = useState<SupportedAsset>("USDC");
  const [payAmount, setPayAmount] = useState("10");
  const [payShares, setPayShares] = useState("4");
  const [payGoal, setPayGoal] = useState("100");
  const [payNote, setPayNote] = useState("");
  const [payBusy, setPayBusy] = useState(false);
  const [lastClaimUrl, setLastClaimUrl] = useState<string | null>(null);

  // Wallet state
  const [balances, setBalances] = useState<WalletBalances>({
    xlm: "0",
    usdc: "0",
    funded: false,
    hasUsdcTrustline: false,
  });
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [loadingWallet, setLoadingWallet] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const activeChatIdRef = useRef<number | null>(null);
  activeChatIdRef.current = activeChatId;

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2600);
  };

  const haptic = (style: "light" | "medium" | "success" = "light") => {
    if (!tg?.HapticFeedback) return;
    if (style === "success") tg.HapticFeedback.notificationOccurred("success");
    else tg.HapticFeedback.impactOccurred(style);
  };

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (tg) {
      tg.ready();
      tg.expand();
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
    (async () => {
      const saved = getSavedToken();
      if (saved) {
        try {
          const { user: me } = await pingApi.me();
          setUser(me);
        } catch {
          saveToken(null);
        }
      }
      setAuthReady(true);
    })();
    refreshWallet();
  }, []);

  const refreshChats = async () => {
    try {
      const { chats: list } = await pingApi.chats();
      setChats(list);
    } catch {}
  };

  // Load chats + connect live SSE stream when logged in
  useEffect(() => {
    if (!user) return;
    const token = getSavedToken();
    refreshChats();
    if (!token) return;

    const es = openEventStream(token, {
      onMessage: (msg) => {
        refreshChats();
        if (activeChatIdRef.current === msg.chatId) {
          setMessages((prev) =>
            prev.some((m) => m.id === msg.id) ? prev : [...prev, msg],
          );
        }
      },
      onMessageUpdated: (msg) => {
        if (activeChatIdRef.current === msg.chatId) {
          setMessages((prev) => prev.map((m) => (m.id === msg.id ? msg : m)));
        }
        refreshChats();
      },
      onChatUpdated: () => refreshChats(),
    });
    return () => es.close();
  }, [user]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeChatId, messages.length]);

  const refreshWallet = async () => {
    setLoadingWallet(true);
    try {
      const [bal, txs] = await Promise.all([
        fetchBalance(wallet.publicKey),
        fetchRecentPayments(wallet.publicKey, 8),
      ]);
      setBalances(bal);
      setPayments(txs);
    } catch {
      showToast("Horizon unreachable — retry shortly");
    } finally {
      setLoadingWallet(false);
    }
  };

  // --- Auth handlers ---
  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    try {
      const res =
        authMode === "register"
          ? await pingApi.register({
              email: authEmail,
              password: authPassword,
              username: authUsername,
              displayName: authDisplay || authUsername,
              publicKey: wallet.publicKey,
            })
          : await pingApi.login({
              email: authEmail,
              password: authPassword,
              publicKey: wallet.publicKey,
            });
      saveToken(res.token);
      setUser(res.user);
      haptic("success");
      showToast(`Signed in as @${res.user.username}`);
    } catch (err: any) {
      showToast(err?.message || "Auth failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleTelegramAuth = async () => {
    const initData = tg?.initData || "";
    if (!initData) {
      showToast("Open Ping inside Telegram to use Telegram login");
      return;
    }
    setAuthBusy(true);
    try {
      const res = await pingApi.loginTelegram({
        initData,
        publicKey: wallet.publicKey,
      });
      saveToken(res.token);
      setUser(res.user);
      haptic("success");
      showToast(`Welcome, @${res.user.username}`);
    } catch (err: any) {
      showToast(err?.message || "Telegram login failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await pingApi.logout();
    } catch {}
    saveToken(null);
    setUser(null);
    setChats([]);
    setMessages([]);
    setActiveChatId(null);
  };

  // --- Chat handlers ---
  const openChat = async (id: number) => {
    setActiveChatId(id);
    setShowAttach(false);
    try {
      const { messages: list } = await pingApi.messages(id);
      setMessages(list);
      refreshChats();
    } catch (err: any) {
      showToast(err?.message || "Failed to load chat");
    }
    haptic("light");
  };

  const sendTextMessage = async () => {
    const text = draft.trim();
    if (!text || !activeChatId) return;
    setDraft("");
    try {
      const { message } = await pingApi.sendMessage(activeChatId, {
        kind: "text",
        text,
      });
      setMessages((prev) =>
        prev.some((m) => m.id === message.id) ? prev : [...prev, message],
      );
      refreshChats();
      haptic("light");
    } catch (err: any) {
      showToast(err?.message || "Send failed");
    }
  };

  const sendQuickUsdcInChat = async (
    kind: "drop" | "envelope" | "split",
    amount: string,
  ) => {
    if (!activeChatId) return;
    setShowAttach(false);
    try {
      const { message } = await pingApi.sendMessage(activeChatId, {
        kind,
        amount,
        asset: "USDC",
        note:
          kind === "drop"
            ? "Instant chat transfer"
            : kind === "envelope"
              ? "Group red envelope"
              : "Equal-share escrow split",
        sharesTotal: kind === "envelope" ? 4 : undefined,
        goal: kind === "split" ? Number(amount) * 4 : undefined,
      });
      setMessages((prev) =>
        prev.some((m) => m.id === message.id) ? prev : [...prev, message],
      );
      refreshChats();
      haptic("success");
      showToast(`Sent ${amount} USDC ${kind}`);
    } catch (err: any) {
      showToast(err?.message || "Failed to send transfer");
    }
  };

  const handleCardAction = async (msg: ApiMessage) => {
    if (user && msg.claimedBy.includes(user.id)) return;
    if (msg.balanceId) {
      try {
        await claimDrop({
          claimerSecret: wallet.secretKey,
          balanceId: msg.balanceId,
        });
        await refreshWallet();
      } catch (err: any) {
        showToast(err?.message || "Fund wallet with XLM first");
        return;
      }
    }
    try {
      const { message } = await pingApi.claimMessage(msg.id);
      setMessages((prev) =>
        prev.map((m) => (m.id === message.id ? message : m)),
      );
      haptic("success");
      showToast(
        msg.kind === "split"
          ? `Chipped in ${msg.amount} ${msg.asset || "USDC"}`
          : `Claimed ${msg.amount} ${msg.asset || "USDC"}`,
      );
    } catch (err: any) {
      showToast(err?.message || "Already claimed");
    }
  };

  const handleSearchPeers = async (val: string) => {
    setPeerQuery(val);
    if (val.trim().length < 2) {
      setPeerResults([]);
      return;
    }
    try {
      const { users } = await pingApi.searchUsers(val);
      setPeerResults(users);
    } catch {}
  };

  const handleStartDirect = async (identifier: string) => {
    try {
      const { chatId } = await pingApi.openDirect(identifier);
      setShowNewChat(false);
      setPeerQuery("");
      setPeerResults([]);
      await refreshChats();
      await openChat(chatId);
    } catch (err: any) {
      showToast(err?.message || "User not found");
    }
  };

  const handleCreatePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(payAmount);
    if (!amt || amt <= 0) {
      showToast("Enter a valid positive amount");
      return;
    }
    setPayBusy(true);
    setLastClaimUrl(null);
    try {
      if (payMode === "drop" && balances.funded) {
        const res = await createDropLink({
          senderSecret: wallet.secretKey,
          amount: amt.toFixed(2),
          asset: payAsset,
        });
        setLastClaimUrl(res.claimUrl);
        await refreshWallet();
        showToast(`${payAsset} Drop created on Stellar Testnet`);
      } else if (chats.length > 0) {
        const targetId = activeChatId || chats[0].id;
        await pingApi.sendMessage(targetId, {
          kind: payMode,
          amount: amt.toFixed(2),
          asset: payAsset,
          note: payNote.trim() || `Ping ${payMode} transfer`,
          sharesTotal:
            payMode === "envelope"
              ? Math.max(1, parseInt(payShares, 10) || 4)
              : undefined,
          goal:
            payMode === "split"
              ? Math.max(amt, parseFloat(payGoal) || amt * 4)
              : undefined,
        });
        setPayNote("");
        await openChat(targetId);
        setTab("chats");
        showToast(`${payAsset} ${payMode} posted to chat`);
      }
      haptic("success");
    } catch (err: any) {
      showToast(err?.message || "Transaction failed");
    } finally {
      setPayBusy(false);
    }
  };

  const handleFaucet = async () => {
    setLoadingWallet(true);
    const ok = await fundTestnetWallet(wallet.publicKey);
    if (ok) {
      showToast("Funded 10,000 Testnet XLM via Friendbot");
      await refreshWallet();
    } else {
      showToast("Friendbot request failed");
      setLoadingWallet(false);
    }
  };

  const handleTrustline = async () => {
    setLoadingWallet(true);
    try {
      await enableUsdcTrustline(wallet.secretKey);
      showToast("Circle Testnet USDC trustline enabled");
      await refreshWallet();
    } catch (err: any) {
      showToast(err?.message || "Fund wallet with XLM first");
      setLoadingWallet(false);
    }
  };

  const copyText = (text: string, label: string) => {
    navigator.clipboard?.writeText(text).then(
      () => {
        haptic("light");
        showToast(`${label} copied`);
      },
      () => showToast("Copy unavailable"),
    );
  };

  const activeChat = chats.find((c) => c.id === activeChatId) || null;
  const totalUnread = chats.reduce((sum, c) => sum + c.unread, 0);
  const displayUsdc = Number(balances.usdc || 0).toFixed(2);
  const displayXlm = Number(balances.xlm || 0).toFixed(1);

  const filteredChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return chats.filter((c) => {
      if (filter === "unread" && c.unread === 0) return false;
      if (filter === "escrow" && c.kind !== "escrow") return false;
      if (filter === "bots" && c.kind !== "bot") return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.handle.toLowerCase().includes(q) ||
        (c.lastMessage?.text || c.lastMessage?.note || "")
          .toLowerCase()
          .includes(q)
      );
    });
  }, [chats, search, filter]);

  // --- Auth Screen ---
  if (!authReady) {
    return (
      <div
        className="shell"
        style={{ justifyContent: "center", alignItems: "center" }}
      >
        <div className="brand-mark">
          <Zap size={18} />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="shell">
        {toast && <div className="toast">{toast}</div>}
        <header className="topbar">
          <div className="brand">
            <div className="brand-mark">
              <Zap size={16} />
            </div>
            <div>
              <div className="brand-title">Ping</div>
              <div className="brand-sub">
                <span className="dot-live" /> Live USDC Messenger · 404nfd
              </div>
            </div>
          </div>
        </header>
        <main className="content section">
          <div className="card">
            <div className="card-label">
              {authMode === "register" ? "Create Account" : "Sign In"}
            </div>
            <div
              style={{
                fontSize: 13.5,
                color: "var(--muted)",
                lineHeight: 1.45,
              }}
            >
              Real-time messaging synced to your server (`ping.404nfd.net`) with
              Stellar USDC wallet attached.
            </div>
            <div className="seg seg-2">
              <button
                type="button"
                className={authMode === "register" ? "active" : ""}
                onClick={() => setAuthMode("register")}
              >
                Create Account
              </button>
              <button
                type="button"
                className={authMode === "login" ? "active" : ""}
                onClick={() => setAuthMode("login")}
              >
                Sign In
              </button>
            </div>

            <form
              onSubmit={handleEmailAuth}
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              {authMode === "register" && (
                <>
                  <div className="field">
                    <label>Username (@handle)</label>
                    <input
                      className="input mono"
                      value={authUsername}
                      onChange={(e) => setAuthUsername(e.target.value)}
                      placeholder="alice_usdc"
                      required
                    />
                  </div>
                  <div className="field">
                    <label>Display Name</label>
                    <input
                      className="input"
                      value={authDisplay}
                      onChange={(e) => setAuthDisplay(e.target.value)}
                      placeholder="Alice"
                    />
                  </div>
                </>
              )}
              <div className="field">
                <label>Email</label>
                <input
                  className="input"
                  type="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                />
              </div>
              <div className="field">
                <label>Password</label>
                <input
                  className="input"
                  type="password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  required
                />
              </div>
              <button
                className="btn btn-primary"
                type="submit"
                disabled={authBusy}
              >
                <Mail size={15} />
                {authBusy
                  ? "Connecting…"
                  : authMode === "register"
                    ? "Create Account with Email"
                    : "Sign In with Email"}
              </button>
            </form>

            <button
              className="btn"
              type="button"
              disabled={authBusy}
              onClick={handleTelegramAuth}
            >
              <Send size={15} /> Continue with Telegram
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="shell">
      {toast && <div className="toast">{toast}</div>}

      {/* Top Bar */}
      {activeChat && tab === "chats" ? (
        <header className="topbar">
          <div className="brand">
            <button
              className="icon-btn"
              onClick={() => setActiveChatId(null)}
              aria-label="Back to chats"
            >
              <ArrowLeft size={18} />
            </button>
            <div
              className={`avatar avatar-sm ${activeChat.kind !== "direct" ? "accent" : ""}`}
            >
              {activeChat.initials}
            </div>
            <div>
              <div className="brand-title">{activeChat.title}</div>
              <div className="brand-sub">{activeChat.handle}</div>
            </div>
          </div>
          <button
            className="balance-pill mono"
            onClick={() => {
              setActiveChatId(null);
              setTab("wallet");
            }}
          >
            ${displayUsdc} <span className="unit">USDC</span>
          </button>
        </header>
      ) : (
        <header className="topbar">
          <div className="brand">
            <div className="brand-mark">
              <Zap size={16} />
            </div>
            <div>
              <div className="brand-title">Ping</div>
              <div className="brand-sub">
                <span className="dot-live" /> @{user.username} · USDC Live
              </div>
            </div>
          </div>
          <button
            className="balance-pill mono"
            onClick={() => setTab("wallet")}
          >
            ${displayUsdc} <span className="unit">USDC</span>
          </button>
        </header>
      )}

      {/* Main Content */}
      <main className="content">
        {tab === "chats" && !activeChat && (
          <>
            <div className="search-wrap" style={{ display: "flex", gap: 8 }}>
              <div className="search-box" style={{ flex: 1 }}>
                <Search size={16} />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search chats…"
                />
              </div>
              <button
                className="icon-btn accent"
                onClick={() => setShowNewChat((v) => !v)}
                aria-label="New chat"
              >
                <Plus size={18} />
              </button>
            </div>

            {showNewChat && (
              <div
                className="section"
                style={{ paddingTop: 4, paddingBottom: 6 }}
              >
                <div className="card">
                  <div className="card-label">Start Direct Chat</div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      className="input"
                      value={peerQuery}
                      onChange={(e) => handleSearchPeers(e.target.value)}
                      placeholder="@username or email"
                    />
                    <button
                      className="btn btn-primary btn-sm"
                      style={{ width: "auto" }}
                      onClick={() => handleStartDirect(peerQuery)}
                    >
                      Open
                    </button>
                  </div>
                  {peerResults.map((p) => (
                    <button
                      key={p.id}
                      className="tx-row"
                      style={{
                        background: "transparent",
                        border: "none",
                        width: "100%",
                        textAlign: "left",
                        color: "var(--text)",
                        cursor: "pointer",
                      }}
                      onClick={() => handleStartDirect(p.username)}
                    >
                      <span style={{ fontWeight: 600 }}>{p.displayName}</span>
                      <span className="chat-time mono">@{p.username}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="chip-row">
              {(["all", "unread", "escrow", "bots"] as ChatFilter[]).map(
                (f) => (
                  <button
                    key={f}
                    className={`chip ${filter === f ? "active" : ""}`}
                    onClick={() => setFilter(f)}
                  >
                    {f === "all"
                      ? "All Chats"
                      : f === "unread"
                        ? `Unread${totalUnread ? ` (${totalUnread})` : ""}`
                        : f === "escrow"
                          ? "Escrow"
                          : "Bots"}
                  </button>
                ),
              )}
            </div>

            <div>
              {filteredChats.map((chat) => {
                const last = chat.lastMessage;
                const preview = last?.text
                  ? last.text
                  : last?.kind === "drop"
                    ? `Drop · ${last.amount} ${last.asset || "USDC"}`
                    : last?.kind === "envelope"
                      ? `Envelope · ${last.amount} ${last.asset || "USDC"}`
                      : last?.kind === "split"
                        ? `Split · ${last.amount} ${last.asset || "USDC"}`
                        : "Start chatting…";
                return (
                  <button
                    key={chat.id}
                    className="chat-row"
                    onClick={() => openChat(chat.id)}
                  >
                    <div
                      className={`avatar ${chat.kind !== "direct" ? "accent" : ""}`}
                    >
                      {chat.initials}
                    </div>
                    <div className="chat-meta">
                      <div className="chat-top">
                        <span className="chat-name">{chat.title}</span>
                        <span className="chat-time mono">
                          {fmtTime(last?.createdAt)}
                        </span>
                      </div>
                      <div className="chat-bottom">
                        <span className="chat-preview">{preview}</span>
                        {chat.unread > 0 && (
                          <span className="badge">{chat.unread}</span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}

        {tab === "chats" && activeChat && (
          <div className="chat-messages">
            <div className="day-pill">Live · End-to-End Server Sync</div>
            {messages.map((m) => {
              const out = m.senderId === user.id;
              const claimed = m.claimedBy.includes(user.id);
              return (
                <div key={m.id} className={`msg-row ${out ? "out" : "in"}`}>
                  {m.kind && m.kind !== "text" ? (
                    <div className="pay-card">
                      <div className="pay-card-head">
                        <span
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 5,
                          }}
                        >
                          {m.kind === "drop" && <Zap size={13} />}
                          {m.kind === "envelope" && <Gift size={13} />}
                          {m.kind === "split" && <Split size={13} />}
                          {m.kind === "drop"
                            ? "USDC Drop"
                            : m.kind === "envelope"
                              ? "Red Envelope"
                              : "Soroban Split"}
                        </span>
                        <span className="mono">{fmtTime(m.createdAt)}</span>
                      </div>
                      <div className="pay-card-amount num">
                        {m.amount}
                        <span>{m.asset || "USDC"}</span>
                      </div>
                      {m.note && <div className="pay-card-note">{m.note}</div>}
                      {m.kind === "envelope" && m.sharesTotal && (
                        <>
                          <div className="progress">
                            <div
                              style={{
                                width: `${Math.min(100, ((m.sharesClaimed || 0) / m.sharesTotal) * 100)}%`,
                              }}
                            />
                          </div>
                          <div className="chat-time mono">
                            {m.sharesClaimed || 0}/{m.sharesTotal} claimed
                          </div>
                        </>
                      )}
                      {m.kind === "split" && m.goal && (
                        <>
                          <div className="progress">
                            <div
                              style={{
                                width: `${Math.min(100, ((m.collected || 0) / m.goal) * 100)}%`,
                              }}
                            />
                          </div>
                          <div className="chat-time mono">
                            ${m.collected || 0} / ${m.goal} USDC pooled
                          </div>
                        </>
                      )}
                      <button
                        className={`btn btn-sm ${claimed ? "" : "btn-primary"}`}
                        disabled={claimed}
                        onClick={() => handleCardAction(m)}
                      >
                        {claimed ? (
                          <>
                            <Check size={14} />{" "}
                            {m.kind === "split" ? "Contributed" : "Claimed"}
                          </>
                        ) : m.kind === "split" ? (
                          `Chip in ${m.amount} ${m.asset || "USDC"}`
                        ) : (
                          `Claim ${m.amount} ${m.asset || "USDC"}`
                        )}
                      </button>
                    </div>
                  ) : (
                    <div className="bubble">
                      {!out && <div className="msg-sender">{m.senderName}</div>}
                      <div>{m.text}</div>
                      <div className="msg-foot mono">
                        {fmtTime(m.createdAt)}
                        {out && <CheckCheck size={13} color="var(--accent)" />}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            <div ref={endRef} />
          </div>
        )}

        {tab === "pay" && (
          <form className="section" onSubmit={handleCreatePayment}>
            <div className="card">
              <div className="card-label">Instant USDC Action</div>
              <div className="seg">
                {(["drop", "envelope", "split"] as PayMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={payMode === m ? "active" : ""}
                    onClick={() => setPayMode(m)}
                  >
                    {m === "drop"
                      ? "Drop"
                      : m === "envelope"
                        ? "Envelope"
                        : "Split"}
                  </button>
                ))}
              </div>
              <div className="seg seg-2">
                {(["USDC", "XLM"] as SupportedAsset[]).map((a) => (
                  <button
                    key={a}
                    type="button"
                    className={payAsset === a ? "active" : ""}
                    onClick={() => setPayAsset(a)}
                  >
                    {a === "USDC" ? "USDC (Default)" : "XLM (Native)"}
                  </button>
                ))}
              </div>
              <div className="field">
                <label>Amount ({payAsset})</label>
                <input
                  className="input mono"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  required
                />
              </div>
              <div className="chip-row" style={{ padding: "2px 0" }}>
                {["5", "10", "25", "50", "100"].map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`chip mono ${payAmount === v ? "active" : ""}`}
                    onClick={() => setPayAmount(v)}
                  >
                    ${v}
                  </button>
                ))}
              </div>
              {payMode === "envelope" && (
                <div className="field">
                  <label>Number of recipients</label>
                  <input
                    className="input mono"
                    type="number"
                    min="1"
                    max="100"
                    value={payShares}
                    onChange={(e) => setPayShares(e.target.value)}
                  />
                </div>
              )}
              {payMode === "split" && (
                <div className="field">
                  <label>Total escrow goal ({payAsset})</label>
                  <input
                    className="input mono"
                    type="number"
                    min="1"
                    value={payGoal}
                    onChange={(e) => setPayGoal(e.target.value)}
                  />
                </div>
              )}
              <div className="field">
                <label>Message note</label>
                <input
                  className="input"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="Dinner, invoice, bonus drop…"
                />
              </div>
              <button
                className="btn btn-primary"
                type="submit"
                disabled={payBusy}
              >
                <Send size={15} />
                {payBusy
                  ? "Submitting…"
                  : `Send ${payAmount} ${payAsset} ${payMode}`}
              </button>
              {lastClaimUrl && (
                <div
                  className="card"
                  style={{ background: "var(--surface-2)" }}
                >
                  <div className="card-label">Claim Link Ready</div>
                  <div
                    className="mono"
                    style={{ fontSize: 12, wordBreak: "break-all" }}
                  >
                    {lastClaimUrl}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copyText(lastClaimUrl, "Claim link")}
                  >
                    <Copy size={13} /> Copy Link
                  </button>
                </div>
              )}
            </div>
          </form>
        )}

        {tab === "wallet" && (
          <div className="section">
            <div className="card">
              <div className="card-label">Total USDC Balance</div>
              <div className="hero-balance num">
                ${displayUsdc}
                <span
                  style={{ fontSize: 15, color: "var(--muted)", marginLeft: 8 }}
                >
                  USDC
                </span>
              </div>
              <div className="hero-sub mono">
                <span>{displayXlm} XLM</span>
                <span>·</span>
                <span
                  className={
                    balances.hasUsdcTrustline ? "status-ok" : "status-warn"
                  }
                >
                  {balances.hasUsdcTrustline
                    ? "USDC Trustline Active"
                    : "No USDC Trustline"}
                </span>
              </div>
              <div
                className="mono"
                style={{
                  fontSize: 12,
                  color: "var(--muted)",
                  padding: "8px 10px",
                  borderRadius: 10,
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span>{shortKey(wallet.publicKey)}</span>
                <button
                  className="btn btn-sm"
                  style={{ width: "auto" }}
                  onClick={() => copyText(wallet.publicKey, "Public key")}
                >
                  <Copy size={13} /> Copy
                </button>
              </div>
              <div className="grid-2">
                <button
                  className="btn"
                  onClick={handleFaucet}
                  disabled={loadingWallet}
                >
                  <Droplets size={15} /> Fund XLM
                </button>
                <button
                  className="btn btn-primary"
                  onClick={handleTrustline}
                  disabled={loadingWallet || balances.hasUsdcTrustline}
                >
                  <ShieldCheck size={15} />{" "}
                  {balances.hasUsdcTrustline ? "USDC Ready" : "Enable USDC"}
                </button>
              </div>
              <button
                className="btn btn-sm"
                onClick={refreshWallet}
                disabled={loadingWallet}
              >
                <RefreshCw size={13} />{" "}
                {loadingWallet ? "Refreshing…" : "Refresh from Horizon"}
              </button>
            </div>
            <div className="card">
              <div className="card-label">On-Chain Activity</div>
              {payments.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--muted)" }}>
                  No transactions yet. Tap <strong>Fund XLM</strong> to activate
                  this wallet on Stellar Testnet.
                </div>
              ) : (
                payments.map((tx) => (
                  <div className="tx-row" key={tx.id}>
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 9 }}
                    >
                      <div
                        className={`avatar avatar-sm ${tx.direction === "in" ? "accent" : ""}`}
                      >
                        {tx.direction === "in" ? (
                          <ArrowDownLeft size={15} />
                        ) : (
                          <ArrowUpRight size={15} />
                        )}
                      </div>
                      <div>
                        <div style={{ fontWeight: 600 }}>
                          {tx.direction === "in" ? "Received" : "Sent"}
                        </div>
                        <div className="chat-time mono">
                          {shortKey(tx.counterparty)}
                        </div>
                      </div>
                    </div>
                    <div
                      className={`mono ${tx.direction === "in" ? "status-ok" : ""}`}
                      style={{ fontWeight: 600 }}
                    >
                      {tx.direction === "in" ? "+" : "-"}
                      {Number(tx.amount).toFixed(2)} {tx.asset}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === "settings" && (
          <div className="section">
            <div className="card">
              <div className="card-label">Account</div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>
                {user.displayName}
              </div>
              <div className="chat-time mono">
                @{user.username} {user.email ? `· ${user.email}` : "· Telegram"}
              </div>
              <button className="btn btn-sm" onClick={handleLogout}>
                <LogOut size={14} /> Sign Out
              </button>
            </div>
            <div className="card">
              <div className="card-label">Messenger Theme</div>
              <div className="theme-grid">
                {THEMES.map((t) => (
                  <button
                    key={t.id}
                    className={`theme-tile ${theme === t.id ? "active" : ""}`}
                    onClick={() => {
                      setTheme(t.id);
                      haptic("light");
                    }}
                  >
                    <div className="swatch" style={{ background: t.swatchBg }}>
                      <div
                        className="swatch-bar"
                        style={{ background: t.swatchCard }}
                      />
                      <div
                        className="swatch-dot"
                        style={{ background: t.swatchAccent }}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>
                        {t.name}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>
                        {t.tagline}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
            <div className="card">
              <div className="card-label">Android App</div>
              <a
                className="btn btn-sm"
                style={{ textDecoration: "none" }}
                href="https://github.com/markankamaransheogarat-sys/ping/releases/latest"
                target="_blank"
                rel="noreferrer"
              >
                <Smartphone size={14} /> Download Latest Android APK
              </a>
            </div>
            <div className="card">
              <div className="card-label">Self-Custody Key Backup</div>
              {showSecret && (
                <div
                  className="mono"
                  style={{
                    fontSize: 11.5,
                    wordBreak: "break-all",
                    padding: 10,
                    borderRadius: 10,
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                  }}
                >
                  {wallet.secretKey}
                </div>
              )}
              <div className="grid-2">
                <button
                  className="btn btn-sm"
                  onClick={() => setShowSecret((v) => !v)}
                >
                  {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                  {showSecret ? "Hide" : "Reveal"}
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => copyText(wallet.secretKey, "Secret key")}
                >
                  <Copy size={14} /> Copy Secret
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Active Chat Composer */}
      {tab === "chats" && activeChat && (
        <div className="composer-wrap">
          {showAttach && (
            <div className="attach-strip">
              <button
                className="chip active mono"
                onClick={() => sendQuickUsdcInChat("drop", "10")}
              >
                + Drop $10
              </button>
              <button
                className="chip active mono"
                onClick={() => sendQuickUsdcInChat("drop", "25")}
              >
                + Drop $25
              </button>
              <button
                className="chip mono"
                onClick={() => sendQuickUsdcInChat("envelope", "50")}
              >
                + Envelope $50
              </button>
              <button
                className="chip mono"
                onClick={() => sendQuickUsdcInChat("split", "25")}
              >
                + Split $25
              </button>
            </div>
          )}
          <div className="composer">
            <button
              className="icon-btn"
              onClick={() => setShowAttach((v) => !v)}
              aria-label="Attach USDC transfer"
            >
              <Paperclip size={18} />
            </button>
            <input
              className="composer-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") sendTextMessage();
              }}
              placeholder="Message or attach USDC…"
            />
            <button
              className="icon-btn accent"
              onClick={sendTextMessage}
              aria-label="Send message"
            >
              <Send size={17} />
            </button>
          </div>
        </div>
      )}

      {/* Bottom Navigation */}
      {!(tab === "chats" && activeChat) && (
        <nav className="bottom-nav">
          <button
            className={`nav-item ${tab === "chats" ? "active" : ""}`}
            onClick={() => setTab("chats")}
          >
            {totalUnread > 0 && <span className="nav-dot" />}
            <MessageCircle size={19} />
            <span>Chats</span>
          </button>
          <button
            className={`nav-item ${tab === "pay" ? "active" : ""}`}
            onClick={() => setTab("pay")}
          >
            <Zap size={19} />
            <span>Pay</span>
          </button>
          <button
            className={`nav-item ${tab === "wallet" ? "active" : ""}`}
            onClick={() => setTab("wallet")}
          >
            <Wallet size={19} />
            <span>Wallet</span>
          </button>
          <button
            className={`nav-item ${tab === "settings" ? "active" : ""}`}
            onClick={() => setTab("settings")}
          >
            <Settings size={19} />
            <span>Themes</span>
          </button>
        </nav>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
