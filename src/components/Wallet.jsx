import React, { useState, useEffect } from 'react';
import { WalletProvider, useWallet } from './WalletContext';
import { ToastProvider, useToast } from './Toast';
import { NumberDisplayProvider } from './NumberDisplayContext.jsx';
import WalletOverview from './WalletOverview';
import SendTransactionPage from './SendTransactionPage';
import TransactionHistoryPage from './TransactionHistoryPage';
import ToolsPage from './ToolsPage';
import NodeSelectionPage from './NodeSelectionPage';
import DeFiTestnetPage from './DeFiTestnetPage';
import AssetPage from './AssetPage';
import DexPage from './DexPage';
import GatedPage from './GatedPage';
import { isDefiNode } from '../utils/presetNodes.js';
import { clearWalletSession } from '../utils/sessionWallet.js';
import WarthogBrandHeader from './WarthogBrandHeader.jsx';
import {
  isWebAuthnAvailable,
  inspectWalletBlob,
  passkeySetupBlock,
} from '../utils/passkeyWallet.js';
import { paintPasskeyWaiting, clearPasskeyWaiting } from '../utils/passkeyUi.js';
import { startMetadataSessionBridge } from '../utils/metadataSessionBridge.js';
import ConfirmDialog from './ConfirmDialog.jsx';

function BunkerIcon({ name }) {
  const props = {
    viewBox: '0 0 24 24',
    className: 'bunker-ico',
    'aria-hidden': true,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinejoin: 'round',
    strokeLinecap: 'round',
  };
  if (name === 'home') {
    return <svg {...props}><path d="M4 11.2 12 4l8 7.2V20a1 1 0 0 1-1 1h-5.2v-5.5h-3.6V21H5a1 1 0 0 1-1-1v-8.8Z" /></svg>;
  }
  if (name === 'trade') {
    return <svg {...props}><path d="M7 7h11M15 4l3 3-3 3M17 17H6M9 20l-3-3 3-3" /></svg>;
  }
  if (name === 'send') {
    return <svg {...props}><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
  }
  if (name === 'history') {
    return <svg {...props}><circle cx="12" cy="12" r="8" /><path d="M12 8v5l3 2" /></svg>;
  }
  return <svg {...props}><circle cx="12" cy="12" r="8" /><path d="M4 12h16M12 4c2.2 2.4 2.2 13.6 0 16M12 4c-2.2 2.4-2.2 13.6 0 16" /></svg>;
}

