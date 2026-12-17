import React, { useEffect, useMemo, useState } from 'react';
import { useWallet } from './WalletContext';
import { useToast } from './Toast';
import {
  encryptWallet,
  decryptWallet,
  downloadWallet,
  normalizeDecryptedWallet,
} from '../utils/warthogWalletUtils';
import {
  setPasskeyProductName,
  hasPlatformAuthenticator,
  passkeyApiPresent,
  passkeyBlockedReason,
  isPasskeyLoopbackHost,
  inspectWalletBlob,
  authBadgeForBlob,
  tryParseEnvelope,
  serializeEnvelope,
  envelopeWithPassword,
  buildEnvelopeWithPasskey,
  decryptWithPasskey,
  unlockEnvelopeWith2fa,
  passkeyLabel,
} from '../utils/passkeyWallet.js';
import { paintPasskeyWaiting, clearPasskeyWaiting } from '../utils/passkeyUi.js';

setPasskeyProductName('WartBunker');

function listSavedWalletEntries() {
  try {
    if (typeof localStorage === 'undefined') return [];
    return Object.keys(localStorage)
      .filter((key) => key.startsWith('warthogWallet_'))
      .map((key) => {
        const name = key.replace('warthogWallet_', '');
        const raw = localStorage.getItem(key);
        const info = inspectWalletBlob(raw);
        return {
          name,
          authBadge: authBadgeForBlob(raw),
          hasPasskey: info.hasPasskey,
          hasPassword: info.hasPassword,
          require2fa: info.require2fa,
          addressHint: info.addressHint || '',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  } catch {
    return [];
  }
}

function nameFromWalletFile(file) {
  const base = String(file?.name || '')
    .replace(/\.[^.]+$/, '')
    .trim();
  if (!base) return '';
  const stripped = base.replace(/^warthog_wallet[_-]*/i, '').trim();
  return stripped;
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  onKeyDown,
  placeholder,
  autoComplete = 'current-password',
  autoFocus = false,
  disabled = false,
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="bca-field">
      <label htmlFor={id} className="bca-label">{label}</label>
      <div className="bca-password-wrap">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className="input bca-password-input"
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          disabled={disabled}
        />
        <button
          type="button"
          className="bca-password-toggle"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          tabIndex={-1}
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
    </div>
  );
}

/**
 * Guided wallet access — lives inside the Home balance card when logged out.
 * One path at a time; never dumps every method on screen.
 */
const BalanceCardAccess = () => {
  const { setCurrentTab, activateWalletSession } = useWallet();
  const toast = useToast();

  const [savedEntries, setSavedEntries] = useState(() => listSavedWalletEntries());
  const savedWallets = useMemo(() => savedEntries.map((e) => e.name), [savedEntries]);
  const hasSavedWallets = savedEntries.length > 0;
  const refreshSaved = () => setSavedEntries(listSavedWalletEntries());

  // hub | login | create | have | derive | import | load
  const [path, setPath] = useState('hub');
  const [mnemonic, setMnemonic] = useState('');
  const [privateKeyInput, setPrivateKeyInput] = useState('');
  const [wordCount, setWordCount] = useState('12');
  const [pathType, setPathType] = useState('hardened');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [uploadedFile, setUploadedFile] = useState(null);
  const [walletFileDragActive, setWalletFileDragActive] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [walletData, setWalletData] = useState(null);
  /** Guided secure flow: 'save' (name + passkey/password) → 'backup' (seed + confirm written down) */
  const [secureStep, setSecureStep] = useState('save');
  const [consentToClose, setConsentToClose] = useState(false);
  const [error, setError] = useState(null);
  const [walletName, setWalletName] = useState('');
  const [selectedSavedWallet, setSelectedSavedWallet] = useState(() =>
    hasSavedWallets ? savedEntries[0].name : '',
  );
  const [downloadPassword, setDownloadPassword] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  /** True while browser passkey sheet may be opening (show spinner overlay) */
  const [awaitingPasskey, setAwaitingPasskey] = useState(false);
  const [passkeysSupported, setPasskeysSupported] = useState(false);
  const [passkeyBlock, setPasskeyBlock] = useState('');
  const [passkeyLoopback, setPasskeyLoopback] = useState(false);
  const [platformAuthAvailable, setPlatformAuthAvailable] = useState(false);
  /** Device-only biometrics opt-in (default off → password managers OK) */
  const [preferFingerprint, setPreferFingerprint] = useState(false);
  /** Optional 2FA: require password AND passkey */
  const [require2fa, setRequire2fa] = useState(false);
  const [enablePasskeyOnSave, setEnablePasskeyOnSave] = useState(true);
  /** How keys were produced — create shows full seed backup; restore is lighter */
  const [secureOrigin, setSecureOrigin] = useState('create');

  useEffect(() => {
    if (!showModal) return undefined;
    const prevOverflow = document.body.style.overflow;
    const prevTouch = document.body.style.touchAction;
    document.body.style.overflow = 'hidden';
    document.body.style.touchAction = 'none';
    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.touchAction = prevTouch;
    };
  }, [showModal]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const api = passkeyApiPresent();
      if (cancelled) return;
      const loopback = isPasskeyLoopbackHost();
      setPasskeyLoopback(loopback);
      setPasskeyBlock(passkeyBlockedReason());
      setPasskeysSupported(api);
      // Enable passkey is the default whenever this browser can create one.
      setEnablePasskeyOnSave(api);
      if (!api) return;
      const platform = await hasPlatformAuthenticator();
      if (cancelled) return;
      setPlatformAuthAvailable(platform);
      if (loopback && platform) setPreferFingerprint(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedEntry = savedEntries.find((e) => e.name === selectedSavedWallet) || null;
  const selectedHasPasskey = Boolean(selectedEntry?.hasPasskey);
  const selectedHasPassword = selectedEntry ? selectedEntry.hasPassword !== false : true;
  const selectedRequire2fa = Boolean(selectedEntry?.require2fa);
  const fpLabel = passkeyLabel(platformAuthAvailable);

  const goPath = (next) => {
    setPath(next);
    setError(null);
    setPassword('');
    setConfirmPassword('');
    setMnemonic('');
    setPrivateKeyInput('');
    setUploadedFile(null);
    if (next === 'login' || next === 'hub') refreshSaved();
    if (next === 'login' && savedEntries.length > 0 && !selectedSavedWallet) {
      setSelectedSavedWallet(savedEntries[0].name);
    }
  };

  const finishSession = async (wallet, name = null) => {
    const normalized = await normalizeDecryptedWallet(wallet);
    await activateWalletSession(normalized, name);
    setCurrentTab('overview');
  };

  const handleLogin = async () => {
    if (!selectedSavedWallet) {
      setError('Select a wallet');
      return;
    }
    const encrypted = localStorage.getItem(`warthogWallet_${selectedSavedWallet}`);
    if (!encrypted) {
      setError('Selected wallet not found in this browser');
      return;
    }
    const info = inspectWalletBlob(encrypted);

    if (info.require2fa) {
      if (!password) {
        setError('2FA wallet: enter password, then confirm with passkey');
        return;
      }
      setError(null);
      try {
        await paintPasskeyWaiting(setAwaitingPasskey, setIsBusy);
        const decrypted = await unlockEnvelopeWith2fa(info.envelope, password, decryptWallet);
        await finishSession(decrypted, selectedSavedWallet);
        toast.success(`Welcome back, ${selectedSavedWallet} (2FA)`);
      } catch (err) {
        const msg = err?.message || 'Unknown error';
        setError(msg === 'Invalid password' ? 'Invalid password — try again' : `Login failed: ${msg}`);
      } finally {
        clearPasskeyWaiting(setAwaitingPasskey, setIsBusy);
      }
      return;
    }

    if (!password) {
      setError('Enter password, or use passkey unlock');
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      const decrypted = decryptWallet(encrypted, password);
      await finishSession(decrypted, selectedSavedWallet);
      toast.success(`Welcome back, ${selectedSavedWallet}`);
    } catch (err) {
      const msg = err?.message || 'Unknown error';
      setError(msg === 'Invalid password' ? 'Invalid password — try again' : `Login failed: ${msg}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleLoginPasskey = async () => {
    if (!selectedSavedWallet) {
      setError('Select a wallet');
      return;
    }
    const encrypted = localStorage.getItem(`warthogWallet_${selectedSavedWallet}`);
    if (!encrypted) {
      setError('Selected wallet not found in this browser');
      return;
    }
    const info = inspectWalletBlob(encrypted);
    if (!info.hasPasskey || !info.envelope?.passkey) {
      setError('This wallet has no passkey unlock — use password, or enable passkey after unlock');
      return;
    }
    if (info.require2fa) {
      setError('This wallet requires password + passkey. Enter password, then tap Unlock (2FA).');
      return;
    }
    setError(null);
    try {
      await paintPasskeyWaiting(setAwaitingPasskey, setIsBusy);
      const decrypted = await decryptWithPasskey(info.envelope.passkey);
      await finishSession(decrypted, selectedSavedWallet);
      toast.success(`Welcome back, ${selectedSavedWallet}`);
    } catch (err) {
      setError(err?.message || 'Passkey unlock failed');
    } finally {
      clearPasskeyWaiting(setAwaitingPasskey, setIsBusy);
    }
  };

  const saveWalletBlob = async (data, name, {
    password: pwd,
    withPasskey,
    twoFactor,
    preferFp = preferFingerprint,
  } = {}) => {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('Wallet name is required');
    const existing = localStorage.getItem(`warthogWallet_${trimmed}`);
    const prevEnv = tryParseEnvelope(existing);

    let passwordCipher = null;
    if (pwd) {
      passwordCipher = encryptWallet(data, pwd);
    } else if (prevEnv?.password) {
      passwordCipher = prevEnv.password;
    } else if (existing && !prevEnv) {
      // legacy / v2 password-only blob
      passwordCipher = existing;
    }

    if (withPasskey) {
      const { envelope, mode } = await buildEnvelopeWithPasskey(data, {
        displayName: trimmed,
        existingPasswordCipher: passwordCipher,
        previousEnvelope: prevEnv,
        require2fa: Boolean(twoFactor) && Boolean(passwordCipher || pwd),
        preferFingerprint: preferFp,
      });
      // If 2FA requested but password was only just set in this call:
      if (twoFactor && pwd) {
        envelope.password = encryptWallet(data, pwd);
        envelope.require2fa = true;
      }
      localStorage.setItem(`warthogWallet_${trimmed}`, serializeEnvelope(envelope));
      return { mode, require2fa: Boolean(envelope.require2fa) };
    }

    if (!pwd && !passwordCipher) {
      throw new Error('Password or passkey required to save');
    }
    if (pwd) {
      const cipher = encryptWallet(data, pwd);
      if (prevEnv?.passkey) {
        const next = envelopeWithPassword(data, cipher, prevEnv, {
          require2fa: Boolean(twoFactor),
        });
        localStorage.setItem(`warthogWallet_${trimmed}`, serializeEnvelope(next));
      } else {
        localStorage.setItem(`warthogWallet_${trimmed}`, cipher);
      }
      return { mode: null, require2fa: false };
    }
    throw new Error('Nothing to save');
  };

  const handleLoadFile = async () => {
    if (!uploadedFile || !password) {
      setError('Choose a file and enter its password');
      return;
    }
    setIsBusy(true);
    setError(null);
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const decrypted = decryptWallet(e.target.result, password);
        const normalized = await normalizeDecryptedWallet(decrypted);
        const suggested = nameFromWalletFile(uploadedFile);
        resetSecureFormFields();
        if (suggested) setWalletName(suggested);
        openSecureWizard(normalized, 'restore');
      } catch (err) {
        setError('Failed to load wallet: ' + err.message);
      } finally {
        setIsBusy(false);
      }
    };
    reader.onerror = () => {
      setError('Could not read the wallet file');
      setIsBusy(false);
    };
    reader.readAsText(uploadedFile);
  };

  const resetSecureFormFields = ({ keepName = false } = {}) => {
    setConsentToClose(false);
    setSecureStep('save');
    if (!keepName) setWalletName('');
    setPassword('');
    setConfirmPassword('');
    setDownloadPassword('');
    setRequire2fa(false);
    setEnablePasskeyOnSave(passkeysSupported);
    setPreferFingerprint(passkeyLoopback);
  };

  const openSecureWizard = (wallet, origin = 'create') => {
    setWalletData(wallet);
    setSecureOrigin(origin);
    setSecureStep('save');
    setConsentToClose(false);
    setShowModal(true);
    setError(null);
  };

  const handleGenerateOrRecover = async (action) => {
    setIsBusy(true);
    setError(null);
    try {
      if (action === 'create') {
        const name = String(walletName || '').trim();
        if (!name) {
          setError('Enter a wallet name first (e.g. main)');
          return;
        }
      }
      const { generateWallet, deriveWallet, importFromPrivateKey } = await import('../utils/warthogWallet.js');
      let wallet;
      let origin = 'create';
      if (action === 'create') {
        wallet = await generateWallet(wordCount, pathType);
        origin = 'create';
      } else if (action === 'derive') {
        if (!mnemonic.trim()) {
          setError('Enter your seed phrase');
          return;
        }
        wallet = await deriveWallet(mnemonic.trim(), wordCount, pathType);
        origin = 'restore';
      } else if (action === 'import') {
        if (!privateKeyInput) {
          setError('Enter a private key');
          return;
        }
        wallet = await importFromPrivateKey(privateKeyInput);
        origin = 'restore';
      }
      if (wallet) {
        // Passkey is registered only once in the save step — never before seed backup
        resetSecureFormFields({ keepName: action === 'create' && Boolean(walletName.trim()) });
        openSecureWizard(wallet, origin);
      }
    } catch (err) {
      setError(err.message || 'Something went wrong');
    } finally {
      setIsBusy(false);
    }
  };

  /** Single save path: name + optional passkey (one browser prompt) + open session */
  const handleSaveAndOpen = async () => {
    if (!consentToClose) {
      setError('Confirm you have written down your seed phrase before closing');
      setSecureStep('backup');
      return;
    }
    const name = String(walletName || '').trim();
    if (!name) {
      setError('Enter a wallet name to save for next login');
      setSecureStep('save');
      return;
    }
    const wantPasskey = enablePasskeyOnSave && passkeysSupported;
    const wantPassword = Boolean(password);
    if (!wantPasskey && !wantPassword) {
      setError('Enable passkey and/or set a password so you can unlock next time');
      setSecureStep('save');
      return;
    }
    if (wantPassword && password !== confirmPassword) {
      setError('Passwords do not match');
      setSecureStep('save');
      return;
    }
    if (require2fa && (!wantPassword || !wantPasskey)) {
      setError('2FA needs both a password and passkey');
      setSecureStep('save');
      return;
    }
    setError(null);
    try {
      if (wantPasskey) {
        await paintPasskeyWaiting(setAwaitingPasskey, setIsBusy);
      } else {
        await paintPasskeyWaiting(setIsBusy);
      }
      const result = await saveWalletBlob(walletData, name, {
        password: wantPassword ? password : null,
        withPasskey: wantPasskey,
        twoFactor: require2fa,
        preferFp: preferFingerprint,
      });
      await finishSession(walletData, name);
      setShowModal(false);
      refreshSaved();
      if (result.require2fa) {
        toast.success(`Saved “${name}” · password + passkey (2FA)`);
      } else if (wantPasskey && wantPassword) {
        toast.success(`Saved “${name}” · passkey or password`);
      } else if (wantPasskey) {
        toast.success(`Saved “${name}” · passkey unlock`);
      } else {
        toast.success(`Saved “${name}” with password`);
      }
    } catch (err) {
      const msg = err?.message || String(err);
      setError(
        /cancel|not allowed|abort/i.test(msg)
          ? 'Passkey cancelled — try Save & open again, or turn off passkey and use a password.'
          : `Failed to save: ${msg}`,
      );
    } finally {
      clearPasskeyWaiting(setAwaitingPasskey, setIsBusy);
    }
  };

  const handleDownloadWalletFile = () => {
    if (!downloadPassword) {
      setError('Enter a password to encrypt the file');
      return;
    }
    try {
      downloadWallet(walletData, downloadPassword);
      setError(null);
      toast.success('Encrypted wallet file downloaded');
    } catch (err) {
      setError('Failed to download: ' + err.message);
    }
  };

  /** Open session without browser save (no second name/passkey modal) */
  const handleOpenWithoutSaving = async () => {
    if (!consentToClose) {
      setError('Confirm you have written down your seed phrase before closing');
      setSecureStep('backup');
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      await finishSession(walletData, null);
      setShowModal(false);
      toast.success('Wallet open for this session — not saved for next login');
    } catch (err) {
      setError('Failed to open wallet: ' + err.message);
    } finally {
      setIsBusy(false);
    }
  };

  const copyToClipboard = (text, label = 'Copied') => {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => toast.success(label)).catch(() => toast.error('Failed to copy'));
  };

  const acceptWalletFile = (file) => {
    if (!file) return;
    setUploadedFile(file);
    setError(null);
  };

  const passwordsMatch = !confirmPassword || password === confirmPassword;
  const canSaveAndOpen =
    consentToClose
    && String(walletName || '').trim()
    && (
      (enablePasskeyOnSave && passkeysSupported)
      || (password && password === confirmPassword)
    )
    && !(require2fa && !(password && (enablePasskeyOnSave && passkeysSupported)))
    && passwordsMatch
    && !isBusy;

  const pathTitle = {
    hub: hasSavedWallets ? 'Welcome back' : 'Get started',
    login: 'Unlock wallet',
    create: 'Create wallet',
    have: 'Restore wallet',
    derive: 'Seed phrase',
    import: 'Private key',
    load: 'Wallet file',
  }[path] || 'Wallet';

  const pathHint = {
    hub: hasSavedWallets
      ? (passkeyBlock
        ? 'Unlock with a password. Passkeys are not available on this address.'
        : 'Unlock with a passkey or a password.')
      : (passkeyBlock
        ? 'Create a wallet and set a password. Passkeys are not available on this address.'
        : 'Create a wallet, then choose a passkey or a password.'),
    login: selectedRequire2fa
      ? '2FA: enter password, then confirm with passkey.'
      : selectedHasPasskey
        ? 'Tap Unlock with passkey, or use password if you set one.'
        : 'Choose a saved wallet and enter its password. You can add a passkey after unlock.',
    create: 'Name the wallet first. Then unlock options, then write down your seed.',
    have: 'How do you want to restore access?',
    derive: 'Enter the 12 or 24 word phrase for this wallet.',
    import: 'Paste the 64-character private key.',
    load: 'Open an encrypted warthog_wallet.txt file, then name it to save in this browser.',
  }[path] || '';

  const showBack = path !== 'hub';
  const backTarget = ['derive', 'import', 'load'].includes(path) ? 'have' : 'hub';

  return (
    <>
      <div className="bca">
        <div className="bca-head">
          {showBack ? (
            <button type="button" className="bca-back" onClick={() => goPath(backTarget)} disabled={isBusy}>
              ← Back
            </button>
          ) : (
            <span className="bca-kicker">No wallet open</span>
          )}
          <h3 className="bca-title">{pathTitle}</h3>
          <p className="bca-hint">{pathHint}</p>
        </div>

        {/* ── Hub: only primary choices ── */}
        {path === 'hub' && (
          <div className="bca-paths">
            {hasSavedWallets && (
              <button type="button" className="bca-path bca-path--primary" onClick={() => goPath('login')}>
                <span className="bca-path__label">Unlock saved wallet</span>
                <span className="bca-path__meta">
                  {savedEntries.length} in this browser
                  {savedEntries.some((e) => e.hasPasskey) ? ' · passkey ready' : ''}
                </span>
              </button>
            )}
            <button
              type="button"
              className={`bca-path${hasSavedWallets ? '' : ' bca-path--primary'}`}
              onClick={() => goPath('create')}
            >
              <span className="bca-path__label">Create new wallet</span>
              <span className="bca-path__meta">
                Name → unlock options → seed
              </span>
            </button>
            <button type="button" className="bca-path" onClick={() => goPath('have')}>
              <span className="bca-path__label">
                {hasSavedWallets ? 'Other restore options' : 'I already have a wallet'}
              </span>
              <span className="bca-path__meta">Seed, key, or file</span>
            </button>
          </div>
        )}

        {/* ── Have a wallet: next step only ── */}
        {path === 'have' && (
          <div className="bca-paths">
            {hasSavedWallets && (
              <button type="button" className="bca-path" onClick={() => goPath('login')}>
                <span className="bca-path__label">Saved in this browser</span>
                <span className="bca-path__meta">{savedWallets.length} wallet{savedWallets.length === 1 ? '' : 's'}</span>
              </button>
            )}
            <button type="button" className="bca-path" onClick={() => goPath('derive')}>
              <span className="bca-path__label">Seed phrase</span>
              <span className="bca-path__meta">12 or 24 words</span>
            </button>
            <button type="button" className="bca-path" onClick={() => goPath('import')}>
              <span className="bca-path__label">Private key</span>
              <span className="bca-path__meta">64-character hex</span>
            </button>
            <button type="button" className="bca-path" onClick={() => goPath('load')}>
              <span className="bca-path__label">Encrypted file</span>
              <span className="bca-path__meta">warthog_wallet.txt</span>
            </button>
          </div>
        )}

        {/* ── Login ── */}
        {path === 'login' && (
          <div className="bca-form">
            <div className="bca-field">
              <span className="bca-label">Wallet</span>
              <div className="bca-paths" role="listbox" aria-label="Saved wallets">
                {savedEntries.map((entry) => {
                  const selected = selectedSavedWallet === entry.name;
                  return (
                    <button
                      key={entry.name}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`bca-path${selected ? ' bca-path--primary' : ''}`}
                      onClick={() => { setSelectedSavedWallet(entry.name); setError(null); }}
                      disabled={isBusy}
                    >
                      <span className="bca-path__label font-mono">{entry.name}</span>
                      <span className="bca-path__meta">
                        {entry.authBadge}
                        {entry.addressHint ? ` · ${entry.addressHint}` : ''}
                        {selected ? ' · selected' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedRequire2fa ? (
              <>
                <p className="bca-hint" style={{ margin: 0 }}>
                  2FA is on: password <strong>and</strong> {fpLabel.toLowerCase()}.
                </p>
                <PasswordField
                  id="bca-login-pw"
                  label="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleLogin()}
                  placeholder="Wallet password"
                  autoFocus
                  disabled={isBusy}
                />
                <button
                  type="button"
                  className="wallet-action-btn bca-cta"
                  disabled={isBusy || !password || !selectedSavedWallet || !passkeysSupported}
                  onClick={handleLogin}
                >
                  {isBusy ? (
                    <>
                      <span className="btn-inline-spinner" aria-hidden="true" />
                      Waiting for passkey…
                    </>
                  ) : (
                    'Unlock with password + passkey'
                  )}
                </button>
              </>
            ) : (
              <>
                {selectedHasPasskey && passkeysSupported && (
                  <button
                    type="button"
                    className="wallet-action-btn bca-cta"
                    disabled={isBusy || !selectedSavedWallet}
                    onClick={handleLoginPasskey}
                  >
                    {isBusy ? (
                      <>
                        <span className="btn-inline-spinner" aria-hidden="true" />
                        Waiting for passkey…
                      </>
                    ) : (
                      'Unlock with passkey'
                    )}
                  </button>
                )}
                {selectedHasPassword && (
                  <>
                    {selectedHasPasskey && (
                      <p className="bca-hint" style={{ margin: '0.35rem 0 0' }}>Or use password</p>
                    )}
                    <PasswordField
                      id="bca-login-pw"
                      label="Password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleLogin()}
                      placeholder="Wallet password"
                      autoFocus={!selectedHasPasskey}
                      disabled={isBusy}
                    />
                    <button
                      type="button"
                      className="wallet-action-btn bca-cta"
                      disabled={isBusy || !password || !selectedSavedWallet}
                      onClick={handleLogin}
                    >
                      {isBusy ? 'Unlocking…' : 'Unlock with password'}
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {/* ── Create: name first, then guided seed + passkey (one flow) ── */}
        {path === 'create' && (
          <div className="bca-form">
            <p className="bca-hint" style={{ margin: 0 }}>
              Step 1 of 3 — pick a name. Next: passkey/password, then write down your seed.
            </p>
            <div className="bca-field">
              <label className="bca-label" htmlFor="bca-wname-create">Wallet name</label>
              <input
                id="bca-wname-create"
                type="text"
                className="input"
                value={walletName}
                onChange={(e) => setWalletName(e.target.value)}
                placeholder="e.g. main"
                disabled={isBusy}
                autoComplete="off"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && walletName.trim()) handleGenerateOrRecover('create');
                }}
              />
            </div>
            <div className="bca-field">
              <label className="bca-label" htmlFor="bca-words">Word count</label>
              <select id="bca-words" className="input" value={wordCount} onChange={(e) => setWordCount(e.target.value)} disabled={isBusy}>
                <option value="12">12 words</option>
                <option value="24">24 words</option>
              </select>
            </div>
            <div className="bca-field">
              <label className="bca-label" htmlFor="bca-path">Path</label>
              <select id="bca-path" className="input" value={pathType} onChange={(e) => setPathType(e.target.value)} disabled={isBusy}>
                <option value="hardened">Hardened BIP44</option>
                <option value="legacy">Legacy</option>
              </select>
            </div>
            <button
              type="button"
              className="wallet-action-btn bca-cta"
              disabled={isBusy || !walletName.trim()}
              onClick={() => handleGenerateOrRecover('create')}
            >
              {isBusy ? 'Generating…' : 'Continue — unlock options'}
            </button>
          </div>
        )}

        {/* ── Derive ── */}
        {path === 'derive' && (
          <div className="bca-form">
            <div className="bca-field">
              <label className="bca-label" htmlFor="bca-seed">Seed phrase</label>
              <textarea
                id="bca-seed"
                className="input bca-seed"
                rows={3}
                value={mnemonic}
                onChange={(e) => setMnemonic(e.target.value)}
                placeholder="12 or 24 words"
                disabled={isBusy}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <div className="bca-field">
              <label className="bca-label" htmlFor="bca-dwords">Words</label>
              <select id="bca-dwords" className="input" value={wordCount} onChange={(e) => setWordCount(e.target.value)} disabled={isBusy}>
                <option value="12">12</option>
                <option value="24">24</option>
              </select>
            </div>
            <div className="bca-field">
              <label className="bca-label" htmlFor="bca-dpath">Path</label>
              <select id="bca-dpath" className="input" value={pathType} onChange={(e) => setPathType(e.target.value)} disabled={isBusy}>
                <option value="hardened">BIP44</option>
                <option value="legacy">Legacy</option>
              </select>
            </div>
            <button
              type="button"
              className="wallet-action-btn bca-cta"
              disabled={isBusy || !mnemonic.trim()}
              onClick={() => handleGenerateOrRecover('derive')}
            >
              {isBusy ? 'Working…' : 'Recover wallet'}
            </button>
          </div>
        )}

        {/* ── Import ── */}
        {path === 'import' && (
          <div className="bca-form">
            <div className="bca-field">
              <label className="bca-label" htmlFor="bca-pk">Private key</label>
              <input
                id="bca-pk"
                type="text"
                className="input font-mono text-sm"
                value={privateKeyInput}
                onChange={(e) => setPrivateKeyInput(e.target.value.trim())}
                onKeyDown={(e) => e.key === 'Enter' && handleGenerateOrRecover('import')}
                placeholder="64-character hex"
                disabled={isBusy}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <button
              type="button"
              className="wallet-action-btn bca-cta"
              disabled={isBusy || !privateKeyInput}
              onClick={() => handleGenerateOrRecover('import')}
            >
              {isBusy ? 'Working…' : 'Import wallet'}
            </button>
          </div>
        )}

        {/* ── Load file ── */}
        {path === 'load' && (
          <div className="bca-form">
            <div className="bca-field">
              <span className="bca-label">Wallet file</span>
              <div
                className={`bca-dropzone${walletFileDragActive ? ' bca-dropzone--active' : ''}${
                  uploadedFile ? ' bca-dropzone--ready' : ''
                }`}
                onDragEnter={(e) => { e.preventDefault(); setWalletFileDragActive(true); }}
                onDragOver={(e) => { e.preventDefault(); setWalletFileDragActive(true); }}
                onDragLeave={(e) => { e.preventDefault(); setWalletFileDragActive(false); }}
                onDrop={(e) => {
                  e.preventDefault();
                  setWalletFileDragActive(false);
                  acceptWalletFile(e.dataTransfer.files?.[0] ?? null);
                }}
              >
                <input
                  id="bca-file"
                  type="file"
                  accept=".txt,text/plain"
                  className="sr-only"
                  disabled={isBusy}
                  onChange={(e) => {
                    acceptWalletFile(e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
                {uploadedFile ? (
                  <div className="space-y-2">
                    <p className="text-sm text-[#FDB913] font-medium break-all">{uploadedFile.name}</p>
                    <label
                      htmlFor="bca-file"
                      className="compact-btn hover:!text-[#E79300] !mx-0 !my-0 !px-3 !py-1 cursor-pointer inline-block"
                    >
                      Choose a different file
                    </label>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-sm text-zinc-300">Drag your encrypted wallet file here</p>
                    <p className="text-[11px] text-zinc-500">or</p>
                    <label
                      htmlFor="bca-file"
                      className="compact-btn hover:!text-[#E79300] !mx-0 !my-0 !px-3 !py-1 cursor-pointer inline-block"
                    >
                      Browse for file
                    </label>
                  </div>
                )}
              </div>
            </div>
            <PasswordField
              id="bca-file-pw"
              label="File password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleLoadFile()}
              placeholder="Encryption password"
              disabled={isBusy}
            />
            <button
              type="button"
              className="wallet-action-btn bca-cta"
              disabled={isBusy || !password || !uploadedFile}
              onClick={handleLoadFile}
            >
              {isBusy ? 'Unlocking…' : 'Open file'}
            </button>
          </div>
        )}

        {error && !showModal && (
          <div className="bca-error" role="alert">{error}</div>
        )}
      </div>

      {awaitingPasskey && (
        <div className="passkey-wait-overlay" role="status" aria-live="polite" aria-busy="true">
          <div className="passkey-wait-card">
            <div className="passkey-spinner" aria-hidden="true" />
            <p className="passkey-wait-title">Waiting for passkey…</p>
            <p className="passkey-wait-hint">
              Complete the browser or device prompt (PIN, biometrics, or password manager). This can take a moment.
            </p>
          </div>
        </div>
      )}

      {showModal && walletData && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="bca-wallet-info-title">
          <div className="modal-content wallet-info-modal">
            <div className="wallet-info-modal__header">
              <h2 id="bca-wallet-info-title" className="!mb-0">
                {secureStep === 'save' ? 'Name & unlock options' : 'Write down your seed phrase'}
              </h2>
              <p className="text-xs text-zinc-500 mt-1 mb-0">
                {secureStep === 'save'
                  ? 'Step 2 of 3 · set name, passkey, and optional password first'
                  : 'Step 3 of 3 · write the seed offline, then confirm before closing'}
              </p>
              <div className="secure-step-dots" aria-hidden="true">
                <span className="secure-step-dot is-done" title="Name" />
                <span className={`secure-step-dot${secureStep === 'save' ? ' is-active' : ' is-done'}`} title="Unlock options" />
                <span className={`secure-step-dot${secureStep === 'backup' ? ' is-active' : ''}`} title="Seed phrase" />
              </div>
            </div>

            <div className="wallet-info-modal__scroll">
              {secureStep === 'save' && (
                <div className="login-modal-step">
                  <div className="login-modal-step__badge">2</div>
                  <div className="login-modal-step__body">
                    <div className="login-modal-step__title">Name, passkey &amp; password</div>
                    <p className="bca-hint" style={{ marginTop: 0 }}>
                      Choose how you’ll unlock next time. A passkey, when this address allows it,
                      is registered once after you write down the seed.
                    </p>
                    <div className="bca-field mb-3">
                      <label className="bca-label" htmlFor="bca-wname">Wallet name</label>
                      <input
                        id="bca-wname"
                        type="text"
                        className="input"
                        value={walletName}
                        onChange={(e) => setWalletName(e.target.value)}
                        placeholder="e.g. main"
                        autoComplete="off"
                        autoFocus={!walletName}
                      />
                    </div>
                    {passkeysSupported ? (
                      <>
                        <label className="login-checkbox-label mb-2">
                          <input
                            type="checkbox"
                            checked={enablePasskeyOnSave}
                            onChange={(e) => setEnablePasskeyOnSave(e.target.checked)}
                          />
                          Enable passkey unlock
                        </label>
                        {passkeyBlock ? (
                          <p className="bca-hint mb-2">{passkeyBlock}</p>
                        ) : null}
                        {enablePasskeyOnSave && passkeyLoopback && platformAuthAvailable && (
                          <p className="bca-hint mb-2">
                            This address uses the device authenticator. Password managers reject http://localhost.
                          </p>
                        )}
                        {enablePasskeyOnSave && !passkeyLoopback && (
                          <label className="login-checkbox-label mb-2">
                            <input
                              type="checkbox"
                              checked={preferFingerprint}
                              onChange={(e) => setPreferFingerprint(e.target.checked)}
                              disabled={!platformAuthAvailable}
                            />
                            Device authenticator only
                          </label>
                        )}
                        <label className="login-checkbox-label mb-2">
                          <input
                            type="checkbox"
                            checked={require2fa}
                            onChange={(e) => {
                              setRequire2fa(e.target.checked);
                              if (e.target.checked) setEnablePasskeyOnSave(true);
                            }}
                          />
                          Optional 2FA: require password + passkey together
                        </label>
                      </>
                    ) : null}
                    <PasswordField
                      id="bca-save-pw"
                      label={
                        require2fa
                          ? 'Password (required for 2FA)'
                          : enablePasskeyOnSave && passkeysSupported
                            ? 'Password (optional if passkey is on)'
                            : 'Password'
                      }
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Strong password"
                      autoComplete="new-password"
                    />
                    <PasswordField
                      id="bca-save-pw2"
                      label="Confirm password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      autoComplete="new-password"
                    />
                    {!passwordsMatch && (
                      <p className="text-xs text-red-400 -mt-1 mb-2">Passwords do not match</p>
                    )}
                    <div className="border-t border-zinc-800 pt-3 mt-2">
                      <label className="bca-label">Optional: download encrypted file</label>
                      <input
                        type="password"
                        className="input mb-2"
                        value={downloadPassword}
                        onChange={(e) => setDownloadPassword(e.target.value)}
                        placeholder="Password for the file"
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        onClick={handleDownloadWalletFile}
                        disabled={!downloadPassword || isBusy}
                        className="compact-btn hover:!text-[#E79300] disabled:opacity-40 !mx-0 !my-0 !px-3 !py-1 !w-full"
                      >
                        Download warthog_wallet.txt
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {secureStep === 'backup' && (
                <div className="login-modal-step">
                  <div className="login-modal-step__badge">3</div>
                  <div className="login-modal-step__body">
                    <div className="login-modal-step__title">Write down your seed phrase</div>
                    <p className="bca-hint mb-3">
                      Write the seed on paper and keep it offline. Anyone with these words can move the funds.
                    </p>
                    {walletName && (
                      <p className="text-xs text-zinc-400 mb-2">
                        Wallet name: <span className="font-mono text-emerald-400">{walletName}</span>
                      </p>
                    )}
                    {walletData.mnemonic && (
                      <div className="result wallet-info-secret min-w-0">
                        <div className="mb-1">
                          <span className="text-xs font-medium text-amber-400">SEED PHRASE</span>
                        </div>
                        <pre className="select-text whitespace-pre-wrap break-words [overflow-wrap:anywhere] max-w-full">{walletData.mnemonic}</pre>
                      </div>
                    )}
                    <div className="result wallet-info-secret min-w-0">
                      <div className="mb-1">
                        <span className="text-xs font-medium text-red-400">PRIVATE KEY</span>
                      </div>
                      <pre className="select-text whitespace-pre-wrap break-all [overflow-wrap:anywhere] max-w-full">{walletData.privateKey}</pre>
                    </div>
                    <div className="result wallet-info-secret min-w-0">
                      <div className="mb-1">
                        <span className="text-xs font-medium text-zinc-400">Public Key</span>
                      </div>
                      <pre className="select-text text-xs whitespace-pre-wrap break-all [overflow-wrap:anywhere] max-w-full">{walletData.publicKey}</pre>
                    </div>
                    <div className="result wallet-info-secret min-w-0 !mb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                        <span className="text-xs font-medium text-emerald-400">Address</span>
                        <button type="button" onClick={() => copyToClipboard(walletData.address, 'Address copied')} className="compact-btn hover:!text-[#E79300] !mx-0 !my-0 !mt-0 !px-3 !py-1">COPY</button>
                      </div>
                      <pre onClick={() => copyToClipboard(walletData.address, 'Address copied')} className="cursor-pointer select-all font-mono text-sm whitespace-pre-wrap break-all [overflow-wrap:anywhere] max-w-full">{walletData.address}</pre>
                    </div>
                  </div>
                </div>
              )}

              {error && showModal && (
                <div className="bca-error" role="alert">{error}</div>
              )}
            </div>

            <div className="wallet-info-modal__actions">
              {secureStep === 'save' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const name = String(walletName || '').trim();
                      if (!name) {
                        setError('Enter a wallet name first');
                        return;
                      }
                      const wantPasskey = enablePasskeyOnSave && passkeysSupported;
                      const wantPassword = Boolean(password);
                      if (!wantPasskey && !wantPassword) {
                        setError('Enable passkey and/or set a password for next login');
                        return;
                      }
                      if (wantPassword && password !== confirmPassword) {
                        setError('Passwords do not match');
                        return;
                      }
                      if (require2fa && (!wantPassword || !wantPasskey)) {
                        setError('2FA needs both a password and passkey');
                        return;
                      }
                      setError(null);
                      setSecureStep('backup');
                    }}
                    disabled={isBusy || !String(walletName || '').trim()}
                    className="wallet-action-btn w-full !mx-0 !mb-2 disabled:opacity-40"
                  >
                    Continue — write down seed phrase
                  </button>
                  <button
                    type="button"
                    onClick={() => { setShowModal(false); setError(null); }}
                    className="compact-btn hover:!text-[#E79300] !mx-0 !my-0 !px-3 !py-1 !w-full"
                    disabled={isBusy}
                  >
                    Cancel
                  </button>
                </>
              )}
              {secureStep === 'backup' && (
                <>
                  <label className="flex items-start gap-2 text-sm text-zinc-300 mb-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={consentToClose}
                      onChange={(e) => setConsentToClose(e.target.checked)}
                      className="mt-0.5 flex-shrink-0"
                    />
                    <span>
                      I confirm I have written down my seed phrase before closing
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={handleSaveAndOpen}
                    disabled={!canSaveAndOpen}
                    className="wallet-action-btn w-full !mx-0 !mb-2 disabled:opacity-40 !min-h-[2.75rem] !font-bold"
                  >
                    {isBusy ? (
                      <>
                        <span className="btn-inline-spinner" aria-hidden="true" />
                        {enablePasskeyOnSave && passkeysSupported ? 'Waiting for passkey…' : 'Saving…'}
                      </>
                    ) : enablePasskeyOnSave && passkeysSupported ? (
                      'Save & open (register passkey once)'
                    ) : (
                      'Save & open wallet'
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenWithoutSaving}
                    disabled={!consentToClose || isBusy}
                    className="compact-btn hover:!text-[#E79300] disabled:opacity-40 !mx-0 !my-0 !mb-2 !px-3 !py-1.5 !w-full"
                  >
                    Open without saving
                  </button>
                  <button
                    type="button"
                    onClick={() => { setSecureStep('save'); setError(null); }}
                    className="compact-btn hover:!text-[#E79300] !mx-0 !my-0 !px-3 !py-1 !w-full"
                    disabled={isBusy}
                  >
                    ← Back to unlock options
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default BalanceCardAccess;
