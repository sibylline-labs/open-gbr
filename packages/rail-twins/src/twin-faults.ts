/** How a twin is told to fail, shared by every twin. */
export type TwinFaultCode =
  | "timeout_after_mutation"
  | "transient_unavailable"
  | "quota_exhausted"
  | "channel_revoked";

export interface TwinFaultState {
  timeoutAfterMutation: boolean;
  transientUnavailable: boolean;
  quotaExhausted: boolean;
  channelRevoked: boolean;
  nextOneShotFault: TwinFaultCode | null;
}

export function makeFaultState(initial?: Partial<Omit<TwinFaultState, "nextOneShotFault">>): TwinFaultState {
  return {
    timeoutAfterMutation: initial?.timeoutAfterMutation ?? false,
    transientUnavailable: initial?.transientUnavailable ?? false,
    quotaExhausted: initial?.quotaExhausted ?? false,
    channelRevoked: initial?.channelRevoked ?? false,
    nextOneShotFault: null,
  };
}

export function consumeOneShotFault(state: TwinFaultState, match: TwinFaultCode): boolean {
  if (state.nextOneShotFault === match) {
    state.nextOneShotFault = null;
    return true;
  }
  return false;
}

export function faultControls(state: TwinFaultState, onReset?: () => void) {
  return {
    setFault(patch: Partial<Omit<TwinFaultState, "nextOneShotFault">>) {
      Object.assign(state, patch);
    },
    failNextCall(code: TwinFaultCode) {
      state.nextOneShotFault = code;
    },
    resetFaults() {
      Object.assign(state, makeFaultState());
      onReset?.();
    },
  };
}

export type TwinResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly retryable: boolean; readonly message: string };