const WalletContent = () => {
  const {
    currentTab,
    setCurrentTab,
    isLoggedIn,
    wallet,
    setWallet,
    setIsLoggedIn,
    selectedNode,
    setSelectedNode,
    error,
    currentWalletName,
    setCurrentWalletName,
    enablePasskeyOnCurrentWallet,
    lockWallet,
    unlockWallet,
    isSessionLocked,
    isSigningUnlocked,
    clearSigningSession,
    registerAutoLockCallback,
  } = useWallet();

  const toast = useToast();

  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return localStorage.getItem('bunkerRailCollapsed') === '1';
    } catch {
      return false;
    }
  });

  const toggleRail = () => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('bunkerRailCollapsed', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const [showUnlockPrompt, setShowUnlockPrompt] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockPromptError, setUnlockPromptError] = useState(null);
  const [passkeysSupported, setPasskeysSupported] = useState(false);
  const [passkeyBlock, setPasskeyBlock] = useState('');
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [savedAuthInfo, setSavedAuthInfo] = useState({
    hasPasskey: false,
    hasPassword: true,
    require2fa: false,
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const reason = await passkeySetupBlock();
      if (cancelled) return;
      setPasskeyBlock(reason);
      setPasskeysSupported(!reason && isWebAuthnAvailable());
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!currentWalletName || typeof localStorage === 'undefined') {
      setSavedAuthInfo({ hasPasskey: false, hasPassword: true, require2fa: false });
      return;
    }
    const raw = localStorage.getItem(`warthogWallet_${currentWalletName}`);
    const info = inspectWalletBlob(raw);
    setSavedAuthInfo({
      hasPasskey: info.hasPasskey,
      hasPassword: info.hasPassword,
      require2fa: info.require2fa,
    });
  }, [currentWalletName, showUnlockPrompt, isSessionLocked]);

  const [metadataSign, setMetadataSign] = useState(null);

  useEffect(() => startMetadataSessionBridge(), []);

  useEffect(() => {
    const onConfirm = (event) => {
      const { message, done } = event.detail || {};
      if (typeof done !== 'function') return;
      event.detail.taken = true;
      setMetadataSign({
        message: String(message || ''),
        done: (ok) => {
          setMetadataSign(null);
          done(ok);
        },
      });
    };
    window.addEventListener('wart-metadata-confirm', onConfirm);
    return () => window.removeEventListener('wart-metadata-confirm', onConfirm);
  }, []);

  useEffect(() => {
    registerAutoLockCallback?.(({ hasSavedWallet }) => {
      if (hasSavedWallet) {
        toast.info('Wallet auto-locked after inactivity — use Unlock to sign again');
      } else {
        toast.info('Wallet auto-locked after inactivity');
      }
    });
    return () => registerAutoLockCallback?.(null);
  }, [registerAutoLockCallback, toast]);

  // PWA logic (unchanged)
  useEffect(() => {
    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    const handleUpdateAvailable = () => setUpdateAvailable(true);

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('updateavailable', handleUpdateAvailable);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('updateavailable', handleUpdateAvailable);
    };
  }, []);

  const handleInstallClick = () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(() => setDeferredPrompt(null));
    }
  };

  const handleUpdate = () => window.location.reload();

  const handleEnablePasskey = async () => {
    try {
      await paintPasskeyWaiting(setPasskeyBusy);
      const ok = await enablePasskeyOnCurrentWallet({
        preferFingerprint: false,
        require2fa: false,
      });
      if (ok) {
        toast.success('Passkey enabled — next login: Unlock with passkey');
        // refresh badge
        if (currentWalletName && typeof localStorage !== 'undefined') {
          try {
            const raw = localStorage.getItem(`warthogWallet_${currentWalletName}`);
            const info = inspectWalletBlob(raw);
            setSavedAuthInfo({
              hasPasskey: Boolean(info.hasPasskey),
              hasPassword: info.hasPassword !== false,
              require2fa: Boolean(info.require2fa),
            });
          } catch {
            /* ignore */
          }
        }
      } else {
        toast.error('Could not enable passkey — see error above');
      }
    } finally {
      clearPasskeyWaiting(setPasskeyBusy);
    }
  };

  const handleUnlockWallet = async (usePasskey = false) => {
    setUnlockPromptError(null);
    if (savedAuthInfo.require2fa) {
      if (!unlockPassword) {
        setUnlockPromptError('2FA: enter password, then confirm with passkey');
        return;
      }
      try {
        await paintPasskeyWaiting(setPasskeyBusy);
        const ok = await unlockWallet?.(unlockPassword);
        if (ok) {
          toast.success(currentWalletName ? `Unlocked "${currentWalletName}" (2FA)` : 'Wallet unlocked');
          setShowUnlockPrompt(false);
          setUnlockPassword('');
          setUnlockPromptError(null);
        } else {
          setUnlockPromptError('Unlock failed — check password and passkey');
        }
      } finally {
        clearPasskeyWaiting(setPasskeyBusy);
      }
      return;
    }
    if (usePasskey) {
      try {
        await paintPasskeyWaiting(setPasskeyBusy);
        const ok = await unlockWallet?.(null, { usePasskey: true });
        if (ok) {
          toast.success(currentWalletName ? `Unlocked "${currentWalletName}"` : 'Wallet unlocked');
          setShowUnlockPrompt(false);
          setUnlockPassword('');
          setUnlockPromptError(null);
        } else {
          setUnlockPromptError('Passkey unlock failed');
        }
      } finally {
        clearPasskeyWaiting(setPasskeyBusy);
      }
      return;
    }
    if (!unlockPassword) {
      setUnlockPromptError('Password is required to unlock');
      return;
    }
    const ok = await unlockWallet?.(unlockPassword);
    if (ok) {
      toast.success(currentWalletName ? `Unlocked "${currentWalletName}"` : 'Wallet unlocked');
      setShowUnlockPrompt(false);
      setUnlockPassword('');
      setUnlockPromptError(null);
    } else {
      setUnlockPromptError('Unlock failed — check password');
    }
  };

  const handleCancelUnlock = () => {
    setShowUnlockPrompt(false);
    setUnlockPassword('');
    setUnlockPromptError(null);
  };

  const handleLogout = async () => {
    await clearSigningSession?.();
    clearWalletSession();
    setWallet(null);
    setIsLoggedIn(false);
    setCurrentWalletName(null);  // explicitly clear the saved name association
    setCurrentTab('wallet');
    setAccountOpen(false);
    setShowUnlockPrompt(false);
    setUnlockPassword('');
    setUnlockPromptError(null);
  };

  const handleTabChange = (tabKey) => {
    if (!isLoggedIn && tabKey !== 'overview' && tabKey !== 'network' && tabKey !== 'node') {
      setCurrentTab('overview');
      setAccountOpen(false);
      return;
    }
    setCurrentTab(tabKey);
    setAccountOpen(false);
  };

  // Always land guests on overview (guided balance card)
  useEffect(() => {
    if (!isLoggedIn && currentTab !== 'overview' && currentTab !== 'network' && currentTab !== 'node') {
      setCurrentTab('overview');
    }
  }, [isLoggedIn, currentTab, setCurrentTab]);

  const isTestnet = selectedNode && isDefiNode(selectedNode);

  useEffect(() => {
    if (isTestnet) return;
    if (currentTab === 'dex' || currentTab === 'assets') setCurrentTab('overview');
  }, [isTestnet, currentTab, setCurrentTab]);

  useEffect(() => {
    if (!accountOpen) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setAccountOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [accountOpen]);

  const primaryNav = isLoggedIn
    ? [
        { key: 'overview', label: 'Home', icon: 'home' },
        ...(isTestnet ? [{ key: 'dex', label: 'Trade', icon: 'trade' }] : []),
        { key: 'send', label: 'Send', icon: 'send' },
        { key: 'history', label: 'History', icon: 'history' },
      ]
    : [
        { key: 'overview', label: 'Home', icon: 'home' },
        { key: 'network', label: 'Network', icon: 'network' },
      ];

  const accountLinks = isLoggedIn
    ? [
        { key: 'tools', label: 'Tools', hint: 'Passkey, backup, display' },
        { key: 'network', label: 'Network', hint: 'Node connection' },
        ...(isTestnet ? [{ key: 'assets', label: 'Asset catalog', hint: 'Browse and publish' }] : []),
        { key: 'gated', label: 'Gated', hint: 'Token-gated content' },
      ]
    : [
        { key: 'network', label: 'Network', hint: 'Node connection' },
      ];

  const inAccount = currentTab === 'tools'
    || currentTab === 'gated'
    || currentTab === 'assets'
    || (isLoggedIn && (currentTab === 'network' || currentTab === 'node'));

  const overviewProps = {
    passkeyMissing: Boolean(isLoggedIn && isSigningUnlocked && !savedAuthInfo.hasPasskey && !passkeyBlock),
    passkeyNote: isLoggedIn && isSigningUnlocked && !savedAuthInfo.hasPasskey && passkeyBlock
      ? 'Passkey is unavailable on this address. A password still works.'
      : '',
    onManagePasskey: () => {
      setAccountOpen(true);
    },
  };

  const renderTabContent = () => {
    if (!isLoggedIn) {
      switch (currentTab) {
        case 'network':
        case 'node':
          return <NodeSelectionPage onNodeChange={setSelectedNode} />;
        default:
          return <WalletOverview {...overviewProps} />;
      }
    }
    switch (currentTab) {
      case 'overview': return <WalletOverview {...overviewProps} />;
      case 'send': return <SendTransactionPage wallet={wallet} selectedNode={selectedNode} />;
      case 'history': return <TransactionHistoryPage wallet={wallet} selectedNode={selectedNode} />;
      case 'tools': return <ToolsPage selectedNode={selectedNode} wallet={wallet} />;
      case 'gated': return <GatedPage />;
      case 'network':
      case 'node': return <NodeSelectionPage onNodeChange={setSelectedNode} />;
      case 'assets': return <AssetPage selectedNode={selectedNode} />;
      case 'dex': return <DexPage selectedNode={selectedNode} wallet={wallet} />;
      default: return <WalletOverview {...overviewProps} />;
    }
  };

  const renderNav = () => (
    <nav className="bunker-nav" aria-label="Primary">
      {primaryNav.map((item) => {
        const active = currentTab === item.key || (item.key === 'network' && currentTab === 'node');
        return (
          <button
            key={item.key}
            type="button"
            className={`bunker-nav-btn${active ? ' is-active' : ''}`}
            aria-current={active ? 'page' : undefined}
            onClick={() => handleTabChange(item.key)}
          >
            <BunkerIcon name={item.icon} />
            <span className="bunker-nav-btn__label">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );

  const accountStatus = !isLoggedIn
    ? ''
    : isSigningUnlocked
      ? ' is-live'
      : isSessionLocked
        ? ' is-locked'
        : '';

  return (
    <div className="bunker-shell">
      <aside className={`bunker-rail${railCollapsed ? ' is-collapsed' : ''}`}>
        <div className="bunker-rail__head">
          <WarthogBrandHeader />
          <button
            type="button"
            className="bunker-rail__toggle"
            aria-expanded={!railCollapsed}
            aria-label={railCollapsed ? 'Expand panel' : 'Collapse panel'}
            onClick={toggleRail}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={railCollapsed ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'} />
            </svg>
          </button>
        </div>
        {renderNav()}
        <div className="bunker-rail__spacer" />
        <button
          type="button"
          className={`bunker-account-btn${inAccount ? ' is-active' : ''}`}
          onClick={() => setAccountOpen(true)}
        >
          <span className={`bunker-account-btn__dot${accountStatus}`} />
          <span className="bunker-rail__label">Account</span>
        </button>
      </aside>

      <div className="bunker-main container">
        <header className="bunker-topbar">
          <WarthogBrandHeader compact />
          <button
            type="button"
            className={`bunker-account-btn${inAccount ? ' is-active' : ''}`}
            onClick={() => setAccountOpen((open) => !open)}
            aria-expanded={accountOpen}
          >
            <span className={`bunker-account-btn__dot${accountStatus}`} />
            Account
          </button>
        </header>
        <div className="bunker-topnav">
          {renderNav()}
        </div>

      {passkeyBusy && (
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

      {/* Tab Content */}
      {renderTabContent()}

      {error && (
        <div className="mt-6 mx-1 rounded-2xl border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          <span className="font-semibold text-red-400">Error:</span> {error}
        </div>
      )}

      {showUnlockPrompt && currentWalletName && (
        <div className="modal-overlay" style={{ zIndex: 1100 }}>
          <div className="modal-content">
            <h2>Unlock Wallet</h2>
            <p className="text-sm mb-3 text-zinc-300">
              {savedAuthInfo.require2fa
                ? <>2FA: password + passkey for <span className="font-mono text-emerald-400">&quot;{currentWalletName}&quot;</span>.</>
                : <>Restore the private key for <span className="font-mono text-emerald-400">&quot;{currentWalletName}&quot;</span>.</>}
            </p>

            {unlockPromptError && <div className="error"><p>{unlockPromptError}</p></div>}

            {savedAuthInfo.hasPasskey && passkeysSupported && !savedAuthInfo.require2fa && (
              <button
                type="button"
                onClick={() => handleUnlockWallet(true)}
                className="wallet-action-btn w-full !mx-0 !mb-3"
                disabled={passkeyBusy}
              >
                {passkeyBusy ? (
                  <>
                    <span className="btn-inline-spinner" aria-hidden="true" />
                    Waiting for passkey…
                  </>
                ) : (
                  'Unlock with passkey'
                )}
              </button>
            )}

            {(savedAuthInfo.hasPassword || savedAuthInfo.require2fa || !savedAuthInfo.hasPasskey) && (
              <div className="form-group">
                <label>
                  {savedAuthInfo.require2fa
                    ? 'Password (then passkey)'
                    : `Password for "${currentWalletName}"`}
                  :
                </label>
                <input
                  type="password"
                  value={unlockPassword}
                  onChange={(e) => setUnlockPassword(e.target.value)}
                  placeholder="Enter password"
                  className="input"
                  onKeyDown={(e) => { if (e.key === 'Enter') handleUnlockWallet(false); }}
                  autoFocus={!savedAuthInfo.hasPasskey || savedAuthInfo.require2fa}
                />
              </div>
            )}

            <div className="flex gap-2 mt-4">
              <button
                type="button"
                onClick={() => handleUnlockWallet(false)}
                className="wallet-action-btn flex-1 !mx-0 !mb-0"
              >
                {savedAuthInfo.require2fa
                  ? 'Unlock with password + passkey'
                  : 'Unlock with password'}
              </button>
              <button type="button" onClick={handleCancelUnlock} className="compact-btn hover:!text-[#E79300] !mx-0 !my-0 !px-3 !py-1 flex-1">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(metadataSign)}
        title="Sign metadata request?"
        message={
          metadataSign
            ? `The metadata host wants a signature from this wallet.\n\n${metadataSign.message.slice(0, 400)}`
            : ''
        }
        confirmText="Sign"
        cancelText="Decline"
        confirmVariant="primary"
        onConfirm={() => metadataSign?.done(true)}
        onCancel={() => metadataSign?.done(false)}
      />
      </div>

      {accountOpen && (
        <>
          <div className="account-backdrop" onClick={() => setAccountOpen(false)} />
          <aside className="account-sheet" role="dialog" aria-label="Account">
            <div className="account-sheet__head">
              <div>
                <div className="account-sheet__kicker">Account</div>
                <h2 className="account-sheet__title">{isLoggedIn ? (currentWalletName || 'Wallet') : 'Guest'}</h2>
              </div>
              <button type="button" className="account-sheet__close" onClick={() => setAccountOpen(false)}>
                Close
              </button>
            </div>

            {isLoggedIn && (
              <p className="account-note">
                {isSigningUnlocked ? 'Signing is unlocked in this session.' : 'Signing is locked.'}
              </p>
            )}

            <div className="account-links">
              {accountLinks.map((link) => {
                const active = currentTab === link.key || (link.key === 'network' && currentTab === 'node');
                return (
                  <button
                    key={link.key}
                    type="button"
                    className={`account-link${active ? ' is-active' : ''}`}
                    onClick={() => handleTabChange(link.key)}
                  >
                    <span className="account-link__label">{link.label}</span>
                    <span className="account-link__hint">{link.hint}</span>
                  </button>
                );
              })}
            </div>

            {isLoggedIn && isSigningUnlocked && !savedAuthInfo.hasPasskey && (
              passkeyBlock ? (
                <p className="account-note">{passkeyBlock}</p>
              ) : (
                <button type="button" className="btn-primary" disabled={passkeyBusy || !passkeysSupported} onClick={handleEnablePasskey}>
                  {passkeyBusy ? 'Waiting for passkey…' : 'Enable passkey'}
                </button>
              )
            )}
            {isLoggedIn && savedAuthInfo.hasPasskey && (
              <p className="account-note">Passkey is on. Manage 2FA from Tools.</p>
            )}

            <div className="account-actions">
              {isLoggedIn && isSigningUnlocked && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={async () => {
                    await lockWallet?.();
                    toast.success('Wallet locked — signing disabled until you unlock');
                  }}
                >
                  Lock
                </button>
              )}
              {isLoggedIn && isSessionLocked && currentWalletName && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setAccountOpen(false);
                    setShowUnlockPrompt(true);
                  }}
                >
                  Unlock
                </button>
              )}
              {isLoggedIn && (
                <button type="button" className="btn-danger" onClick={handleLogout}>
                  Logout
                </button>
              )}
              {deferredPrompt && (
                <button type="button" className="btn-secondary" onClick={handleInstallClick}>
                  Install app
                </button>
              )}
              {updateAvailable && (
                <button type="button" className="btn-secondary" onClick={handleUpdate}>
                  Update
                </button>
              )}
            </div>

            {!isLoggedIn && (
              <p className="account-note">
                Open a wallet on Home to unlock Send, History, and Trade.
              </p>
            )}
          </aside>
        </>
      )}
    </div>
  );
};

const Wallet = () => {
  return (
    <WalletProvider>
      <NumberDisplayProvider>
        <ToastProvider>
          <WalletContent />
        </ToastProvider>
      </NumberDisplayProvider>
    </WalletProvider>
  );
};

export default Wallet;
