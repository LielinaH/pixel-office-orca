import { useSyncExternalStore } from 'react';

import { OrcaTransport } from './orcaTransport.js';
import type { MessageTransport } from './types.js';

const getNoError = () => null;
const noSubscription = () => () => {};
const noopDismiss = () => {};

/** Latest Orca storage save error (e.g. > 2 MB limit refusal), if any. */
export function useOrcaSaveError(transport: MessageTransport): {
  error: string | null;
  dismiss: () => void;
} {
  const orca = transport instanceof OrcaTransport ? transport : undefined;
  const error = useSyncExternalStore(
    orca?.subscribeSaveError ?? noSubscription,
    orca?.getSaveError ?? getNoError,
    orca?.getSaveError ?? getNoError,
  );
  return { error, dismiss: orca?.clearSaveError ?? noopDismiss };
}
