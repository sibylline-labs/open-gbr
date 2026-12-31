/** Answers the engine's reads of the published timetable from the bucket the container has no binding to. */
import { WorkerEntrypoint } from "cloudflare:workers";

/** Only the bucket's read side, and only under this prefix. */
const PREFIX = "/timetable/";

export interface TimetableBucket {
  readonly get: (key: string) => Promise<{ readonly body: ReadableStream } | null>;
}

export async function readTimetableFile(bucket: TimetableBucket, request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
  if (!pathname.startsWith(PREFIX) || pathname.includes("..")) return new Response(null, { status: 404 });
  const file = await bucket.get(pathname.slice(1));
  return file === null ? new Response(null, { status: 404 }) : new Response(file.body);
}

export class TimetableGateway extends WorkerEntrypoint<{ readonly TIMETABLE_R2: TimetableBucket }> {
  override fetch(request: Request): Promise<Response> {
    return readTimetableFile(this.env.TIMETABLE_R2, request);
  }
}
