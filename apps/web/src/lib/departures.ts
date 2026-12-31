/** Departure boards, with what each delay would pay back on a given fare. */
import { useQuery } from "@tanstack/react-query";
import { type DelayRepayScheme, type Pence, pence } from "@open-gbr/rail-core";
import { callApi } from "./api.ts";
import { mapGatewayDelayRepayPayload, type DepartureBoardRow } from "./corridors.ts";

const BOARD_FRESH_MS = 30_000;
const BOARD_ROWS = "20";

export interface BoardRequest {
  readonly station: string;
  readonly to?: string | undefined;
  /** One way: a single, or half of a return. */
  readonly farePence: number;
  readonly ticket: "single" | "return";
  readonly scheme: DelayRepayScheme;
}

export interface Board {
  /** `live` is National Rail's own feed. Anything else is invented for the demonstration. */
  readonly live: boolean;
  readonly rows: readonly DepartureBoardRow[];
}

async function readBoard(request: BoardRequest, signal: AbortSignal): Promise<Board> {
  const query = new URLSearchParams({
    fare_pence: String(request.farePence),
    ticket: request.ticket,
    scheme: request.scheme,
    rows: BOARD_ROWS,
    ...(request.to ? { to: request.to } : {}),
  });
  const { data } = await callApi<{ readonly source?: string }>(
    `/api/stations/${request.station}/delay-repay?${query.toString()}`,
    { signal },
  );
  return { live: data.source === "live", rows: mapGatewayDelayRepayPayload(request.scheme, data) ?? [] };
}

export const useBoard = (request: BoardRequest | null) =>
  useQuery({
    queryKey: ["board", request],
    enabled: request !== null,
    staleTime: BOARD_FRESH_MS,
    refetchInterval: BOARD_FRESH_MS * 2,
    queryFn: ({ signal }) => readBoard(request!, signal),
  });

/** Pounds and pence as typed, to whole pence without passing through a fraction. */
export function parsePounds(text: string): Pence | null {
  const match = /^£?\s*(\d{1,4})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return pence(Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")));
}
