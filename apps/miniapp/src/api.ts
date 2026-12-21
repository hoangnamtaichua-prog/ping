export const API_BASE =
  (import.meta as any).env?.VITE_PING_API_URL || "https://ping.404nfd.net";

const TOKEN_KEY = "ping_session_token_v2";

export interface ApiUser {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  telegramId: string | null;
  publicKey: string | null;
  createdAt: string;
}

export interface ApiMessage {
  id: number;
  chatId: number;
  senderId: number | null;
  senderName: string;
  kind: "text" | "drop" | "envelope" | "split";
  text?: string;
  amount?: string;
  asset?: "USDC" | "XLM";
  note?: string;
  txHash?: string;
  balanceId?: string;
  sharesTotal?: number;
  sharesClaimed?: number;
  goal?: number;
  collected?: number;
  claimedBy: number[];
  createdAt: string;
}

export interface ApiChat {
  id: number;
  kind: "direct" | "group" | "escrow" | "bot";
  title: string;
  handle: string;
  initials: string;
  unread: number;
  peerPublicKey: string | null;
  lastMessage: ApiMessage | null;
  createdAt: string;
}

export function getSavedToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function saveToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function req<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  const authToken = token ?? getSavedToken();
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const pingApi = {
  register(payload: {
    email: string;
    password: string;
    username: string;
    displayName: string;
    publicKey?: string;
  }) {
    return req<{ token: string; user: ApiUser }>(
      "/api/auth/register",
      { method: "POST", body: JSON.stringify(payload) },
      null,
    );
  },

  login(payload: { email: string; password: string; publicKey?: string }) {
    return req<{ token: string; user: ApiUser }>(
      "/api/auth/login",
      { method: "POST", body: JSON.stringify(payload) },
      null,
    );
  },

  loginTelegram(payload: { initData: string; publicKey?: string }) {
    return req<{ token: string; user: ApiUser }>(
      "/api/auth/telegram",
      { method: "POST", body: JSON.stringify(payload) },
      null,
    );
  },

  logout() {
    return req<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
  },

  me() {
    return req<{ user: ApiUser }>("/api/me");
  },

  searchUsers(q: string) {
    return req<{ users: ApiUser[] }>(
      `/api/users/search?q=${encodeURIComponent(q)}`,
    );
  },

  chats() {
    return req<{ chats: ApiChat[] }>("/api/chats");
  },

  openDirect(identifier: string) {
    const body =
      identifier.includes("@") && identifier.includes(".")
        ? { email: identifier }
        : { username: identifier };
    return req<{ chatId: number }>("/api/chats/direct", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  messages(chatId: number) {
    return req<{ messages: ApiMessage[] }>(`/api/chats/${chatId}/messages`);
  },

  sendMessage(
    chatId: number,
    payload: {
      kind?: "text" | "drop" | "envelope" | "split";
      text?: string;
      amount?: string;
      asset?: "USDC" | "XLM";
      note?: string;
      txHash?: string;
      balanceId?: string;
      sharesTotal?: number;
      goal?: number;
    },
  ) {
    return req<{ message: ApiMessage }>(`/api/chats/${chatId}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  claimMessage(messageId: number) {
    return req<{ message: ApiMessage }>(`/api/messages/${messageId}/claim`, {
      method: "POST",
    });
  },
};

export function openEventStream(
  token: string,
  handlers: {
    onMessage?: (msg: ApiMessage) => void;
    onMessageUpdated?: (msg: ApiMessage) => void;
    onChatUpdated?: () => void;
  },
): EventSource {
  const es = new EventSource(
    `${API_BASE}/api/events?token=${encodeURIComponent(token)}`,
  );
  es.addEventListener("message", (ev) => {
    try {
      handlers.onMessage?.(JSON.parse((ev as MessageEvent).data));
    } catch {}
  });
  es.addEventListener("message_updated", (ev) => {
    try {
      handlers.onMessageUpdated?.(JSON.parse((ev as MessageEvent).data));
    } catch {}
  });
  es.addEventListener("chat_updated", () => {
    handlers.onChatUpdated?.();
  });
  return es;
}
