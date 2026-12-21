import {
  Horizon,
  Keypair,
  Asset,
  Operation,
  TransactionBuilder,
  Claimant,
  Networks,
  StrKey,
  rpc,
} from "@stellar/stellar-sdk";

export const TESTNET_HORIZON_URL =
  process.env.HORIZON_URL || "https://horizon-testnet.stellar.org";
export const TESTNET_RPC_URL =
  process.env.SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org";
export const TESTNET_NETWORK_PASSPHRASE = Networks.TESTNET;

/** Circle official Stellar Testnet USDC issuer. Override via USDC_ISSUER env var. */
export const TESTNET_USDC_ISSUER =
  process.env.USDC_ISSUER ||
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

export const TESTNET_USDC_ASSET = new Asset("USDC", TESTNET_USDC_ISSUER);

export const horizonServer = new Horizon.Server(TESTNET_HORIZON_URL);
export const rpcServer = new rpc.Server(TESTNET_RPC_URL);

export function resolveAsset(assetCode = "USDC", assetIssuer?: string): Asset {
  const code = assetCode.toUpperCase();
  if (code === "XLM") {
    return Asset.native();
  }
  if (code === "USDC") {
    return new Asset("USDC", assetIssuer || TESTNET_USDC_ISSUER);
  }
  if (!assetIssuer || !StrKey.isValidEd25519PublicKey(assetIssuer)) {
    throw new Error(`Unsupported asset or missing issuer for ${code}`);
  }
  return new Asset(code, assetIssuer);
}

/**
 * Returns XLM and USDC balances for a Stellar account (zeros if unfunded).
 */
export async function getAccountBalances(
  publicKey: string,
): Promise<{ xlm: string; usdc: string; funded: boolean }> {
  try {
    const account = await horizonServer.loadAccount(publicKey);
    let xlm = "0";
    let usdc = "0";
    for (const line of account.balances) {
      if (line.asset_type === "native") {
        xlm = line.balance;
      } else if (
        "asset_code" in line &&
        line.asset_code === "USDC" &&
        "asset_issuer" in line &&
        line.asset_issuer === TESTNET_USDC_ISSUER
      ) {
        usdc = line.balance;
      }
    }
    return { xlm, usdc, funded: true };
  } catch (err: any) {
    if (err?.response?.status === 404) {
      return { xlm: "0", usdc: "0", funded: false };
    }
    throw err;
  }
}

/**
 * Creates a Stellar Claimable Balance for Ping Drop (defaults to USDC).
 * If claimerPublicKey is provided, only that public key can claim before expiry;
 * after expiry, the sender can reclaim.
 */
export async function createPingDropBalance({
  senderSecret,
  amount,
  assetCode = "USDC",
  assetIssuer,
  expiryMinutes = 1440,
  claimerPublicKey,
}: {
  senderSecret: string;
  amount: string;
  assetCode?: string;
  assetIssuer?: string;
  expiryMinutes?: number;
  claimerPublicKey?: string;
}) {
  const senderKeypair = Keypair.fromSecret(senderSecret);
  const senderAccount = await horizonServer.loadAccount(
    senderKeypair.publicKey(),
  );
  const asset = resolveAsset(assetCode, assetIssuer);

  const relativeExpiry = Math.max(
    60,
    Math.floor(expiryMinutes * 60),
  ).toString();
  const claimants: Claimant[] = [];

  if (claimerPublicKey) {
    if (!StrKey.isValidEd25519PublicKey(claimerPublicKey)) {
      throw new Error("Invalid claimerPublicKey");
    }
    claimants.push(
      new Claimant(
        claimerPublicKey,
        Claimant.predicateBeforeRelativeTime(relativeExpiry),
      ),
    );
    claimants.push(
      new Claimant(
        senderKeypair.publicKey(),
        Claimant.predicateNot(
          Claimant.predicateBeforeRelativeTime(relativeExpiry),
        ),
      ),
    );
  } else {
    claimants.push(
      new Claimant(
        senderKeypair.publicKey(),
        Claimant.predicateNot(
          Claimant.predicateBeforeRelativeTime(relativeExpiry),
        ),
      ),
    );
  }

  const tx = new TransactionBuilder(senderAccount, {
    fee: "10000",
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.createClaimableBalance({
        asset,
        amount,
        claimants,
      }),
    )
    .setTimeout(60)
    .build();

  tx.sign(senderKeypair);
  return await horizonServer.submitTransaction(tx);
}

/**
 * Claims a Claimable Balance using the claimer's secret key.
 */
export async function claimPingDropBalance({
  claimerSecret,
  balanceId,
}: {
  claimerSecret: string;
  balanceId: string;
}) {
  const claimerKeypair = Keypair.fromSecret(claimerSecret);
  const claimerAccount = await horizonServer.loadAccount(
    claimerKeypair.publicKey(),
  );

  const tx = new TransactionBuilder(claimerAccount, {
    fee: "10000",
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.claimClaimableBalance({ balanceId }))
    .setTimeout(60)
    .build();

  tx.sign(claimerKeypair);
  return await horizonServer.submitTransaction(tx);
}

/**
 * Inspects a Claimable Balance from Horizon.
 */
export async function getClaimableBalance(balanceId: string) {
  return await horizonServer
    .claimableBalances()
    .claimableBalance(balanceId)
    .call();
}

/**
 * Checks an account's testnet existence or funds it with Friendbot if 404.
 */
export async function ensureFundedTestnetAccount(
  publicKey: string,
): Promise<boolean> {
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new Error("Invalid Stellar public key");
  }
  try {
    await horizonServer.loadAccount(publicKey);
    return true;
  } catch (err: any) {
    if (err?.response?.status === 404) {
      const res = await fetch(
        `https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`,
      );
      return res.ok;
    }
    throw err;
  }
}

/**
 * Bounded-timeout Horizon reachability check used by /health.
 */
export async function checkHorizonHealth(timeoutMs = 2500): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(TESTNET_HORIZON_URL, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
