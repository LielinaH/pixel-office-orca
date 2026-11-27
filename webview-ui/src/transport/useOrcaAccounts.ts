import { useSyncExternalStore } from 'react';

import type { Account } from '../limits/limitsBoardModel.js';
import { OrcaTransport } from './orcaTransport.js';
import type { MessageTransport } from './types.js';

const EMPTY_ACCOUNTS: readonly Account[] = [];
const getEmptyAccounts = () => EMPTY_ACCOUNTS;
const noSubscription = () => () => {};

/** Account limits belong to the Orca worker; other providers have no board rows. */
export function useOrcaAccounts(transport: MessageTransport): readonly Account[] {
  const orca = transport instanceof OrcaTransport ? transport : undefined;
  const getAccounts = orca?.getAccounts ?? getEmptyAccounts;
  return useSyncExternalStore(orca?.subscribeAccounts ?? noSubscription, getAccounts, getAccounts);
}
