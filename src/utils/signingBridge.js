const AUTO_LOCK_MS = 15 * 60 * 1000;

let worker = null;
let nextRequestId = 0;
const pendingRequests = new Map();

function isBrowser() {
  return typeof window !== 'undefined' && typeof Worker !== 'undefined';
}

function getWorker() {
  if (!isBrowser()) return null;
  if (!worker) {
    worker = new Worker(new URL('../workers/signingWorker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const { requestId, ok, error, ...result } = event.data || {};
      const pending = pendingRequests.get(requestId);
      if (!pending) return;
      pendingRequests.delete(requestId);
      if (ok) {
        pending.resolve(result);
      } else {
        pending.reject(new Error(error || 'Signing worker request failed'));
      }
    };
    worker.onerror = (event) => {
      pendingRequests.forEach(({ reject }) => {
        reject(new Error(event.message || 'Signing worker crashed'));
      });
      pendingRequests.clear();
      worker = null;
    };
  }
  return worker;
}

function callWorker(action, payload = {}) {
  const activeWorker = getWorker();
  if (!activeWorker) {
    return Promise.reject(new Error('Signing worker is not available'));
  }

  return new Promise((resolve, reject) => {
    const requestId = ++nextRequestId;
    pendingRequests.set(requestId, { resolve, reject });
    activeWorker.postMessage({ requestId, action, payload });
  });
}

export function getAutoLockMs() {
  return AUTO_LOCK_MS;
}

export async function unlockSigningWorker(privateKey, walletMeta = null) {
  const result = await callWorker('unlock', {
    privateKey,
    publicKey: walletMeta?.publicKey ?? null,
    address: walletMeta?.address ?? null,
  });
  return result;
}

export async function lockSigningWorker() {
  if (!worker) return { unlocked: false };
  return callWorker('lock');
}

export async function getSigningStatus() {
  if (!worker) return { unlocked: false, address: null, publicKey: null };
  return callWorker('status');
}

/** Explicit user export only (Show key / download). Do not use for signing. */
export async function exportWalletFromWorker() {
  const result = await callWorker('exportWallet');
  return result.wallet;
}

export async function buildTransactionInWorker(ctxSnapshot, buildSpec) {
  const status = await getSigningStatus();
  if (!status.unlocked) {
    throw new Error('Wallet is locked — unlock to sign transactions');
  }
  try {
    const result = await callWorker('buildTx', { ctxSnapshot, buildSpec });
    return result.built;
  } catch (err) {
    const msg = err?.message || String(err);
    if (!/import|Unknown signing worker action|not defined/i.test(msg)) {
      throw err;
    }
    // Fallback: sign on this turn only, then drop the local copy.
    const wallet = await exportWalletFromWorker();
    try {
      const { accountFromKnownKeys } = await import('./warthogAccount.js');
      const { ensureWorkerCrypto } = await import('./ensureBuffer.js');
      const { executeBuildSpec } = await import('./txBuildHandlers.js');
      await ensureWorkerCrypto();
      const { TransactionContext, RoundedFee, NonceId } = await import('warthog-js');
      const fee = RoundedFee.fromE8(BigInt(ctxSnapshot.feeE8), true);
      if (!fee) throw new Error('Invalid fee from node');
      const nonce = NonceId.fromNumber(Number(ctxSnapshot.nonceId));
      if (!nonce) throw new Error('Invalid nonce');
      const ctx = new TransactionContext(
        {
          pinHash: String(ctxSnapshot.pinHash).replace(/^0x/i, ''),
          pinHeight: Number(ctxSnapshot.pinHeight),
        },
        fee,
        nonce,
      );
      const account = await accountFromKnownKeys(wallet.privateKey, wallet.publicKey, wallet.address);
      return executeBuildSpec(ctx, account, buildSpec);
    } finally {
      if (wallet) wallet.privateKey = '';
    }
  }
}

export async function signMessageInWorker(message) {
  const status = await getSigningStatus();
  if (!status.unlocked) {
    throw new Error('Wallet is locked — unlock to sign messages');
  }
  const result = await callWorker('signMessage', { message });
  return result.signature;
}

/** SHA-256 + signature65 (r‖s‖recid). Used by the asset-metadata form. */
export async function signWarthogBytesInWorker(message) {
  const status = await getSigningStatus();
  if (!status.unlocked) {
    throw new Error('Wallet is locked — unlock in WartBunker to sign');
  }
  return callWorker('signBytes', { message });
}

export function terminateSigningWorker() {
  pendingRequests.forEach(({ reject }) => {
    reject(new Error('Signing worker terminated'));
  });
  pendingRequests.clear();
  if (worker) {
    worker.terminate();
    worker = null;
  }
}