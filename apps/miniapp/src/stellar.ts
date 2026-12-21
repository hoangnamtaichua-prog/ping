import {
  Keypair,
  Horizon,
  Networks,
  Asset,
  Operation,
  TransactionBuilder,
  Claimant,
} from "@stellar/stellar-sdk";

const STORAGE_KEY_SECRET = "ping_stellar_secret";
export const TESTNET_HORIZON_URL = "https://horizon-testnet.stellar.org";
export const TESTNET_USDC_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const TESTNET_USDC_ASSET = new Asset("USDC", TESTNET_USDC_ISSUER);
export const horizonServer = new Horizon.Server(TESTNET_HORIZON_URL);

export type SupportedAsset = "USDC" | "XLM";

export interface LocalWallet {
  publicKey: string;
  secretKey: string;
}

export interface WalletBalances {
  xlm: string;
  usdc: string;
  funded: boolean;
  hasUsdcTrustline: boolean;
}

export interface PaymentRecord {
  id: string;
  type: string;
  amount: string;
  asset: string;
  direction: "in" | "out";
  counterparty: string;
  createdAt: string;
}

export function getOrCreateWallet(): LocalWallet {
  let secret = localStorage.getItem(STORAGE_KEY_SECRET);
  let kp: Keypair;
  if (!secret) {
    kp = Keypair.random();
    localStorage.setItem(STORAGE_KEY_SECRET, kp.secret());
  } else {
    kp = Keypair.fromSecret(secret);
  }
  return {
    publicKey: kp.publicKey(),
    secretKey: kp.secret(),
  };
}

export async function fetchBalance(publicKey: string): Promise<WalletBalances> {
  try {
    const acc = await horizonServer.loadAccount(publicKey);
    let xlm = "0";
    let usdc = "0";
    let hasUsdcTrustline = false;

    for (const line of acc.balances) {
      if (line.asset_type === "native") {
        xlm = line.balance;
      } else if ("asset_code" in line && line.asset_code === "USDC") {
        usdc = line.balance;
        hasUsdcTrustline = true;
      }
    }
    return { xlm, usdc, funded: true, hasUsdcTrustline };
  } catch (err: any) {
    if (err?.response?.status === 404) {
      return { xlm: "0", usdc: "0", funded: false, hasUsdcTrustline: false };
    }
    throw err;
  }
}

export async function fundTestnetWallet(publicKey: string): Promise<boolean> {
  try {
    const res = await fetch(
      `https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`,
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function enableUsdcTrustline(
  senderSecret: string,
): Promise<string> {
  const kp = Keypair.fromSecret(senderSecret);
  const account = await horizonServer.loadAccount(kp.publicKey());

  const tx = new TransactionBuilder(account, {
    fee: "10000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.changeTrust({ asset: TESTNET_USDC_ASSET }))
    .setTimeout(60)
    .build();

  tx.sign(kp);
  const res = await horizonServer.submitTransaction(tx);
  return res.hash;
}

export async function fetchRecentPayments(
  publicKey: string,
  limit = 10,
): Promise<PaymentRecord[]> {
  try {
    const page = await horizonServer
      .payments()
      .forAccount(publicKey)
      .order("desc")
      .limit(limit)
      .call();

    return page.records
      .filter((r: any) => r.type === "payment" || r.type === "create_account")
      .map((r: any) => {
        const isCreate = r.type === "create_account";
        const amount = isCreate ? r.starting_balance : r.amount;
        const asset = isCreate
          ? "XLM"
          : r.asset_type === "native"
            ? "XLM"
            : r.asset_code || "ASSET";
        const direction: "in" | "out" = isCreate
          ? r.account === publicKey
            ? "in"
            : "out"
          : r.to === publicKey
            ? "in"
            : "out";
        const counterparty = isCreate
          ? direction === "in"
            ? r.funder
            : r.account
          : direction === "in"
            ? r.from
            : r.to;
        return {
          id: r.id,
          type: r.type,
          amount,
          asset,
          direction,
          counterparty: counterparty || "",
          createdAt: r.created_at,
        };
      });
  } catch {
    return [];
  }
}

export async function createDropLink({
  senderSecret,
  amount,
  asset = "USDC",
  expiryHours = 24,
}: {
  senderSecret: string;
  amount: string;
  asset?: SupportedAsset;
  expiryHours?: number;
}): Promise<{ balanceId: string; claimUrl: string }> {
  const senderKp = Keypair.fromSecret(senderSecret);
  const senderAccount = await horizonServer.loadAccount(senderKp.publicKey());

  const expirySeconds = expiryHours * 3600;
  const claimants = [
    new Claimant(
      senderKp.publicKey(),
      Claimant.predicateNot(
        Claimant.predicateBeforeRelativeTime(expirySeconds.toString()),
      ),
    ),
  ];

  const txAsset = asset === "USDC" ? TESTNET_USDC_ASSET : Asset.native();

  const tx = new TransactionBuilder(senderAccount, {
    fee: "10000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.createClaimableBalance({
        asset: txAsset,
        amount,
        claimants,
      }),
    )
    .setTimeout(60)
    .build();

  tx.sign(senderKp);
  const result: any = await horizonServer.submitTransaction(tx);
  const balanceId = result.hash || "";
  const claimUrl = `${window.location.origin}${window.location.pathname}?drop=${balanceId}&asset=${asset}`;
  return { balanceId, claimUrl };
}

export async function claimDrop({
  claimerSecret,
  balanceId,
}: {
  claimerSecret: string;
  balanceId: string;
}): Promise<boolean> {
  const claimerKp = Keypair.fromSecret(claimerSecret);
  const claimerAccount = await horizonServer.loadAccount(claimerKp.publicKey());

  const tx = new TransactionBuilder(claimerAccount, {
    fee: "10000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.claimClaimableBalance({ balanceId }))
    .setTimeout(60)
    .build();

  tx.sign(claimerKp);
  const res = await horizonServer.submitTransaction(tx);
  return !!res.hash;
}
