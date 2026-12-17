import React, { useMemo } from 'react';
import { useWallet } from './WalletContext';
import { isDefiNode, resolveSavedNodeUrl } from '../utils/presetNodes.js';

function readStoredIsTestnet() {
  try {
    if (typeof localStorage === 'undefined') return true;
    return isDefiNode(resolveSavedNodeUrl(localStorage.getItem('selectedNode')));
  } catch {
    return true;
  }
}

function BunkerMark() {
  return (
    <svg className="bunker-mark" viewBox="86 98 118 84" aria-hidden="true">
      <polygon fill="currentColor" points="106.2,178.3 119.6,178.4 132.1,162.4 116.9,168.2" />
      <path fill="currentColor" d="M187,143.8l10.7-2.3l3.1-7l-4.2-1l-10.9-7.5l-8.3-13.6l-3.5,1l-3.3-9.8l-8,6.2l1-5.6l-14.5-2.6l4.8,4.1l-17.4-2.1l6.7,4.7l-17.8,0.2l8.2,4.2l-15.6,3.4l8.1,2.1l-9.8,3.1l-0.3,0l-0.2,0.2l-6.9,2.2l2.8,0.6l-6.6,4.5l0,0l-6.6,4.2l-3.1,7l-5.7,2.9l1,2.8l7.4-2l4.2,4.2l0.3,11.8l-11.1,18.8h9.9l14.5-13.7l19-6.7l19.5-9.7l20,4.8l3.9,8l9.8-4.7l-4.8-8.5l-12-8.1l2.3-1.1L187,143.8z M180.1,122.7l1.6,4l-6-2.7L180.1,122.7z" />
      <polygon fill="currentColor" points="153.9,151.4 149.5,154 162.9,160 166.5,166.3 174.8,162.4 171.7,156.4" />
    </svg>
  );
}

/**
 * Brand mark for the wallet chrome.
 * Network state is a status pill: DeFi testnet vs mainnet.
 */
const WarthogBrandHeader = ({ className = '', showTestnet, compact = false }) => {
  const { selectedNode } = useWallet();

  const isOnTestnet = useMemo(() => {
    if (typeof showTestnet === 'boolean') return showTestnet;
    if (selectedNode) return isDefiNode(selectedNode);
    return readStoredIsTestnet();
  }, [showTestnet, selectedNode]);

  return (
    <div className={`bunker-brand ${compact ? 'bunker-brand--compact' : ''} ${className}`}>
      <BunkerMark />
      <div className="bunker-brand__text">
        <div className="bunker-wordmark">Wart Bunker</div>
        <div
          className={`bunker-pill ${isOnTestnet ? 'bunker-pill--testnet' : 'bunker-pill--mainnet'}`}
          title={isOnTestnet ? 'Connected to a Warthog DeFi testnet node' : 'Connected to Warthog mainnet'}
        >
          <span className="bunker-pill__dot" aria-hidden="true" />
          {isOnTestnet ? 'Testnet' : 'Mainnet'}
        </div>
      </div>
    </div>
  );
};

export default WarthogBrandHeader;
