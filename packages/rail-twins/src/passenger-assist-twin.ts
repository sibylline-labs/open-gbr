/**
 * The train companies' Passenger Assist desk: one booking for a whole leg, answered by each company on it.
 *
 * Invariants:
 *  - Booking is safe to repeat. The newest revision of a request stands, and an older one arriving late changes nothing.
 *  - A cancel is final, even when it arrives before the booking it cancels, and it drops what the passenger needed.
 */
import { consumeOneShotFault, makeFaultState, type TwinFaultCode, type TwinFaultState, type TwinResult } from "./twin-faults.ts";

/** The code for a company nobody could name. No desk holds it, so a booking with it is never answered. */
export const UNKNOWN_OPERATOR = "ZZ" as const;

export interface AssistNeeds {
  readonly wheelchair: boolean;
  readonly rampNeeded: boolean;
  readonly visualAid: boolean;
  readonly hearingAid: boolean;
}

export interface AssistTrain {
  readonly from: string;
  readonly to: string;
  /** Two-character company code. */
  readonly operator: string;
  /** Clock time in London, `HH:MM`. */
  readonly departs: string;
}

export interface AssistBookingInput {
  readonly requestId: string;
  /** Goes up by one each time the passenger changes the request. */
  readonly revision: number;
  readonly date: string;
  readonly trains: readonly AssistTrain[];
  readonly needs: AssistNeeds;
  readonly notes: string;
}

export interface AssistAnswer {
  readonly requestId: string;
  readonly revision: number;
  /** For each train, in order, whether its company has said yes. */
  readonly acknowledged: readonly boolean[];
}

export interface PassengerAssistTwin {
  book(input: AssistBookingInput, nowMs: number): TwinResult<AssistAnswer>;
  /** `null` when the desk has no live booking under that id. */
  lookup(requestId: string, nowMs: number): TwinResult<AssistAnswer | null>;
  cancel(requestId: string): TwinResult<{ readonly requestId: string; readonly duplicate: boolean }>;
  /** Live bookings, as the desk holds them. */
  bookings(): readonly AssistBookingInput[];
  /** Stops a company answering, until `resetFaults`. */
  silence(operator: string): void;
  setFault(fault: Partial<Omit<TwinFaultState, "nextOneShotFault">>): void;
  failNextCall(code: TwinFaultCode): void;
  resetFaults(): void;
}

interface Booking {
  readonly input: AssistBookingInput;
  readonly bookedAtMs: number;
}

const DEFAULT_ANSWER_MS = 2_000;

export function createPassengerAssistTwin(options?: {
  /** How long each company takes. The second on a leg answers after the first has handed over. */
  readonly answerAfterMs?: number;
}): PassengerAssistTwin {
  const answerAfterMs = options?.answerAfterMs ?? DEFAULT_ANSWER_MS;
  const live = new Map<string, Booking>();
  const cancelled = new Set<string>();
  const silent = new Set<string>();
  const faults = makeFaultState();

  const isDown = () => faults.transientUnavailable || consumeOneShotFault(faults, "transient_unavailable");
  const losesReply = () => faults.timeoutAfterMutation || consumeOneShotFault(faults, "timeout_after_mutation");
  const down = { ok: false, code: "passenger_assist_unavailable", retryable: true, message: "Passenger Assist desk temporarily unavailable" } as const;
  const lost = { ok: false, code: "timeout_after_mutation", retryable: true, message: "Passenger Assist timed out after taking the message" } as const;

  const answerOf = ({ input, bookedAtMs }: Booking, nowMs: number): AssistAnswer => {
    const waited = nowMs - bookedAtMs;
    return {
      requestId: input.requestId,
      revision: input.revision,
      acknowledged: input.trains.map(
        ({ operator }, at) => operator !== UNKNOWN_OPERATOR && !silent.has(operator) && waited >= answerAfterMs * (at + 1),
      ),
    };
  };

  return {
    book(input, nowMs) {
      if (isDown()) return down;
      if (cancelled.has(input.requestId)) {
        return { ok: false, code: "assist_cancelled", retryable: false, message: "That request was cancelled" };
      }
      const held = live.get(input.requestId);
      const booking = held !== undefined && held.input.revision >= input.revision ? held : { input, bookedAtMs: nowMs };
      live.set(input.requestId, booking);
      return losesReply() ? lost : { ok: true, value: answerOf(booking, nowMs) };
    },

    lookup(requestId, nowMs) {
      if (isDown()) return down;
      const booking = live.get(requestId);
      return { ok: true, value: booking === undefined ? null : answerOf(booking, nowMs) };
    },

    cancel(requestId) {
      if (isDown()) return down;
      const duplicate = cancelled.has(requestId);
      cancelled.add(requestId);
      live.delete(requestId);
      return losesReply() ? lost : { ok: true, value: { requestId, duplicate } };
    },

    bookings: () => [...live.values()].map(({ input }) => input),

    silence(operator) {
      silent.add(operator);
    },

    setFault(patch) {
      Object.assign(faults, patch);
    },

    failNextCall(code) {
      faults.nextOneShotFault = code;
    },

    resetFaults() {
      Object.assign(faults, makeFaultState());
      silent.clear();
    },
  };
}
