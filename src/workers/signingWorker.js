let privateKey = null;
let publicKey = null;
let address = null;

function normalizePrivateKeyHex(rawKey) {
  const privateKeyHex = String(rawKey).trim().replace(/^0x/i, '');
  if (privateKeyHex.length !== 64 || !/^[0-9a-fA-F]+$/.test(privateKeyHex)) {
    throw new Error('Invalid private key');
  }
  return privateKeyHex;
}

function normalizeWalletHex(value) {
  if (value == null) return null;
  const clean = String(value).trim().replace(/^0x/i, '');
  return clean || null;
}

function respond(requestId, payload) {
  self.postMessage({ requestId, ok: true, ...payload });
}

function respondError(requestId, error) {
  const message = error?.message || String(error);
  self.postMessage({
    requestId,
    ok: false,
    error: message,
  });
}

self.onmessage = async (event) => {
  const { requestId, action, payload = {} } = event.data || {};

  try {
    switch (action) {
      case 'unlock': {
        if (!payload.privateKey) {
          throw new Error('Missing private key');
        }
        privateKey = normalizePrivateKeyHex(payload.privateKey);

        const storedPublicKey = normalizeWalletHex(payload.publicKey);
        const storedAddress = normalizeWalletHex(payload.address);

        if (storedPublicKey && storedAddress) {
          publicKey = storedPublicKey;
          address = storedAddress;
        } else {
          throw new Error('Missing public key or address — log out and log in again');
        }

        respond(requestId, { unlocked: true, address, publicKey });
        break;
      }
      case 'lock': {
        privateKey = null;
        publicKey = null;
        address = null;
        respond(requestId, { unlocked: false });
        break;
      }
      case 'status': {
        respond(requestId, { unlocked: !!privateKey, address, publicKey });
        break;
      }
      case 'exportWallet': {
        if (!privateKey || !publicKey || !address) {
          throw new Error('Wallet is locked');
        }
        respond(requestId, {
          wallet: {
            privateKey,
            publicKey,
            address,
          },
        });
        break;
      }
      case 'signBytes': {
        if (!privateKey || !address) {
          throw new Error('Wallet is locked');
        }
        const { ethers } = await import('ethers');
        const priv = privateKey.startsWith('0x') ? privateKey : `0x${privateKey}`;
        const signingKey = new ethers.SigningKey(priv);
        const digest = ethers.sha256(ethers.toUtf8Bytes(String(payload.message ?? '')));
        const sig = signingKey.sign(digest);
        const r = sig.r.slice(2).padStart(64, '0');
        const s = sig.s.slice(2).padStart(64, '0');
        const yParity = sig.yParity ?? (typeof sig.v === 'number' ? sig.v % 2 : 0);
        const recid = Number(yParity).toString(16).padStart(2, '0');
        respond(requestId, {
          signature: `${r}${s}${recid}`.toLowerCase(),
          address,
        });
        break;
      }
      case 'signMessage': {
        if (!privateKey) {
          throw new Error('Wallet is locked');
        }
        const { ethers } = await import('ethers');
        const key = privateKey.startsWith('0x') ? privateKey : `0x${privateKey}`;
        const signature = await new ethers.Wallet(key).signMessage(payload.message);
        respond(requestId, { signature });
        break;
      }
      case 'buildTx': {
        if (!privateKey || !publicKey || !address) {
          throw new Error('Wallet is locked');
        }
        const { ensureWorkerCrypto } = await import('../utils/ensureBuffer.js');
        await ensureWorkerCrypto();
        const { accountFromKnownKeys } = await import('../utils/warthogAccount.js');
        const { executeBuildSpec } = await import('../utils/txBuildHandlers.js');
        const { TransactionContext, RoundedFee, NonceId } = await import('warthog-js');
        const ctxSnapshot = payload.ctxSnapshot || {};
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
        const account = await accountFromKnownKeys(privateKey, publicKey, address);
        const built = await executeBuildSpec(ctx, account, payload.buildSpec);
        respond(requestId, { built });
        break;
      }
      default:
        throw new Error(`Unknown signing worker action: ${action}`);
    }
  } catch (error) {
    respondError(requestId, error);
  }
};