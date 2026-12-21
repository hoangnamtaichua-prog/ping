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
  MessageCircle,
  Paperclip,
  Pin,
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

interface ChatMessage {
  id: string;
  sender: string;
  out: boolean;
  time: string;
  text?: string;
  kind?: "text" | "drop" | "envelope" | "split";
  amount?: string;
  asset?: SupportedAsset;
  note?: string;
  claimed?: boolean;
  sharesTotal?: number;
  sharesClaimed?: number;
  goal?: number;
  collected?: number;
  balanceId?: string;
}

interface ChatThread {
  id: string;
  name: string;
  handle: string;
  initials: string;
  category: "direct" | "escrow" | "bot";
  pinned?: boolean;
  online?: boolean;
  unread: number;
  messages: ChatMessage[];
}

const CHATS_STORAGE_KEY = "ping_chats_v2";

function nowHHMM(): string {
  const d = new Date();
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function shortKey(key: string): string {
  if (key.length < 14) return key;
  return `${key.slice(0, 6)}…${key.slice(-5)}`;
}

const DEFAULT_CHATS: ChatThread[] = [
  {
    id: "ping-vault",
    name: "Ping Vault",
    handle: "@ping_usdc_bot",
    initials: "PV",
    category: "bot",
    pinned: true,
    online: true,
    unread: 1,
    messages: [
      {
        id: "m1",
        sender: "Ping Vault",
        out: false,
        time: "09:12",
        text: "Welcome to Ping — a Telegram-grade messenger settled on Stellar USDC. Every chat supports instant drops, red envelopes, and escrow splits.",
      },
      {
        id: "m2",
        sender: "Ping Vault",
        out: false,
        time: "09:13",
        kind: "drop",
        amount: "25.00",
        asset: "USDC",
        note: "Welcome bonus drop (testnet demo)",
        claimed: false,
      },
    ],
  },
  {
    id: "weekend-split",
    name: "Lisbon Dinner Split",
    handle: "4 members · Soroban Escrow",
    initials: "LD",
    category: "escrow",
    online: true,
    unread: 2,
    messages: [
      {
        id: "s1",
        sender: "Alex K.",
        out: false,
        time: "18:40",
        text: "Booked the table for 4. Dropping the escrow split right here so nobody has to chase refunds.",
      },
      {
        id: "s2",
        sender: "Alex K.",
        out: false,
        time: "18:41",
        kind: "split",
        amount: "25.00",
        asset: "USDC",
        note: "Dinner bill · Auto-refund if deadline passes",
        goal: 100,
        collected: 50,
        claimed: false,
      },
    ],
  },
  {
    id: "elena",
    name: "Elena Morozova",
    handle: "@elena_m · Verified",
    initials: "EM",
    category: "direct",
    online: true,
    unread: 0,
    messages: [
      {
        id: "e1",
        sender: "Elena",
        out: false,
        time: "14:22",
        text: "Got the invoice! Sending the USDC envelope for the design sprint.",
      },
      {
        id: "e2",
        sender: "You",
        out: true,
        time: "14:24",
        kind: "envelope",
        amount: "120.00",
        asset: "USDC",
        note: "Sprint #4 bonus pool",
        sharesTotal: 4,
        sharesClaimed: 3,
        claimed: true,
      },
    ],
  },
  {
    id: "alex",
    name: "Alex Kovalev",
    handle: "@alexk",
    initials: "AK",
    category: "direct",
    online: false,
    unread: 0,
    messages: [
      {
        id: "a1",
        sender: "Alex",
        out: false,
        time: "Yesterday",
        text: "Ping me when you land — I'll split the cab in USDC.",
      },
    ],
  },
];

function loadChats(): ChatThread[] {
  try {
    const raw = localStorage.getItem(CHATS_STORAGE_KEY);
    if (!raw) return DEFAULT_CHATS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_CHATS;
  } catch {
    return DEFAULT_CHATS;
  }
}

function App() {
  const tg = getTelegramWebApp();
  const [theme, setTheme] = useState<ThemeId>(() => loadTheme());
  const [tab, setTab] = useState<Tab>("chats");
  const [chats, setChats] = useState<ChatThread[]>(() => loadChats());
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [draft, setDraft] = useState("");
  const [showAttach, setShowAttach] = useState(false);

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
  const wallet = useMemo(() => getOrCreateWallet(), []);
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

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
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
    const params = new URLSearchParams(window.location.search);
    const view = params.get("view");
    const dropId = params.get("drop");
    if (view === "drop" || view === "envelope" || view === "split") {
      setPayMode(view);
      setTab("pay");
    }
    if (dropId) {
      setActiveChatId("ping-vault");
      setChats((prev) =>
        prev.map((c) =>
          c.id === "ping-vault"
            ? {
                ...c,
                messages: [
                  ...c.messages,
                  {
                    id: `incoming-${dropId}`,
                    sender: "Ping Drop Link",
                    out: false,
                    time: nowHHMM(),
                    kind: "drop",
                    amount: params.get("amount") || "10.00",
                    asset: params.get("asset") === "XLM" ? "XLM" : "USDC",
                    note: `Claimable balance ${shortKey(dropId)}`,
                    balanceId: dropId,
                    claimed: false,
                  },
                ],
              }
            : c,
        ),
      );
    }
    refreshWallet();
  }, []);

  useEffect(() => {
    localStorage.setItem(CHATS_STORAGE_KEY, JSON.stringify(chats));
  }, [chats]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeChatId, chats.length]);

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

  const activeChat = chats.find((c) => c.id === activeChatId) || null;
  const totalUnread = chats.reduce((sum, c) => sum + c.unread, 0);

  const filteredChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return chats.filter((c) => {
      if (filter === "unread" && c.unread === 0) return false;
      if (filter === "escrow" && c.category !== "escrow") return false;
      if (filter === "bots" && c.category !== "bot") return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.handle.toLowerCase().includes(q) ||
        c.messages.some((m) =>
          (m.text || m.note || "").toLowerCase().includes(q),
        )
      );
    });
  }, [chats, search, filter]);

  const openChat = (id: string) => {
    setActiveChatId(id);
    setShowAttach(false);
    setChats((prev) =>
      prev.map((c) => (c.id === id ? { ...c, unread: 0 } : c)),
    );
    haptic("light");
  };

  const sendTextMessage = () => {
    const text = draft.trim();
    if (!text || !activeChat) return;
    const msg: ChatMessage = {
      id: `m-${Date.now()}`,
      sender: "You",
      out: true,
      time: nowHHMM(),
      text,
      kind: "text",
    };
    setChats((prev) =>
      prev.map((c) =>
        c.id === activeChat.id ? { ...c, messages: [...c.messages, msg] } : c,
      ),
    );
    setDraft("");
    haptic("light");
  };

  const sendQuickUsdcInChat = (
    kind: "drop" | "envelope" | "split",
    amount: string,
  ) => {
    if (!activeChat) return;
    const msg: ChatMessage = {
      id: `tx-${Date.now()}`,
      sender: "You",
      out: true,
      time: nowHHMM(),
      kind,
      amount: Number(amount).toFixed(2),
      asset: "USDC",
      note:
        kind === "drop"
          ? "Instant chat transfer"
          : kind === "envelope"
            ? "Group red envelope"
            : "Equal-share escrow split",
      sharesTotal: kind === "envelope" ? 4 : undefined,
      sharesClaimed: kind === "envelope" ? 1 : undefined,
      goal: kind === "split" ? Number(amount) * 4 : undefined,
      collected: kind === "split" ? Number(amount) : undefined,
      claimed: false,
    };
    setChats((prev) =>
      prev.map((c) =>
        c.id === activeChat.id ? { ...c, messages: [...c.messages, msg] } : c,
      ),
    );
    setShowAttach(false);
    haptic("success");
    showToast(`${kind.toUpperCase()} $${Number(amount).toFixed(2)} USDC sent`);
  };

  const handleCardAction = async (chatId: string, msg: ChatMessage) => {
    if (msg.claimed) return;
    if (msg.balanceId) {
      try {
        await claimDrop({
          claimerSecret: wallet.secretKey,
          balanceId: msg.balanceId,
        });
        await refreshWallet();
      } catch (err: any) {
        showToast(err?.message || "Claim failed (fund wallet first)");
        return;
      }
    }
    setChats((prev) =>
      prev.map((c) =>
        c.id !== chatId
          ? c
          : {
              ...c,
              messages: c.messages.map((m) =>
                m.id !== msg.id
                  ? m
                  : {
                      ...m,
                      claimed: true,
                      collected:
                        m.kind === "split" && m.goal
                          ? Math.min(
                              m.goal,
                              (m.collected || 0) + Number(m.amount || 0),
                            )
                          : m.collected,
                      sharesClaimed:
                        m.kind === "envelope" && m.sharesTotal
                          ? Math.min(m.sharesTotal, (m.sharesClaimed || 0) + 1)
                          : m.sharesClaimed,
                    },
              ),
            },
      ),
    );
    haptic("success");
    showToast(
      msg.kind === "split"
        ? `Chipped in ${msg.amount} ${msg.asset || "USDC"}`
        : `Claimed ${msg.amount} ${msg.asset || "USDC"}`,
    );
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
      } else {
        const targetChatId =
          payMode === "split" ? "weekend-split" : "ping-vault";
        const newMsg: ChatMessage = {
          id: `pay-${Date.now()}`,
          sender: "You",
          out: true,
          time: nowHHMM(),
          kind: payMode,
          amount: amt.toFixed(2),
          asset: payAsset,
          note:
            payNote.trim() ||
            (payMode === "drop"
              ? "Direct claimable link"
              : payMode === "envelope"
                ? `Split across ${payShares} claims`
                : "Soroban escrow pool"),
          sharesTotal:
            payMode === "envelope"
              ? Math.max(1, parseInt(payShares, 10) || 4)
              : undefined,
          sharesClaimed: payMode === "envelope" ? 0 : undefined,
          goal:
            payMode === "split"
              ? Math.max(amt, parseFloat(payGoal) || amt * 4)
              : undefined,
          collected: payMode === "split" ? amt : undefined,
          claimed: false,
        };
        setChats((prev) =>
          prev.map((c) =>
            c.id === targetChatId
              ? { ...c, messages: [...c.messages, newMsg] }
              : c,
          ),
        );
        setActiveChatId(targetChatId);
        setTab("chats");
        setPayNote("");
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

  const displayUsdc = Number(balances.usdc || 0).toFixed(2);
  const displayXlm = Number(balances.xlm || 0).toFixed(1);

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
              className={`avatar avatar-sm ${activeChat.category !== "direct" ? "accent" : ""}`}
            >
              {activeChat.initials}
              {activeChat.online && <span className="online-ring" />}
            </div>
            <div>
              <div className="brand-title">{activeChat.name}</div>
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
                <span className="dot-live" /> Stellar USDC · Testnet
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
            <div className="search-wrap">
              <div className="search-box">
                <Search size={16} />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search chats, @handles, USDC transfers…"
                />
              </div>
            </div>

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
                          ? "Escrow Splits"
                          : "Bots"}
                  </button>
                ),
              )}
            </div>

            <div>
              {filteredChats.map((chat) => {
                const last = chat.messages[chat.messages.length - 1];
                const preview = last?.text
                  ? last.text
                  : last?.kind === "drop"
                    ? `Drop · ${last.amount} ${last.asset || "USDC"}`
                    : last?.kind === "envelope"
                      ? `Envelope · ${last.amount} ${last.asset || "USDC"}`
                      : last?.kind === "split"
                        ? `Split Escrow · ${last.amount} ${last.asset || "USDC"}`
                        : "No messages yet";
                return (
                  <button
                    key={chat.id}
                    className="chat-row"
                    onClick={() => openChat(chat.id)}
                  >
                    <div
                      className={`avatar ${chat.category !== "direct" ? "accent" : ""}`}
                    >
                      {chat.initials}
                      {chat.online && <span className="online-ring" />}
                    </div>
                    <div className="chat-meta">
                      <div className="chat-top">
                        <span className="chat-name">
                          {chat.pinned && (
                            <Pin size={12} color="var(--accent)" />
                          )}
                          {chat.name}
                        </span>
                        <span className="chat-time mono">
                          {last?.time || ""}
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
            <div className="day-pill">Today · Settled on Stellar</div>
            {activeChat.messages.map((m) => (
              <div key={m.id} className={`msg-row ${m.out ? "out" : "in"}`}>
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
                      <span className="mono">{m.time}</span>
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
                          {m.sharesClaimed || 0}/{m.sharesTotal} shares claimed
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
                      className={`btn btn-sm ${m.claimed ? "" : "btn-primary"}`}
                      disabled={m.claimed}
                      onClick={() => handleCardAction(activeChat.id, m)}
                    >
                      {m.claimed ? (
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
                    {!m.out && <div className="msg-sender">{m.sender}</div>}
                    <div>{m.text}</div>
                    <div className="msg-foot mono">
                      {m.time}
                      {m.out && <CheckCheck size={13} color="var(--accent)" />}
                    </div>
                  </div>
                )}
              </div>
            ))}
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
              <div className="card-label">Android & PWA Install</div>
              <div
                style={{
                  fontSize: 13,
                  color: "var(--muted)",
                  lineHeight: 1.45,
                }}
              >
                Install Ping directly to your Android home screen via Chrome
                (“Add to Home screen”), or download the compiled APK artifact
                from GitHub Actions (`Android APK` workflow).
              </div>
              <a
                className="btn btn-sm"
                style={{ textDecoration: "none" }}
                href="https://github.com/markankamaransheogarat-sys/ping/actions"
                target="_blank"
                rel="noreferrer"
              >
                <Smartphone size={14} /> Open Android APK Builds
              </a>
            </div>

            <div className="card">
              <div className="card-label">Self-Custody Key Backup</div>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                Testnet key stored locally on this device only. Never share your
                secret key.
              </div>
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
