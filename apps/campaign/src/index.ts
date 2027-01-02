/**
 * `open-gbr-campaign`: UK MP lookup, Open GBR open letter signatories, and verified constituent emails to MPs.
 * Has one binding entrypoint reachable only from `open-gbr-gateway`, and answers 404 to any direct HTTP request.
 */
import { Hera, type HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  type CampaignBinding,
  ListSignatories,
  PostcodeLookup,
  RecordMailto,
  SendMpEmail,
  SignOpenLetter,
  StartVerificationFrom,
  VerifyCodeFrom,
  WithdrawSignature,
} from "./contract.ts";
import { type CampaignEnv, SERVICE } from "./env.ts";
import { campaign } from "./campaign.ts";
import { answer } from "./rpc.ts";

export { OpenLetterDO } from "./open-letter-do.ts";

type Input<K extends keyof CampaignBinding> = CampaignBinding[K] extends (
  input: infer I,
  meta?: HeraRpcInvokeMeta,
) => unknown
  ? I
  : never;

/** `srn:door:open-gbr-campaign/campaign`. */
export class CampaignEntrypoint extends WorkerEntrypoint<CampaignEnv> implements CampaignBinding {
  lookupMp(input: Input<"lookupMp">, meta?: HeraRpcInvokeMeta) {
    return answer("lookupMp", PostcodeLookup, input, (body) => campaign(this.env, (door) => door.lookupMp(body)), meta);
  }
  summary(input: Input<"summary">, meta?: HeraRpcInvokeMeta) {
    return answer("summary", ListSignatories, input, (body) => campaign(this.env, (door) => door.summary(body)), meta);
  }
  startVerification(input: Input<"startVerification">, meta?: HeraRpcInvokeMeta) {
    return answer(
      "startVerification",
      StartVerificationFrom,
      input,
      (body) => campaign(this.env, (door) => door.startVerification(body)),
      meta,
    );
  }
  verifyCode(input: Input<"verifyCode">, meta?: HeraRpcInvokeMeta) {
    return answer("verifyCode", VerifyCodeFrom, input, (body) => campaign(this.env, (door) => door.verifyCode(body)), meta);
  }
  signLetter(input: Input<"signLetter">, meta?: HeraRpcInvokeMeta) {
    return answer("signLetter", SignOpenLetter, input, (body) => campaign(this.env, (door) => door.signLetter(body)), meta);
  }
  sendMpEmail(input: Input<"sendMpEmail">, meta?: HeraRpcInvokeMeta) {
    return answer("sendMpEmail", SendMpEmail, input, (body) => campaign(this.env, (door) => door.sendMpEmail(body)), meta);
  }
  recordMailto(input: Input<"recordMailto">, meta?: HeraRpcInvokeMeta) {
    return answer("recordMailto", RecordMailto, input, (body) => campaign(this.env, (door) => door.recordMailto(body)), meta);
  }
  withdrawSignature(input: Input<"withdrawSignature">, meta?: HeraRpcInvokeMeta) {
    return answer(
      "withdrawSignature",
      WithdrawSignature,
      input,
      (body) => campaign(this.env, (door) => door.withdrawSignature(body)),
      meta,
    );
  }
}

export default Hera.worker(
  {
    fetch: () =>
      Response.json(
        { service: SERVICE, notice: "Reach open-gbr-campaign over its binding." },
        { status: 404 },
      ),
  },
  { service: SERVICE },
);
