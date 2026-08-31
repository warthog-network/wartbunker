import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useWallet } from './WalletContext';
import { useToast } from './Toast';
import FormattedNumber from './FormattedNumber.jsx';
import { useNumberDisplay } from './NumberDisplayContext.jsx';
import {
  createWarthogApi,
  DEFAULT_TX_FEE,
  formatSubmitError,
  formatSubmitResult,
  getNodeData,
  normalizeAssetHash,
  signAndSubmitTransaction,
} from '../utils/warthogClient.js';
import { computePoolSpotPrice, formatAssetPrice } from '../utils/dexPrice.js';
import { DEFAULT_NODE_URL } from '../utils/presetNodes.js';
import { readPublicSession } from '../utils/sessionWallet.js';
import AssetMark, { AssetTitle } from './AssetMark.jsx';
import { ZERO_ASSET_HASH } from '../utils/assetMetadata.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import {
  amountExceedsAvailable,
  formatBalanceBreakdown,
  insufficientFreeBalanceMessage,
  isValidAssetHash,
} from '../utils/warthogFormat.js';

const DEFAULT_MARKET_SLIPPAGE_PCT = 5;

const DexPage = ({ selectedNode: propSelectedNode, wallet: propWallet, embedded = false }) => {
  const {
    nextNonce: contextNextNonce,
    selectedNode: contextSelectedNode,
    nodeMinFeeStr,
    suggestedTxFee,
    isSigningUnlocked,
    isSessionLocked,
    dexPoolPrefill,
    setDexPoolPrefill,
    refreshBalance,
    assetBalances = [],
    balanceAvailable,
    balanceLocked,
    balance,
    addWatchedAsset,
  } = useWallet();

  const selectedNode = propSelectedNode || contextSelectedNode || DEFAULT_NODE_URL;
  const wallet = propWallet || readPublicSession();
  const account = wallet?.address || '';
  /** Always a usable fee string for forms + submit (context may load async). */
  const effectiveSuggestedFee =
    (typeof suggestedTxFee === 'string' && suggestedTxFee.trim()) || DEFAULT_TX_FEE;

  const toast = useToast();
  const {
    limitOrderBuyClasses,
    limitOrderSellClasses,
    liquidityPoolClasses,
  } = useNumberDisplay();

  // Primary UI: Market | Limit | Pool (liquidity deposit / withdraw)
  const [orderMode, setOrderMode] = useState('market'); // market | limit | pool
  /** true = you pay WART (buy asset); false = you pay asset (sell for WART) */
  const [payingWart, setPayingWart] = useState(true);
  const [selectedAsset, setSelectedAsset] = useState(null); // { hash, symbol, name, decimals }
  const [payAmount, setPayAmount] = useState('');
  const [limitPrice, setLimitPrice] = useState(''); // WART per 1 asset
  const [slippagePct, setSlippagePct] = useState(String(DEFAULT_MARKET_SLIPPAGE_PCT));
  const [swapConfirm, setSwapConfirm] = useState(false);
  const [txFee, setTxFee] = useState(effectiveSuggestedFee);
  const [nonceOverride, setNonceOverride] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showTokenPicker, setShowTokenPicker] = useState(false);
  const [manualHashInput, setManualHashInput] = useState('');
  const [assetDecimals, setAssetDecimals] = useState(8);

  const [spotPrice, setSpotPrice] = useState(null);
  const [marketInfo, setMarketInfo] = useState(null);
  const [marketLoading, setMarketLoading] = useState(false);

  const [paySpendable, setPaySpendable] = useState(null);
  const [paySpendableLoading, setPaySpendableLoading] = useState(false);

  const [results, setResults] = useState({});
  const [loading, setLoading] = useState({});

  // Advanced: liquidity / pool tools (kept for power users)
  const [advancedSubTab, setAdvancedSubTab] = useState('orders'); // orders | liquidity | pool | market
  const [liquidityMode, setLiquidityMode] = useState('deposit');
  const [positionPoolMode, setPositionPoolMode] = useState('deposit');
  const [poolAssetHash, setPoolAssetHash] = useState('');

  const feeHint = nodeMinFeeStr
    ? `Node minimum: ${nodeMinFeeStr} WART. Suggested: ${effectiveSuggestedFee} WART.`
    : `Suggested: ${effectiveSuggestedFee} WART.`;

  /** Resolve a fee string for submit without calling methods on undefined. */
  const resolveFormFee = (raw) => {
    const fromInput = raw != null && raw !== ''
      ? String(raw).trim().replace(',', '.')
      : '';
    if (fromInput && fromInput !== 'undefined' && fromInput !== 'null') {
      return fromInput;
    }
    return effectiveSuggestedFee;
  };

  useEffect(() => {
    setTxFee(effectiveSuggestedFee);
  }, [effectiveSuggestedFee]);

  useEffect(() => {
    import('../utils/encodeLimitPrice.js').catch(() => {});
  }, []);

  // Token list from watched balances
  const tokenOptions = useMemo(() => {
    return (assetBalances || []).map((a) => ({
      hash: (a.hash || '').toLowerCase().replace(/^0x/i, ''),
      symbol: a.name || a.customName || 'TOKEN',
      name: a.customName || a.name || 'Asset',
      decimals: a.decimals ?? 8,
      available: a.available ?? a.balance ?? '0',
      locked: a.locked ?? '0',
      total: a.total ?? a.balance ?? '0',
    })).filter((t) => t.hash && t.hash.length === 64);
  }, [assetBalances]);

  // Prefill from Overview "Manage in DEX"
  useEffect(() => {
    if (!dexPoolPrefill?.hash) return;
    const hash = dexPoolPrefill.hash.toLowerCase().replace(/^0x/i, '');
    const match = tokenOptions.find((t) => t.hash === hash);
    setSelectedAsset(match || {
      hash,
      symbol: dexPoolPrefill.name || 'TOKEN',
      name: dexPoolPrefill.name || 'Asset',
      decimals: 8,
    });
    setPoolAssetHash(hash);
    setManualHashInput(hash);
    setOrderMode('pool');
    setLiquidityMode('deposit');
    setPositionPoolMode('deposit');
    setAdvancedSubTab('pool');
    setDexPoolPrefill(null);
    // load pool after state settles
    setTimeout(() => loadPoolAndPosition(hash), 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dexPoolPrefill, setDexPoolPrefill]);

  // Auto-select first tracked asset if none chosen
  useEffect(() => {
    if (!selectedAsset && tokenOptions.length > 0) {
      setSelectedAsset(tokenOptions[0]);
      setAssetDecimals(tokenOptions[0].decimals ?? 8);
      setManualHashInput(tokenOptions[0].hash);
    }
  }, [tokenOptions, selectedAsset]);

  const assetHash = selectedAsset?.hash || '';

  // ==================== NONCE ====================
  const getSmartNonce = () => {
    if (!wallet?.address) return contextNextNonce ?? 0;
    const stored = localStorage.getItem(`warthogNextNonce_${wallet.address}`);
    const persistentNonce = stored ? Number(stored) : 0;
    return Math.max(persistentNonce, contextNextNonce ?? 0, 0);
  };

  const updateNonceAfterSuccess = (usedNonce) => {
    if (!wallet?.address) return;
    const newNonce = Math.max(getSmartNonce(), usedNonce + 1);
    localStorage.setItem(`warthogNextNonce_${wallet.address}`, newNonce);
  };

  const isNodeSuccess = (result) => {
    if (!result || result.error) return false;
    if (result.code !== undefined && result.code !== 0) return false;
    return true;
  };

  const getNodeError = (result) =>
    result?.error || result?.message || (result?.code != null ? `Node error (code ${result.code})` : null);

  // ==================== SAFE RENDER HELPERS ====================
  const safeStr = (v, fallback = '0') => {
    if (v == null) return fallback;
    if (typeof v === 'string') {
      const t = v.trim();
      return t || fallback;
    }
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return fallback;
      return String(v);
    }
    if (typeof v === 'object') {
      if (v.str != null && String(v.str).trim() !== '') return String(v.str);
      if (v.E8 !== undefined) return (Number(v.E8) / 100000000).toFixed(8);
      if (v.u64 !== undefined) {
        const decimals = Number.isFinite(Number(v.decimals))
          ? Math.min(18, Math.max(0, Number(v.decimals)))
          : 8;
        try {
          const value = BigInt(v.u64);
          const divisor = 10n ** BigInt(decimals);
          const whole = value / divisor;
          const frac = value % divisor;
          if (decimals === 0) return whole.toString();
          const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
          return fracStr ? `${whole}.${fracStr}` : whole.toString();
        } catch {
          return fallback;
        }
      }
      if (v.doubleAdjusted != null) return String(v.doubleAdjusted);
    }
    return fallback;
  };

  const query = async (key, path, method = 'GET', data = null) => {
    setLoading((prev) => ({ ...prev, [key]: true }));
    try {
      const api = await createWarthogApi(selectedNode);
      let result;
      if (method === 'POST') {
        const submitRes = await api.submitTransaction(data);
        result = submitRes.success
          ? { code: 0, data: submitRes.data }
          : { code: submitRes.code, error: submitRes.error };
      } else {
        result = await getNodeData(api, path);
      }
      setResults((prev) => ({ ...prev, [key]: result }));
      return result;
    } catch (err) {
      setResults((prev) => ({ ...prev, [key]: { error: err.message } }));
      throw err;
    } finally {
      setLoading((prev) => ({ ...prev, [key]: false }));
    }
  };

  const copyToClipboard = (text) => {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      toast.success('Copied to clipboard');
    }).catch(() => {});
  };

  // ==================== MARKET + BALANCE ====================
  const loadMarket = useCallback(async (hash) => {
    if (!hash || !isValidAssetHash(hash)) {
      setSpotPrice(null);
      setMarketInfo(null);
      return null;
    }
    setMarketLoading(true);
    try {
      const api = await createWarthogApi(selectedNode);
      const result = await getNodeData(api, `dex/market/${encodeURIComponent(hash)}`);
      if (result?.code === 0 && result.data) {
        const spot = computePoolSpotPrice(result.data);
        const asset = result.data.baseAsset || result.data.asset || {};
        const decimals = asset.decimals ?? 8;
        setSpotPrice(spot);
        setMarketInfo(result.data);
        setAssetDecimals(decimals);
        if (asset.name) {
          setSelectedAsset((prev) => (prev && prev.hash === hash
            ? { ...prev, symbol: asset.name, name: asset.name, decimals }
            : prev));
        }
        return { spot, data: result.data, decimals };
      }
      setSpotPrice(null);
      setMarketInfo(null);
      return null;
    } catch {
      setSpotPrice(null);
      setMarketInfo(null);
      return null;
    } finally {
      setMarketLoading(false);
    }
  }, [selectedNode]);

  useEffect(() => {
    if (assetHash) loadMarket(assetHash);
  }, [assetHash, loadMarket]);

  const refreshPaySpendable = useCallback(async ({ silent = false } = {}) => {
    if (!account || !selectedNode) {
      setPaySpendable(null);
      return null;
    }

    if (!silent) setPaySpendableLoading(true);
    try {
      const api = await createWarthogApi(selectedNode);

      if (payingWart) {
        const res = await api.getAccountWartBalance(account);
        if (!res.success) throw new Error(res.error || 'Failed to fetch WART balance');
        const breakdown = await formatBalanceBreakdown(res.data?.wart, { kind: 'wart' });
        const info = {
          side: 'buy',
          unit: 'WART',
          name: 'WART',
          decimals: 8,
          available: breakdown.available,
          locked: breakdown.locked,
          total: breakdown.total,
          hasLocked: breakdown.hasLocked,
        };
        setPaySpendable(info);
        return info;
      }

      if (!isValidAssetHash(assetHash)) {
        setPaySpendable(null);
        return null;
      }

      const res = await api.getAccountAssetBalance(account, assetHash);
      if (!res.success) throw new Error(res.error || 'Failed to fetch asset balance');
      const tokenInfo = res.data?.token || {};
      const decimals = tokenInfo.decimals ?? res.data?.balance?.total?.decimals ?? assetDecimals ?? 8;
      const breakdown = await formatBalanceBreakdown(res.data?.balance, {
        kind: 'token',
        decimals,
      });
      const info = {
        side: 'sell',
        unit: tokenInfo.name || selectedAsset?.symbol || 'asset',
        name: tokenInfo.name || selectedAsset?.name || 'Asset',
        decimals,
        assetHash,
        available: breakdown.available,
        locked: breakdown.locked,
        total: breakdown.total,
        hasLocked: breakdown.hasLocked,
      };
      setPaySpendable(info);
      setAssetDecimals(decimals);
      return info;
    } catch (err) {
      if (!silent) toast.error(err.message || 'Could not load spendable balance');
      setPaySpendable(null);
      return null;
    } finally {
      if (!silent) setPaySpendableLoading(false);
    }
  }, [account, selectedNode, payingWart, assetHash, assetDecimals, selectedAsset, toast]);

  useEffect(() => {
    const t = setTimeout(() => refreshPaySpendable({ silent: true }), 50);
    return () => clearTimeout(t);
  }, [refreshPaySpendable]);

  // Fallback spendable from context when live fetch not ready
  const displayPayAvailable = useMemo(() => {
    if (paySpendable) return paySpendable;
    if (payingWart) {
      return {
        available: balanceAvailable ?? balance ?? '0',
        locked: balanceLocked ?? '0',
        total: balance ?? balanceAvailable ?? '0',
        unit: 'WART',
        hasLocked: parseFloat(balanceLocked || '0') > 0,
      };
    }
    const match = tokenOptions.find((t) => t.hash === assetHash);
    if (match) {
      return {
        available: match.available,
        locked: match.locked,
        total: match.total,
        unit: match.symbol,
        hasLocked: parseFloat(match.locked || '0') > 0,
      };
    }
    return null;
  }, [paySpendable, payingWart, balanceAvailable, balanceLocked, balance, tokenOptions, assetHash]);

  // ==================== PRICE / ESTIMATE ====================
  const effectiveLimitPrice = useMemo(() => {
    if (orderMode === 'limit') {
      const p = parseFloat(String(limitPrice).replace(',', '.'));
      return Number.isFinite(p) && p > 0 ? p : null;
    }
    // Market: spot adjusted by slippage
    if (spotPrice == null || spotPrice <= 0) return null;
    const slip = Math.max(0, Math.min(50, parseFloat(slippagePct) || DEFAULT_MARKET_SLIPPAGE_PCT)) / 100;
    // Buy: willing to pay more → higher limit. Sell: willing to accept less → lower limit.
    return payingWart ? spotPrice * (1 + slip) : spotPrice * (1 - slip);
  }, [orderMode, limitPrice, spotPrice, slippagePct, payingWart]);

  const receiveEstimate = useMemo(() => {
    const amt = parseFloat(String(payAmount).replace(',', '.'));
    if (!Number.isFinite(amt) || amt <= 0 || effectiveLimitPrice == null || effectiveLimitPrice <= 0) {
      return null;
    }
    // Buy: pay WART → receive ~ amount / price asset
    // Sell: pay asset → receive ~ amount * price WART
    if (payingWart) return amt / effectiveLimitPrice;
    return amt * effectiveLimitPrice;
  }, [payAmount, effectiveLimitPrice, payingWart]);

  // ==================== ACTIONS ====================
  const fillMax = async () => {
    const info = paySpendable || (await refreshPaySpendable());
    if (!info) {
      toast.error(payingWart ? 'Could not load available WART' : 'Select an asset and load balance first');
      return;
    }
    setPayAmount(info.available);
    toast.success(`Filled available: ${info.available} ${info.unit}`);
  };

  const flipDirection = () => {
    setPayingWart((v) => !v);
    setPayAmount('');
  };

  const selectToken = (token) => {
    setSelectedAsset(token);
    setAssetDecimals(token.decimals ?? 8);
    setManualHashInput(token.hash);
    setShowTokenPicker(false);
    setPoolAssetHash(token.hash);
  };

  const applyManualHash = () => {
    let hash = manualHashInput.trim().replace(/^0x/i, '').toLowerCase();
    if (!isValidAssetHash(hash)) {
      toast.error('Asset hash must be 64 hex characters');
      return;
    }
    const match = tokenOptions.find((t) => t.hash === hash);
    const token = match || {
      hash,
      symbol: hash.slice(0, 4).toUpperCase(),
      name: 'Asset',
      decimals: assetDecimals || 8,
    };
    setSelectedAsset(token);
    setPoolAssetHash(hash);
    addWatchedAsset?.(hash, token.name !== 'Asset' ? token.name : '');
    toast.success('Asset selected');
  };

  const handleSwap = async () => {
    if (!assetHash || !isValidAssetHash(assetHash)) {
      toast.error('Select a token to swap');
      return;
    }
    const amountStr = String(payAmount).trim().replace(',', '.');
    if (!amountStr || parseFloat(amountStr) <= 0) {
      toast.error('Enter an amount');
      return;
    }
    if (!isSigningUnlocked) {
      toast.error(isSessionLocked ? 'Unlock your wallet to swap' : 'Wallet not loaded. Please log in again.');
      return;
    }

    let priceForEncode = effectiveLimitPrice;
    if (orderMode === 'limit') {
      const p = parseFloat(String(limitPrice).replace(',', '.'));
      if (!Number.isFinite(p) || p <= 0) {
        toast.error('Enter a valid limit price (WART per token)');
        return;
      }
      priceForEncode = p;
    } else if (priceForEncode == null) {
      // Try refresh market once
      const m = await loadMarket(assetHash);
      if (!m?.spot) {
        toast.error('No pool spot price — cannot place a market order. Try Limit instead.');
        return;
      }
      const slip = Math.max(0, Math.min(50, parseFloat(slippagePct) || DEFAULT_MARKET_SLIPPAGE_PCT)) / 100;
      priceForEncode = payingWart ? m.spot * (1 + slip) : m.spot * (1 - slip);
    }

    setLoading((prev) => ({ ...prev, swap: true }));
    setResults((prev) => ({ ...prev, swap: null }));

    try {
      const spendable = await refreshPaySpendable({ silent: true });
      let decimalsStr = String(assetDecimals || 8);
      if (spendable) {
        if (!payingWart && spendable.decimals != null) {
          decimalsStr = String(spendable.decimals);
        }
        if (amountExceedsAvailable(amountStr, spendable.available)) {
          const msg = insufficientFreeBalanceMessage({
            available: spendable.available,
            locked: spendable.locked,
            unit: spendable.unit,
          });
          setPayAmount(spendable.available);
          setResults((prev) => ({ ...prev, swap: formatSubmitError(msg) }));
          toast.error(msg);
          return;
        }
      }

      const { encodeLimitPriceHex } = await import('../utils/encodeLimitPrice.js');
      let limitHex;
      try {
        limitHex = await encodeLimitPriceHex(String(priceForEncode), decimalsStr, {
          ceil: payingWart, // buy rounds up (more aggressive)
        });
      } catch {
        limitHex = await encodeLimitPriceHex(String(priceForEncode), decimalsStr, {
          ceil: true,
        });
      }

      let nonceId = getSmartNonce();
      if (nonceOverride.trim() !== '') {
        const parsed = parseInt(nonceOverride, 10);
        if (!Number.isNaN(parsed)) nonceId = parsed;
      }

      if (!limitHex || typeof limitHex !== 'string' || limitHex.length !== 6) {
        throw new Error('Failed to encode limit price — try a different price or amount');
      }

      const api = await createWarthogApi(selectedNode);
      const { nonce, data } = await signAndSubmitTransaction(api, {
        nonceId,
        fee: resolveFormFee(txFee),
        buildSpec: {
          type: 'LIMIT_SWAP',
          assetHash,
          isBuy: payingWart,
          amount: amountStr,
          assetDecimals: decimalsStr,
          limitHex,
        },
      });

      setResults((prev) => ({ ...prev, swap: formatSubmitResult(data) }));
      updateNonceAfterSuccess(nonce);
      setNonceOverride('');

      const label = orderMode === 'market'
        ? (payingWart ? 'Market buy submitted' : 'Market sell submitted')
        : (payingWart ? 'Limit buy placed' : 'Limit sell placed');
      toast.success(
        orderMode === 'market'
          ? `${label} — may fill against the pool at your slippage price`
          : `${label} — funds may stay locked until the order fills`,
      );
      refreshPaySpendable({ silent: true });
      refreshBalance?.();
      loadMarket(assetHash);
    } catch (err) {
      console.error(err);
      let message =
        (typeof err?.message === 'string' && err.message) ||
        (typeof err === 'string' ? err : null) ||
        'Unknown error';
      // Guard against garbage like "undefined" from String(undefined) fee paths
      if (message === 'undefined' || message === 'null' || message === 'string undefined') {
        message = 'Swap failed — check fee, amount, and wallet unlock state, then try again';
      }
      if (/insufficient\s+(token\s+)?balance/i.test(message)) {
        const spendable = paySpendable || (await refreshPaySpendable({ silent: true }));
        if (spendable) {
          message = insufficientFreeBalanceMessage({
            available: spendable.available,
            locked: spendable.locked,
            unit: spendable.unit,
          });
        }
      }
      setResults((prev) => ({ ...prev, swap: formatSubmitError(message) }));
      toast.error('Swap failed: ' + message);
    } finally {
      setLoading((prev) => ({ ...prev, swap: false }));
    }
  };

  // ==================== ADVANCED: LIQUIDITY HANDLERS ====================
  const handleLiquidityDeposit = async () => {
    const assetHashRaw = (
      document.getElementById('liquidityAssetHash')?.value.trim()
      || poolAssetHash
      || assetHash
      || ''
    ).replace(/^0x/i, '');
    const assetAmountStr = document.getElementById('liquidityAssetAmount')?.value.trim() || '';
    const decimalsStr = document.getElementById('liquidityDecimals')?.value || String(assetDecimals || 8);
    const wartAmountStr = document.getElementById('liquidityWartAmount')?.value.trim() || '';
    const nonceOverrideRaw = document.getElementById('liquidityNonceOverride')?.value.trim() || '';
    let nonceId = getSmartNonce();
    if (nonceOverrideRaw !== '') {
      const parsed = parseInt(nonceOverrideRaw, 10);
      if (!Number.isNaN(parsed)) nonceId = parsed;
    }

    if (!assetHashRaw || !assetAmountStr || !wartAmountStr) {
      toast.error('Asset Hash, Asset Amount, and WART Amount are required');
      return;
    }
    if (!isSigningUnlocked) {
      toast.error(isSessionLocked ? 'Unlock your wallet to deposit liquidity' : 'Wallet not loaded. Please log in again.');
      return;
    }

    setLoading((prev) => ({ ...prev, liquidityDeposit: true }));
    setResults((prev) => ({ ...prev, liquidityDeposit: null }));

    try {
      const api = await createWarthogApi(selectedNode);
      const feeRaw = document.getElementById('liquidityDepositFee')?.value?.trim().replace(',', '.');
      const { nonce, data } = await signAndSubmitTransaction(api, {
        nonceId,
        fee: resolveFormFee(feeRaw),
        buildSpec: {
          type: 'LIQUIDITY_DEPOSIT',
          assetHash: assetHashRaw,
          assetAmount: assetAmountStr,
          decimals: decimalsStr,
          wartAmount: wartAmountStr,
        },
      });
      setResults((prev) => ({ ...prev, liquidityDeposit: formatSubmitResult(data) }));
      updateNonceAfterSuccess(nonce);
      toast.success('Liquidity deposit sent');
      refreshBalance?.();
    } catch (err) {
      setResults((prev) => ({ ...prev, liquidityDeposit: formatSubmitError(err.message || 'Unknown error') }));
      toast.error('Liquidity deposit failed: ' + (err.message || 'Unknown error'));
    } finally {
      setLoading((prev) => ({ ...prev, liquidityDeposit: false }));
    }
  };

  const handleLiquidityWithdraw = async () => {
    const assetHashRaw = (
      document.getElementById('liquidityWithdrawAssetHash')?.value.trim()
      || poolAssetHash
      || assetHash
      || ''
    ).replace(/^0x/i, '');
    const sharesStr = document.getElementById('liquidityWithdrawShares')?.value.trim() || '';
    const nonceOverrideRaw = document.getElementById('liquidityWithdrawNonceOverride')?.value.trim() || '';
    let nonceId = getSmartNonce();
    if (nonceOverrideRaw !== '') {
      const parsed = parseInt(nonceOverrideRaw, 10);
      if (!Number.isNaN(parsed)) nonceId = parsed;
    }

    if (!assetHashRaw || !sharesStr) {
      toast.error('Asset Hash and LP shares are required');
      return;
    }
    if (!isSigningUnlocked) {
      toast.error(isSessionLocked ? 'Unlock your wallet to withdraw liquidity' : 'Wallet not loaded. Please log in again.');
      return;
    }

    setLoading((prev) => ({ ...prev, liquidityWithdraw: true }));
    setResults((prev) => ({ ...prev, liquidityWithdraw: null }));

    try {
      const api = await createWarthogApi(selectedNode);
      const feeRaw = document.getElementById('liquidityWithdrawFee')?.value?.trim().replace(',', '.');
      const { nonce, data } = await signAndSubmitTransaction(api, {
        nonceId,
        fee: resolveFormFee(feeRaw),
        buildSpec: {
          type: 'LIQUIDITY_WITHDRAW',
          assetHash: assetHashRaw,
          shares: sharesStr,
        },
      });
      setResults((prev) => ({ ...prev, liquidityWithdraw: formatSubmitResult(data) }));
      updateNonceAfterSuccess(nonce);
      toast.success('Liquidity withdrawal sent');
      refreshBalance?.();
    } catch (err) {
      setResults((prev) => ({ ...prev, liquidityWithdraw: formatSubmitError(err.message || 'Unknown error') }));
      toast.error('Liquidity withdrawal failed: ' + (err.message || 'Unknown error'));
    } finally {
      setLoading((prev) => ({ ...prev, liquidityWithdraw: false }));
    }
  };

  const handlePositionPoolDeposit = async () => {
    const assetHashRaw = poolAssetHash.trim() || assetHash;
    const assetAmountStr = document.getElementById('positionPoolAssetAmount')?.value.trim() || '';
    const decimalsStr = document.getElementById('positionPoolDecimals')?.value || String(assetDecimals || 8);
    const wartAmountStr = document.getElementById('positionPoolWartAmount')?.value.trim() || '';
    const nonceOverrideRaw = document.getElementById('positionPoolNonceOverride')?.value.trim() || '';
    let nonceId = getSmartNonce();
    if (nonceOverrideRaw !== '') {
      const parsed = parseInt(nonceOverrideRaw, 10);
      if (!Number.isNaN(parsed)) nonceId = parsed;
    }

    if (!assetHashRaw || !assetAmountStr || !wartAmountStr) {
      toast.error('Load a pool first, then enter Asset Amount and WART Amount');
      return;
    }
    if (!isSigningUnlocked) {
      toast.error(isSessionLocked ? 'Unlock your wallet to deposit liquidity' : 'Wallet not loaded. Please log in again.');
      return;
    }

    setLoading((prev) => ({ ...prev, liquidityDeposit: true }));
    setResults((prev) => ({ ...prev, liquidityDeposit: null }));

    try {
      const api = await createWarthogApi(selectedNode);
      const feeRaw = document.getElementById('positionPoolDepositFee')?.value?.trim().replace(',', '.');
      const { nonce, data } = await signAndSubmitTransaction(api, {
        nonceId,
        fee: resolveFormFee(feeRaw),
        buildSpec: {
          type: 'LIQUIDITY_DEPOSIT',
          assetHash: assetHashRaw,
          assetAmount: assetAmountStr,
          decimals: decimalsStr,
          wartAmount: wartAmountStr,
        },
      });
      setResults((prev) => ({ ...prev, liquidityDeposit: formatSubmitResult(data) }));
      updateNonceAfterSuccess(nonce);
      toast.success('Liquidity deposit sent');
      loadPoolAndPosition(assetHashRaw);
      refreshBalance?.();
    } catch (err) {
      setResults((prev) => ({ ...prev, liquidityDeposit: formatSubmitError(err.message || 'Unknown error') }));
      toast.error('Liquidity deposit failed: ' + (err.message || 'Unknown error'));
    } finally {
      setLoading((prev) => ({ ...prev, liquidityDeposit: false }));
    }
  };

  const fillWithdrawFromLpBalance = () => {
    const balanceResult = results.myLiquidityBalance;
    if (!balanceResult || balanceResult.code !== 0) {
      toast.error('Load pool & position first');
      return;
    }
    const balData = balanceResult.data || {};
    const balanceInfo = balData.balance?.total || balData.balance || balData;
    const shares = safeStr(balanceInfo, '');
    if (!shares || shares === '0') {
      toast.error('No LP shares found for this pool');
      return;
    }
    const poolHash = poolAssetHash || assetHash || '';
    const assetInput = document.getElementById('liquidityWithdrawAssetHash');
    const sharesInput = document.getElementById('liquidityWithdrawShares');
    if (assetInput && poolHash) assetInput.value = poolHash;
    if (sharesInput) sharesInput.value = shares;
    toast.success('Filled withdraw form with your LP share balance');
  };

  const loadPoolAndPosition = async (assetHashOverride) => {
    const assetRaw = assetHashOverride || poolAssetHash || assetHash || document.getElementById('poolAssetHash')?.value?.trim() || '';
    if (!assetRaw) {
      toast.error('Please enter an Asset Hash');
      return;
    }
    let hash = assetRaw;
    if (hash.toLowerCase().startsWith('0x')) hash = hash.slice(2);
    if (hash.length !== 64) {
      toast.error('Asset Hash must be exactly 64 hex characters');
      return;
    }
    setPoolAssetHash(hash);
    await query('poolMarket', `dex/market/${encodeURIComponent(hash)}`);
    if (account) {
      await query('myAssetBalance', `account/${account}/balance/asset:${hash}`);
      await query('myLiquidityBalance', `account/${account}/balance/liquidity:${hash}`);
    }
  };

  // ==================== RENDER HELPERS ====================
  const renderTransactionResult = (result, type) => {
    if (!result) return null;
    const isSuccess = isNodeSuccess(result);
    const txHash = result.data?.txHash || result.txHash || result.data?.hash || null;

    return (
      <div className={`mt-4 rounded-2xl border p-4 ${isSuccess ? 'bg-emerald-950/40 border-emerald-700' : 'bg-red-950/40 border-red-700'}`}>
        <div className="flex items-center gap-3 mb-2">
          <div className={`w-7 h-7 rounded-full flex items-center justify-center text-sm ${isSuccess ? 'bg-emerald-500 text-white' : 'bg-red-500 text-white'}`}>
            {isSuccess ? '✓' : '!'}
          </div>
          <div>
            <div className={`font-semibold ${isSuccess ? 'text-emerald-400' : 'text-red-400'}`}>
              {isSuccess ? `${type} Submitted` : `${type} Failed`}
            </div>
            <div className="text-xs text-zinc-400">
              {isSuccess
                ? 'Sent to node · Check History for confirmation'
                : (getNodeError(result) || 'The node rejected this transaction')}
            </div>
          </div>
        </div>
        {txHash && (
          <div
            onClick={() => copyToClipboard(txHash)}
            className="mt-2 p-2 bg-zinc-950 rounded-xl border border-zinc-700 font-mono text-xs text-emerald-400 break-all cursor-pointer hover:text-emerald-300"
          >
            {txHash}
          </div>
        )}
        {result.error && <div className="mt-2 text-sm text-red-400">{result.error}</div>}
      </div>
    );
  };

  const renderPoolMarketCard = (result) => {
    try {
      if (!result || result.code !== 0 || !result.data) {
        return (
          <div className="mt-4 p-4 bg-zinc-950 border border-zinc-700 rounded-2xl text-sm text-zinc-400">
            No pool/market data available.
          </div>
        );
      }

      const d = result.data;
      const asset = d.asset || d.baseAsset || d.market?.asset || {};
      const liquidity = d.liquidityPool || d.liquidity || d.reserves || d.poolReserves || d.pool || {};
      const wartReserve = liquidity.wart || liquidity.WART || '0';
      const assetReserve = liquidity.asset || liquidity[asset.name] || liquidity.assetE8 || '0';
      const spot = computePoolSpotPrice(d);
      const priceRaw = d.price || d.spotPrice || d.doubleAdjustedPrice || d.marketPrice;
      const priceDisplayValue = spot ?? (
        priceRaw != null
          ? (typeof priceRaw === 'object' && priceRaw.doubleAdjusted != null
            ? priceRaw.doubleAdjusted
            : priceRaw)
          : null
      );

      return (
        <div className={`mt-4 bg-zinc-950 border rounded-2xl overflow-hidden ${liquidityPoolClasses.borderPanel}`}>
          <div className="px-4 py-3 bg-zinc-900 flex items-center justify-between border-b border-zinc-800">
            <div className="flex items-center gap-3">
              <AssetMark hash={asset.hash} name={asset.name} size="md" />
              <div>
                <div className="text-lg font-semibold text-white">
                  <AssetTitle hash={asset.hash} name={asset.name} />{' '}
                  <span className={liquidityPoolClasses.textFaint}>/ WART</span>
                </div>
                <div className="font-mono text-[10px] text-zinc-500">
                  {asset.decimals || 8} decimals
                </div>
              </div>
            </div>
            {asset.hash && (
              <button
                type="button"
                onClick={() => copyToClipboard(asset.hash)}
                className="text-right text-[10px] text-zinc-500 hover:text-zinc-300"
              >
                {asset.hash.slice(0, 8)}…{asset.hash.slice(-6)}
              </button>
            )}
          </div>
          <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-3">
              <div className="text-[9px] uppercase tracking-wider text-zinc-500 mb-1">WART reserve</div>
              <FormattedNumber value={wartReserve} variant="balance" className="text-xl font-semibold" />
            </div>
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-3">
              <div className="text-[9px] uppercase tracking-wider text-zinc-500 mb-1">{asset.name || 'Asset'} reserve</div>
              <FormattedNumber value={assetReserve} variant="balance" className="text-xl font-semibold" />
            </div>
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-3">
              <div className="text-[9px] uppercase tracking-wider text-zinc-500 mb-1">Spot</div>
              <FormattedNumber value={priceDisplayValue} overrides={{ maxDecimals: 8 }} className="text-xl font-semibold" />
              <div className="text-[10px] text-zinc-500">WART per {asset.name || 'asset'}</div>
            </div>
          </div>
        </div>
      );
    } catch {
      return (
        <pre className="mt-4 text-[10px] bg-black/60 p-3 rounded-xl overflow-auto max-h-60 text-zinc-400">
          {JSON.stringify(result, null, 2)}
        </pre>
      );
    }
  };

  const renderLiquiditySharesCard = (result) => {
    try {
      if (!result || result.code !== 0 || !result.data) return null;
      const balData = result.data || {};
      const assetInfo = balData.token || balData.asset || {};
      const balanceInfo = balData.balance?.total || balData.balance || balData;
      const assetName = assetInfo.name || 'Pool';
      return (
        <div className={`mt-4 border rounded-2xl p-4 ${liquidityPoolClasses.bgPanel} ${liquidityPoolClasses.border}`}>
          <div className={`text-xs tracking-wider font-medium ${liquidityPoolClasses.text}`}>YOUR LP SHARES</div>
          <FormattedNumber value={balanceInfo} variant="balance" className="text-3xl font-semibold mt-1 block" />
          <div className={`text-xs mt-1 ${liquidityPoolClasses.textMuted}`}>{assetName} pool</div>
        </div>
      );
    } catch {
      return null;
    }
  };

  const renderOpenOrdersCompact = (result, queriedAssetHash = null) => {
    if (!result || result.code !== 0) {
      return (
        <div className="mt-4 p-6 bg-zinc-950 border border-zinc-700 rounded-2xl text-center text-sm text-zinc-400">
          Failed to load orders
        </div>
      );
    }

    let assetGroups = [];
    const rawData = result.data;

    if (Array.isArray(rawData) && rawData.length > 0) {
      const first = rawData[0];
      if (first && (first.baseAsset || first.wartToAssetSwaps || first.assetToWartSwaps)) {
        assetGroups = rawData;
      } else {
        assetGroups = [{
          baseAsset: { name: 'Asset', hash: queriedAssetHash || 'unknown' },
          wartToAssetSwaps: rawData.filter((o) => o.isBuy !== false),
          assetToWartSwaps: rawData.filter((o) => o.isBuy === false),
        }];
      }
    } else if (rawData && typeof rawData === 'object' && (rawData.baseAsset || rawData.wartToAssetSwaps)) {
      assetGroups = [rawData];
    }

    if (assetGroups.length === 0) {
      return (
        <div className="mt-4 p-6 bg-zinc-950 border border-zinc-700 rounded-2xl text-center">
          <p className="text-zinc-300 font-medium text-sm">No open limit orders</p>
          <p className="text-xs text-zinc-500 mt-1">Your pending buy/sell orders will appear here.</p>
        </div>
      );
    }

    return (
      <div className="mt-4 space-y-3">
        {assetGroups.map((assetOrder, idx) => {
          const asset = assetOrder.baseAsset || {};
          const buyOrders = assetOrder.wartToAssetSwaps || [];
          const sellOrders = assetOrder.assetToWartSwaps || [];
          return (
            <div key={idx} className="bg-zinc-950 border border-zinc-700 rounded-2xl overflow-hidden">
              <div className="px-3 py-2 bg-zinc-900 border-b border-zinc-700 flex items-center justify-between">
                <span className="font-semibold text-white">
                  <AssetTitle hash={asset.hash} name={asset.name || 'Asset'} />
                </span>
                {asset.hash && (
                  <button type="button" onClick={() => copyToClipboard(asset.hash)} className="font-mono text-[10px] text-purple-400">
                    {asset.hash.slice(0, 8)}…{asset.hash.slice(-6)}
                  </button>
                )}
              </div>
              <div className="p-3 space-y-2 text-sm">
                {buyOrders.slice(0, 5).map((order, oIdx) => (
                  <div key={`b${oIdx}`} className="bg-zinc-900 border border-zinc-700 rounded-xl p-2">
                    <span className={limitOrderBuyClasses.text}>
                      Buy @ <FormattedNumber value={order.limit?.doubleAdjusted || order.limit} overrides={{ maxDecimals: 8 }} />
                    </span>
                    <span className="text-zinc-500 ml-2 text-xs">
                      <FormattedNumber value={order.filled?.str || order.filled || '0'} variant="balance" />
                      {' / '}
                      <FormattedNumber value={order.amount?.str || order.amount || '0'} variant="balance" />
                    </span>
                  </div>
                ))}
                {sellOrders.slice(0, 5).map((order, oIdx) => (
                  <div key={`s${oIdx}`} className="bg-zinc-900 border border-zinc-700 rounded-xl p-2">
                    <span className={limitOrderSellClasses.text}>
                      Sell @ <FormattedNumber value={order.limit?.doubleAdjusted || order.limit} overrides={{ maxDecimals: 8 }} />
                    </span>
                    <span className="text-zinc-500 ml-2 text-xs">
                      <FormattedNumber value={order.filled?.str || order.filled || '0'} variant="balance" />
                      {' / '}
                      <FormattedNumber value={order.amount?.str || order.amount || '0'} variant="balance" />
                    </span>
                  </div>
                ))}
                {buyOrders.length === 0 && sellOrders.length === 0 && (
                  <div className="text-xs text-zinc-500">No orders in this group</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const swapDisabled = loading.swap || !assetHash;
  const submitLabel = (() => {
    if (loading.swap) return orderMode === 'market' ? 'Swapping…' : 'Placing order…';
    if (!selectedAsset) return 'Select a token';
    if (!payAmount) return 'Enter an amount';
    if (orderMode === 'limit' && !limitPrice) return 'Enter limit price';
    if (orderMode === 'market' && spotPrice == null && !marketLoading) return 'No pool price';
    if (orderMode === 'market') return payingWart ? 'Buy' : 'Sell';
    return payingWart ? 'Place buy limit' : 'Place sell limit';
  })();

  const pairLabel = selectedAsset?.symbol
    ? (payingWart ? `WART → ${selectedAsset.symbol}` : `${selectedAsset.symbol} → WART`)
    : 'Pick a token';

  const poolPairLabel = selectedAsset?.symbol
    ? `${selectedAsset.symbol} / WART pool`
    : 'Pick a token for the pool';

  // Keep pool form hash fields in sync with selected token
  useEffect(() => {
    if (orderMode !== 'pool' || !assetHash) return;
    setPoolAssetHash(assetHash);
    const ids = ['liquidityAssetHash', 'liquidityWithdrawAssetHash', 'poolAssetHash'];
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el && 'value' in el) el.value = assetHash;
    });
    const decEl = document.getElementById('liquidityDecimals');
    if (decEl) decEl.value = String(assetDecimals || 8);
    const posDec = document.getElementById('positionPoolDecimals');
    if (posDec) posDec.value = String(assetDecimals || 8);
  }, [orderMode, assetHash, assetDecimals]);

  // ==================== UI ====================
  return (
    <div className={`swap-page w-full ${embedded ? 'max-w-none swap-page--embedded' : 'max-w-2xl mx-auto'}`}>
      {/* Mode: Market | Limit | Pool */}
      <div className={`dex-tabs flex w-full gap-1.5 p-1 bg-zinc-950/80 border border-zinc-800/80 rounded-full ${embedded ? 'mb-2.5' : 'mb-5'}`}>
        {[
          { id: 'market', label: 'Market' },
          { id: 'limit', label: 'Limit' },
          { id: 'pool', label: 'Pool' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => {
              setOrderMode(tab.id);
              if (tab.id === 'pool' && assetHash) {
                setPoolAssetHash(assetHash);
                setTimeout(() => loadPoolAndPosition(assetHash), 0);
              }
            }}
            className={`dex-tab-btn${orderMode === tab.id ? ' dex-tab-btn--active' : ''}`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ============ POOL / LIQUIDITY (restored) ============ */}
      {orderMode === 'pool' && (
        <div className={`swap-card w-full${embedded ? ' swap-card--soft' : ''}`}>
          <div className={`flex items-start justify-between gap-3 border-b border-zinc-800/50 ${embedded ? 'px-3 pt-3 pb-2.5 sm:px-4' : 'px-4 pt-4 pb-3'}`}>
            <div className="min-w-0">
              <h2 className={`font-semibold tracking-tight !text-zinc-100 !mb-0.5 ${embedded ? 'text-sm' : 'text-base'}`}>
                Liquidity pool
              </h2>
              <p className="text-[11px] text-zinc-600 tabular-nums truncate">{poolPairLabel}</p>
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  setLiquidityMode('deposit');
                  setPositionPoolMode('deposit');
                }}
                className={`swap-chip-btn${liquidityMode === 'deposit' ? ' swap-chip-btn--active' : ''}`}
              >
                Deposit
              </button>
              <button
                type="button"
                onClick={() => {
                  setLiquidityMode('withdraw');
                  setPositionPoolMode('withdraw');
                }}
                className={`swap-chip-btn${liquidityMode === 'withdraw' ? ' swap-chip-btn--active' : ''}`}
              >
                Withdraw
              </button>
            </div>
          </div>

          {!selectedAsset && (
            <div className="swap-empty-banner mt-3">
              {embedded
                ? <>Pick a token under Your Assets, or paste a hash below. First deposit can create the pool.</>
                : <>Select a token or paste an asset hash. Depositing asset + WART creates or tops up the pool.</>}
            </div>
          )}

          <div className={`${embedded ? 'p-2.5 sm:p-3' : 'p-4'} space-y-2.5`}>
            {/* Token + load pool */}
            <div className="swap-panel !min-h-0">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-xs text-zinc-500">Pool token</span>
                <button
                  type="button"
                  onClick={() => loadPoolAndPosition(assetHash || poolAssetHash)}
                  disabled={loading.poolMarket || !(assetHash || poolAssetHash)}
                  className="swap-chip-btn"
                >
                  {loading.poolMarket ? 'Loading…' : 'Load pool'}
                </button>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setShowTokenPicker(true)}
                  className="swap-token-btn"
                >
                  <AssetMark
                    hash={selectedAsset?.hash}
                    name={selectedAsset?.symbol}
                    size="xs"
                    rounded="rounded-full"
                  />
                  <span>{selectedAsset?.symbol || 'Select'}</span>
                  <span className="text-zinc-500 text-xs">▾</span>
                </button>
                <input
                  id="poolAssetHash"
                  value={poolAssetHash || assetHash}
                  onChange={(e) => {
                    setPoolAssetHash(e.target.value);
                    setManualHashInput(e.target.value);
                  }}
                  placeholder="Or paste 64-char asset hash"
                  className="input !mb-0 flex-1 min-w-[10rem] font-mono text-xs"
                />
              </div>
              <p className="text-[10px] text-zinc-600 mt-2 leading-relaxed">
                Deposit asset + WART to mint LP shares. If the pool doesn&apos;t exist yet, the first deposit creates it.
              </p>
            </div>

            {results.poolMarket && renderPoolMarketCard(results.poolMarket)}
            {results.myLiquidityBalance && renderLiquiditySharesCard(results.myLiquidityBalance)}

            {liquidityMode === 'deposit' ? (
              <>
                <div className="swap-legs">
                  <div className="swap-panel">
                    <div className="flex items-center justify-between mb-2.5">
                      <span className="text-xs text-zinc-500">You deposit</span>
                      <span className="text-[10px] text-zinc-600">{selectedAsset?.symbol || 'Asset'}</span>
                    </div>
                    <div className="swap-amount-row">
                      <div className="swap-amount-value">
                        <input
                          id="liquidityAssetAmount"
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowTokenPicker(true)}
                        className="swap-token-btn"
                      >
                        <AssetMark
                          hash={selectedAsset?.hash}
                          name={selectedAsset?.symbol}
                          size="xs"
                          rounded="rounded-full"
                        />
                        <span>{selectedAsset?.symbol || 'Select'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="swap-legs-flip">
                    <div
                      className="swap-flip-btn !cursor-default opacity-90"
                      title="Both sides deposited together"
                      aria-hidden
                    >
                      <span className="text-sm font-semibold text-zinc-400">+</span>
                    </div>
                  </div>

                  <div className="swap-panel">
                    <div className="flex items-center justify-between mb-2.5">
                      <span className="text-xs text-zinc-500">You deposit</span>
                      <span className="text-[10px] text-zinc-600">WART</span>
                    </div>
                    <div className="swap-amount-row">
                      <div className="swap-amount-value">
                        <input
                          id="liquidityWartAmount"
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                        />
                      </div>
                      <div className="swap-token-static flex items-center gap-2 px-3 py-2 rounded-full bg-zinc-950/80 border border-zinc-700/80">
                        <AssetMark hash={ZERO_ASSET_HASH} name="WART" size="xs" rounded="rounded-full" />
                        <span className="font-semibold text-zinc-100 text-sm">WART</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Hidden fields used by deposit handlers */}
                <input id="liquidityAssetHash" type="hidden" defaultValue={assetHash} />
                <input id="liquidityDecimals" type="hidden" defaultValue={String(assetDecimals || 8)} />
                <input id="positionPoolAssetAmount" type="hidden" />
                <input id="positionPoolWartAmount" type="hidden" />
                <input id="positionPoolDecimals" type="hidden" defaultValue={String(assetDecimals || 8)} />
                <input id="positionPoolDepositFee" type="hidden" defaultValue={effectiveSuggestedFee} />
                <input id="positionPoolNonceOverride" type="hidden" />

                <div className="swap-panel !min-h-0 space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <span className="swap-adv-label">Fee (WART)</span>
                      <input
                        id="liquidityDepositFee"
                        type="text"
                        inputMode="decimal"
                        defaultValue={effectiveSuggestedFee}
                        className="input !mb-0 text-sm"
                      />
                    </div>
                    <div>
                      <span className="swap-adv-label">Nonce override <span className="text-zinc-600 font-normal">(optional)</span></span>
                      <input
                        id="liquidityNonceOverride"
                        type="number"
                        placeholder="Auto"
                        className="input !mb-0 text-sm"
                      />
                    </div>
                  </div>
                  <p className="swap-adv-hint">
                    Ratio of asset:WART should match the pool when it already exists. First deposit sets the initial price.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    // Mirror amounts into position-pool ids for optional path
                    const a = document.getElementById('liquidityAssetAmount')?.value || '';
                    const w = document.getElementById('liquidityWartAmount')?.value || '';
                    const pa = document.getElementById('positionPoolAssetAmount');
                    const pw = document.getElementById('positionPoolWartAmount');
                    if (pa) pa.value = a;
                    if (pw) pw.value = w;
                    handleLiquidityDeposit();
                  }}
                  disabled={loading.liquidityDeposit || !assetHash}
                  className="swap-cta-btn"
                >
                  {loading.liquidityDeposit ? 'Depositing…' : 'Deposit liquidity'}
                </button>
                {results.liquidityDeposit && renderTransactionResult(results.liquidityDeposit, 'Liquidity Deposit')}
              </>
            ) : (
              <>
                <div className="swap-panel">
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="text-xs text-zinc-500">LP shares to redeem</span>
                    <button type="button" onClick={fillWithdrawFromLpBalance} className="swap-chip-btn">
                      Fill from position
                    </button>
                  </div>
                  <div className="swap-amount-row">
                    <div className="swap-amount-value">
                      <input
                        id="liquidityWithdrawShares"
                        type="text"
                        inputMode="decimal"
                        placeholder="0"
                      />
                    </div>
                    <div className="swap-token-static flex items-center gap-2 px-3 py-2 rounded-full bg-zinc-950/80 border border-zinc-700/80">
                      <span className="w-6 h-6 rounded-full bg-amber-700/80 text-zinc-100 text-xs font-bold flex items-center justify-center">LP</span>
                      <span className="font-semibold text-zinc-100 text-sm">Shares</span>
                    </div>
                  </div>
                </div>

                <input id="liquidityWithdrawAssetHash" type="hidden" defaultValue={assetHash || poolAssetHash} />

                <div className="swap-panel !min-h-0 space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <span className="swap-adv-label">Fee (WART)</span>
                      <input
                        id="liquidityWithdrawFee"
                        type="text"
                        inputMode="decimal"
                        defaultValue={effectiveSuggestedFee}
                        className="input !mb-0 text-sm"
                      />
                    </div>
                    <div>
                      <span className="swap-adv-label">Nonce override <span className="text-zinc-600 font-normal">(optional)</span></span>
                      <input
                        id="liquidityWithdrawNonceOverride"
                        type="number"
                        placeholder="Auto"
                        className="input !mb-0 text-sm"
                      />
                    </div>
                  </div>
                  <p className="swap-adv-hint">Redeems LP shares for underlying asset + WART from the pool.</p>
                </div>

                <button
                  type="button"
                  onClick={handleLiquidityWithdraw}
                  disabled={loading.liquidityWithdraw || !(assetHash || poolAssetHash)}
                  className="swap-cta-btn"
                >
                  {loading.liquidityWithdraw ? 'Withdrawing…' : 'Withdraw liquidity'}
                </button>
                {results.liquidityWithdraw && renderTransactionResult(results.liquidityWithdraw, 'Liquidity Withdrawal')}
              </>
            )}
          </div>
        </div>
      )}

      {/* ============ MARKET / LIMIT SWAP ============ */}
      {orderMode !== 'pool' && (
      <div className={`swap-card w-full${embedded ? ' swap-card--soft' : ''}`}>
        <div className={`flex items-start justify-between gap-3 border-b border-zinc-800/50 ${embedded ? 'px-3 pt-3 pb-2.5 sm:px-4' : 'px-4 pt-4 pb-3'}`}>
          <div>
            <h2 className={`font-semibold tracking-tight !text-zinc-100 !mb-0.5 ${embedded ? 'text-sm' : 'text-base'}`}>
              {orderMode === 'market' ? 'Swap' : 'Limit order'}
            </h2>
            <p className="text-[11px] text-zinc-600 tabular-nums">{pairLabel}</p>
          </div>
          <div className="text-right">
            {spotPrice != null ? (
              <div className="text-[11px] text-zinc-500 tabular-nums">
                <span className="text-zinc-600 block text-[10px] uppercase tracking-wide mb-0.5">Spot</span>
                <span className="text-zinc-300">
                  {formatAssetPrice(spotPrice, 8)}
                </span>
                <span className="text-zinc-600"> WART</span>
              </div>
            ) : marketLoading ? (
              <div className="text-[11px] text-zinc-600">Loading price…</div>
            ) : selectedAsset ? (
              <div className="text-[11px] text-zinc-600">No pool price</div>
            ) : null}
          </div>
        </div>

        {!selectedAsset && (
          <div className="swap-empty-banner mt-3">
            {embedded
              ? <>No tracked tokens yet. Add one under Your Assets, then pick it here.</>
              : <>No tracked tokens yet. Add assets on <span className="text-zinc-300">Home</span>, then select a token.</>}
          </div>
        )}

        <div className={`${embedded ? 'p-2.5 sm:p-3' : 'p-4'} space-y-2.5`}>
          <div className="swap-legs">
            {/* You pay */}
            <div className="swap-panel">
              <div className="flex items-start justify-between gap-3 mb-2.5">
                <span className="text-xs text-zinc-500 shrink-0 pt-0.5">You pay</span>
                {displayPayAvailable && (
                  <button
                    type="button"
                    onClick={fillMax}
                    className="swap-balance-btn"
                    title="Use available balance"
                  >
                    <span className="text-zinc-500">Available </span>
                    <span className="text-zinc-300 tabular-nums">
                      <FormattedNumber value={displayPayAvailable.available} variant="balance" className="!text-zinc-300" />
                    </span>
                    <span className="text-zinc-500"> {displayPayAvailable.unit}</span>
                    {displayPayAvailable.hasLocked ? (
                      <span className="block text-[10px] text-zinc-600 mt-0.5">
                        Locked{' '}
                        <span className="text-amber-500/80 tabular-nums">
                          <FormattedNumber value={displayPayAvailable.locked} variant="balance" className="!text-amber-500/80" />
                        </span>
                      </span>
                    ) : null}
                  </button>
                )}
              </div>
              <div className="swap-amount-row">
                <div className="swap-amount-value">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="0"
                    title={payAmount || undefined}
                  />
                </div>
                <button type="button" onClick={fillMax} className="swap-chip-btn">
                  MAX
                </button>
                {payingWart ? (
                  <div className="swap-token-static flex items-center gap-2 px-3 py-2 rounded-full bg-zinc-950/80 border border-zinc-700/80">
                    <AssetMark hash={ZERO_ASSET_HASH} name="WART" size="xs" rounded="rounded-full" />
                    <span className="font-semibold text-zinc-100 text-sm">WART</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowTokenPicker(true)}
                    className="swap-token-btn"
                  >
                    <AssetMark
                      hash={selectedAsset?.hash}
                      name={selectedAsset?.symbol}
                      size="xs"
                      rounded="rounded-full"
                    />
                    <span>{selectedAsset?.symbol || 'Select'}</span>
                    <span className="text-zinc-500 text-xs">▾</span>
                  </button>
                )}
              </div>
            </div>

            {/* Flip — overlaps both panels so they sit closer */}
            <div className="swap-legs-flip">
              <button
                type="button"
                onClick={flipDirection}
                className="swap-flip-btn"
                title="Flip direction"
                aria-label="Flip swap direction"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4" />
                </svg>
              </button>
            </div>

            {/* You receive */}
            <div className="swap-panel">
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-xs text-zinc-500">You receive</span>
                {orderMode === 'market' && (
                  <span className="text-[10px] text-zinc-600">Estimate · {slippagePct}% slip</span>
                )}
                {orderMode === 'limit' && limitPrice && (
                  <span className="text-[10px] text-zinc-600">At your limit</span>
                )}
              </div>
              <div className="swap-amount-row">
                <div
                  className="swap-amount-value text-white"
                  title={receiveEstimate != null ? String(receiveEstimate) : undefined}
                >
                  {receiveEstimate != null ? (
                    <FormattedNumber value={receiveEstimate} overrides={{ maxDecimals: 8 }} className="!text-white" />
                  ) : (
                    <span className="text-zinc-700">0</span>
                  )}
                </div>
                {!payingWart ? (
                  <div className="swap-token-static flex items-center gap-2 px-3 py-2 rounded-full bg-zinc-950/80 border border-zinc-700/80">
                    <AssetMark hash={ZERO_ASSET_HASH} name="WART" size="xs" rounded="rounded-full" />
                    <span className="font-semibold text-zinc-100 text-sm">WART</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowTokenPicker(true)}
                    className="swap-token-btn"
                  >
                    <AssetMark
                      hash={selectedAsset?.hash}
                      name={selectedAsset?.symbol}
                      size="xs"
                      rounded="rounded-full"
                    />
                    <span>{selectedAsset?.symbol || 'Select'}</span>
                    <span className="text-zinc-500 text-xs">▾</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Limit price field (limit mode only) */}
          {orderMode === 'limit' && (
            <div className="swap-panel">
              <label className="text-xs text-zinc-500 block mb-2">
                Limit price <span className="text-zinc-600">(WART per {selectedAsset?.symbol || 'token'})</span>
              </label>
              <div className="swap-amount-row">
                <div className="swap-amount-value">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={limitPrice}
                    onChange={(e) => setLimitPrice(e.target.value)}
                    placeholder={spotPrice != null ? formatAssetPrice(spotPrice, 8) : '0.0'}
                    title={limitPrice || undefined}
                  />
                </div>
                {spotPrice != null && (
                  <button
                    type="button"
                    onClick={() => setLimitPrice(String(spotPrice))}
                    className="swap-chip-btn"
                  >
                    Use spot
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Summary */}
          <div className="swap-summary space-y-1.5 text-[11px] text-zinc-500">
            {orderMode === 'market' && effectiveLimitPrice != null && (
              <div className="flex justify-between gap-3">
                <span>Max price (slippage)</span>
                <span className="text-zinc-400 tabular-nums shrink-0">
                  {formatAssetPrice(effectiveLimitPrice, 8)} WART
                </span>
              </div>
            )}
            {orderMode === 'limit' && effectiveLimitPrice != null && (
              <div className="flex justify-between gap-3">
                <span>Your limit</span>
                <span className="text-zinc-400 tabular-nums shrink-0">
                  {formatAssetPrice(effectiveLimitPrice, 8)} / {selectedAsset?.symbol || 'token'}
                </span>
              </div>
            )}
            <div className="flex justify-between gap-3">
              <span>Network fee</span>
              <span className="text-zinc-400 tabular-nums shrink-0">{txFee || effectiveSuggestedFee} WART</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSwapConfirm(true)}
            disabled={swapDisabled || submitLabel === 'Select a token' || submitLabel === 'Enter an amount' || submitLabel === 'Enter limit price' || submitLabel === 'No pool price'}
            className="swap-cta-btn"
          >
            {submitLabel}
          </button>

          {results.swap && renderTransactionResult(
            results.swap,
            orderMode === 'market'
              ? (payingWart ? 'Market Buy' : 'Market Sell')
              : (payingWart ? 'Limit Buy' : 'Limit Sell'),
          )}
        </div>
      </div>
      )}

      {!embedded && orderMode !== 'pool' && (
        <p className="swap-hint">
          {orderMode === 'market'
            ? 'Market uses pool spot ± slippage so the order can fill right away.'
            : 'Limit rests on the book until matched. Locked balance frees when filled or cancelled.'}
        </p>
      )}
      {!embedded && orderMode === 'pool' && (
        <p className="swap-hint">
          Deposit asset + WART to mint LP shares. First deposit creates the pool and sets the initial price.
        </p>
      )}

      {/* Advanced — Market & Limit only: fee, nonce, slippage */}
      {(orderMode === 'market' || orderMode === 'limit') && (
        <div className={`swap-advanced${embedded ? ' mt-3' : ''}`}>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="swap-advanced-btn"
            aria-expanded={showAdvanced}
          >
            <span className={`swap-advanced-chevron${showAdvanced ? ' is-open' : ''}`} aria-hidden>
              ▶
            </span>
            <span className="flex-1 text-left">
              <span className="block font-medium text-zinc-300 text-sm">Advanced</span>
              <span className="block text-[11px] text-zinc-600 mt-0.5">
                Fee, nonce &amp; slippage
              </span>
            </span>
            <span className="text-[11px] text-zinc-600 shrink-0">{showAdvanced ? 'Hide' : 'Show'}</span>
          </button>

          {showAdvanced && (
            <div className="px-3 sm:px-4 pb-4 border-t border-zinc-800/80 space-y-3 pt-3">
              <div className="swap-adv-section">
                <div className="swap-adv-field">
                  <span className="swap-adv-label">Network fee (WART)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={txFee}
                    onChange={(e) => setTxFee(e.target.value)}
                    className="input !mb-0 text-sm"
                  />
                  <p className="swap-adv-hint">{feeHint}</p>
                </div>

                <div className="swap-adv-field">
                  <span className="swap-adv-label">Nonce override <span className="text-zinc-600 font-normal">(optional)</span></span>
                  <input
                    type="number"
                    value={nonceOverride}
                    onChange={(e) => setNonceOverride(e.target.value)}
                    placeholder="Leave empty for auto"
                    className="input !mb-0 text-sm"
                  />
                  <p className="swap-adv-hint">Only if you hit a duplicate-nonce error.</p>
                </div>

                <div className="swap-adv-field">
                  <span className="swap-adv-label">Slippage tolerance</span>
                  <div className="flex flex-wrap items-center gap-2">
                    {[1, 3, 5, 10].map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setSlippagePct(String(s))}
                        className={`swap-chip-btn${String(slippagePct) === String(s) ? ' swap-chip-btn--active' : ''}`}
                      >
                        {s}%
                      </button>
                    ))}
                    <input
                      type="text"
                      inputMode="decimal"
                      value={slippagePct}
                      onChange={(e) => setSlippagePct(e.target.value)}
                      className="input !mb-0 w-20 text-sm"
                      aria-label="Custom slippage percent"
                    />
                  </div>
                  <p className="swap-adv-hint">
                    {orderMode === 'market'
                      ? 'How far past spot you accept so a market order can fill.'
                      : 'Shown for reference; limit orders use your limit price instead of slippage.'}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Token picker modal */}
      {showTokenPicker && (
        <div className="modal-overlay swap-page" style={{ zIndex: 1100 }} onClick={() => setShowTokenPicker(false)}>
          <div className="modal-content max-w-md" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-semibold mb-1 !text-zinc-100">Select token</h2>
            <p className="text-xs text-zinc-500 mb-4 leading-relaxed">
              Shows assets you’ve tracked on Overview (with a fetched balance).
              Warthog pools are always <span className="text-zinc-400">token ↔ WART</span>.
            </p>

            {tokenOptions.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed border-zinc-700 bg-zinc-900/50 text-sm text-zinc-400 mb-4 leading-relaxed">
                No tracked assets yet. On Home, add a token by hash under Your Assets, then come back here.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-64 overflow-y-auto mb-4">
                {tokenOptions.map((t) => (
                  <button
                    key={t.hash}
                    type="button"
                    onClick={() => selectToken(t)}
                    className={`swap-token-row${selectedAsset?.hash === t.hash ? ' swap-token-row--active' : ''}`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <AssetMark hash={t.hash} name={t.symbol} size="sm" rounded="rounded-full" />
                      <div className="min-w-0">
                        <div className="font-semibold text-white truncate">
                          <AssetTitle hash={t.hash} name={t.symbol} />
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500 truncate">{t.hash.slice(0, 12)}…</div>
                      </div>
                    </div>
                    <div className="text-right text-xs tabular-nums text-zinc-400 flex-shrink-0 ml-2">
                      <FormattedNumber value={t.available} variant="balance" className="!text-zinc-400" />
                    </div>
                  </button>
                ))}
              </div>
            )}

            <div className="border-t border-zinc-800 pt-3">
              <label className="block text-xs text-zinc-400 mb-1">Or paste asset hash</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualHashInput}
                  onChange={(e) => setManualHashInput(e.target.value)}
                  placeholder="64 hex characters"
                  className="input !mb-0 flex-1 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    applyManualHash();
                    setShowTokenPicker(false);
                  }}
                  className="swap-chip-btn"
                >
                  Use
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowTokenPicker(false)}
              className="swap-cta-btn !mt-4"
            >
              Close
            </button>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={swapConfirm}
        title="Confirm swap"
        message={`Token: ${selectedAsset?.symbol || '—'}\nAmount: ${payAmount || '—'} ${payingWart ? 'WART' : selectedAsset?.symbol || ''}\nFee: ${txFee} WART\nMode: ${orderMode}`}
        confirmText="Confirm and send"
        cancelText="Cancel"
        confirmVariant="primary"
        onCancel={() => setSwapConfirm(false)}
        onConfirm={() => {
          setSwapConfirm(false);
          void handleSwap();
        }}
      />
    </div>
  );
};

export default DexPage;
