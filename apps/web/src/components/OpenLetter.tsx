import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CheckCircle2, Mail, MapPin, PenLine, RotateCcw, Search, Send, Users } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import {
  buildMailtoHref,
  buildMpEmailTemplate,
  confirmEmailVerification,
  fetchOpenLetter,
  lookupMp,
  OPEN_LETTER_ASKS,
  OPEN_LETTER_PARAGRAPHS,
  recordMailtoOpened,
  sendDirectMpLetter,
  signOpenLetter,
  startEmailVerification,
  withdrawOpenLetterSignature,
  type MpContact,
  type MpEmailSentResult,
  type OpenLetterSummary,
  type VerificationConfirmed,
} from "../lib/open-letter.ts";
import { useApp } from "./AppState.tsx";
import { Problem } from "./Problem.tsx";
import { SectionHeading } from "./SectionHeading.tsx";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Disclosure } from "@/components/ui/disclosure";
import { Field, FieldAction, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MetricStrip } from "@/components/ui/metric-strip";
import { Status } from "@/components/ui/status";
import { Textarea } from "@/components/ui/textarea";

const PAGE_SIZE = 25;

function formatSignDate(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

interface VerificationPanelProps {
  readonly locale: Locale;
  readonly verified: VerificationConfirmed | null;
  readonly onVerified: (confirmed: VerificationConfirmed) => void;
  readonly onReset: () => void;
}

function VerificationPanel({ locale, verified, onVerified, onReset }: VerificationPanelProps) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [attempt, setAttempt] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (verified) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-ok bg-panel p-4">
        <Status live tone="good" className="font-medium">
          {t(locale, "openLetter.verifiedAs", { email: verified.email })}
        </Status>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setCode("");
            setCodeSent(false);
            setAttempt("");
            setDevCode(null);
            setError(null);
            onReset();
          }}
        >
          {t(locale, "openLetter.changeEmail")}
        </Button>
      </div>
    );
  }

  async function handleStart(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await startEmailVerification(email.trim(), "participate");
      setCodeSent(true);
      setAttempt(res.attempt);
      setDevCode(res.devCode ?? null);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const confirmed = await confirmEmailVerification(email.trim(), code.trim(), "participate", attempt);
      onVerified(confirmed);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-sm border border-hairline bg-sunken p-4 sm:p-5">
      <h3 className="type-h4 text-ink">{t(locale, "openLetter.verifyTitle")}</h3>
      <p className="mt-1.5 max-w-copy text-micro text-ink-2">{t(locale, "openLetter.verifyDesc")}</p>

      <form onSubmit={handleStart} className="mt-4">
        <FieldRow className="sm:grid-cols-[minmax(0,1fr)_auto]">
          <Field label={t(locale, "openLetter.emailLabel")}>
            <Input
              type="email"
              required
              autoComplete="email"
              placeholder={t(locale, "openLetter.emailPlaceholder")}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <FieldAction>
            <Button type="submit" variant="secondary" disabled={busy || email.trim().length < 5}>
              <Mail aria-hidden="true" className="size-4" />
              {busy && !codeSent ? t(locale, "openLetter.sendingCode") : t(locale, "openLetter.sendCode")}
            </Button>
          </FieldAction>
        </FieldRow>
      </form>

      {codeSent && (
        <form onSubmit={handleConfirm} className="mt-4 border-t border-hairline pt-4">
          {devCode && (
            <p className="mb-3 rounded-sm border border-accent bg-panel px-3 py-2 font-mono text-code text-ink">
              {t(locale, "openLetter.devCodeHint", { code: devCode })}
            </p>
          )}
          <FieldRow className="sm:grid-cols-[minmax(0,14rem)_auto]">
            <Field label={t(locale, "openLetter.codeLabel")}>
              <Input
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                placeholder={t(locale, "openLetter.codePlaceholder")}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              />
            </Field>
            <FieldAction>
              <Button type="submit" disabled={busy || code.length !== 6}>
                <CheckCircle2 aria-hidden="true" className="size-4" />
                {busy ? t(locale, "openLetter.confirmingCode") : t(locale, "openLetter.confirmCode")}
              </Button>
            </FieldAction>
          </FieldRow>
        </form>
      )}

      {error !== null && (
        <div className="mt-4">
          <Problem locale={locale} error={error} />
        </div>
      )}
    </div>
  );
}

function WithdrawSection({
  locale,
  onWithdrawn,
}: {
  readonly locale: Locale;
  readonly onWithdrawn: () => void;
}) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [attempt, setAttempt] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await startEmailVerification(email.trim(), "withdraw");
      setSent(true);
      setAttempt(res.attempt);
      setDevCode(res.devCode ?? null);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const confirmed = await confirmEmailVerification(email.trim(), code.trim(), "withdraw", attempt);
      await withdrawOpenLetterSignature(confirmed.token);
      setDone(true);
      setSent(false);
      setCode("");
      onWithdrawn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Disclosure summary={t(locale, "openLetter.withdrawSummary")} className="mt-6">
      <p className="max-w-copy text-micro text-ink-2">{t(locale, "openLetter.withdrawDesc")}</p>
      {done ? (
        <Status live tone="good" className="mt-3 font-medium">
          {t(locale, "openLetter.withdrawSuccess")}
        </Status>
      ) : (
        <div className="mt-4 grid gap-4">
          <form onSubmit={handleSend}>
            <FieldRow className="sm:grid-cols-[minmax(0,1fr)_auto]">
              <Field label={t(locale, "openLetter.emailLabel")}>
                <Input
                  type="email"
                  required
                  placeholder={t(locale, "openLetter.emailPlaceholder")}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </Field>
              <FieldAction>
                <Button type="submit" variant="secondary" disabled={busy || email.trim().length < 5}>
                  {t(locale, "openLetter.withdrawSendCode")}
                </Button>
              </FieldAction>
            </FieldRow>
          </form>
          {sent && (
            <form onSubmit={handleConfirm}>
              {devCode && (
                <p className="mb-3 rounded-sm border border-accent bg-panel px-3 py-2 font-mono text-code text-ink">
                  {t(locale, "openLetter.devCodeHint", { code: devCode })}
                </p>
              )}
              <FieldRow className="sm:grid-cols-[minmax(0,14rem)_auto]">
                <Field label={t(locale, "openLetter.codeLabel")}>
                  <Input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    placeholder={t(locale, "openLetter.codePlaceholder")}
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  />
                </Field>
                <FieldAction>
                  <Button type="submit" variant="danger" disabled={busy || code.length !== 6}>
                    {t(locale, "openLetter.withdrawConfirm")}
                  </Button>
                </FieldAction>
              </FieldRow>
            </form>
          )}
          {error !== null && <Problem locale={locale} error={error} />}
        </div>
      )}
    </Disclosure>
  );
}

export function OpenLetter() {
  const { locale } = useApp();

  // Public summary & signatory wall state
  const [summary, setSummary] = useState<OpenLetterSummary | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [wallLoading, setWallLoading] = useState(false);

  // MP lookup & letter composer state
  const [postcode, setPostcode] = useState("");
  const [mp, setMp] = useState<MpContact | null>(null);
  const [mpLoading, setMpLoading] = useState(false);
  const [mpError, setMpError] = useState<unknown>(null);

  const [senderName, setSenderName] = useState("");
  const [postalAddress, setPostalAddress] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [customEdited, setCustomEdited] = useState(false);

  // Shared email verification session (covers both direct MP send and open letter signing)
  const [verified, setVerified] = useState<VerificationConfirmed | null>(null);
  const [showDirectVerify, setShowDirectVerify] = useState(false);
  const [directSending, setDirectSending] = useState(false);
  const [directResult, setDirectResult] = useState<MpEmailSentResult | null>(null);
  const [directError, setDirectError] = useState<unknown>(null);
  const [directValidation, setDirectValidation] = useState<string | null>(null);

  // Open letter signing state
  const [displayName, setDisplayName] = useState("");
  const [roleOrOrg, setRoleOrOrg] = useState("");
  const [signPostcode, setSignPostcode] = useState("");
  const [signing, setSigning] = useState(false);
  const [signedName, setSignedName] = useState<string | null>(null);
  const [signError, setSignError] = useState<unknown>(null);

  const loadSummary = useCallback(async (q = "", offset = 0, append = false) => {
    setWallLoading(true);
    try {
      const data = await fetchOpenLetter({ q, limit: PAGE_SIZE, offset });
      setSummary((prev) =>
        append && prev ? { ...data, signatories: [...prev.signatories, ...data.signatories] } : data,
      );
    } catch {
      // Initial read failure leaves counts at 0 rather than breaking the page.
    } finally {
      setWallLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary("");
  }, [loadSummary]);

  // Keep editable template synced to MP/name/address until the user edits the prose directly.
  useEffect(() => {
    if (!mp || customEdited) return;
    const tpl = buildMpEmailTemplate({ mp, senderName, postalAddress });
    setSubject(tpl.subject);
    setBody(tpl.body);
  }, [mp, senderName, postalAddress, customEdited]);

  // Mirror senderName into displayName if user hasn't typed a separate display name yet.
  useEffect(() => {
    if (senderName.trim() !== "" && displayName === "") {
      setDisplayName(senderName);
    }
  }, [senderName, displayName]);

  async function handleLookupMp(event: FormEvent) {
    event.preventDefault();
    setMpError(null);
    setDirectResult(null);
    setDirectError(null);
    setMpLoading(true);
    try {
      const resolved = await lookupMp(postcode.trim());
      setMp(resolved);
      setCustomEdited(false);
      const tpl = buildMpEmailTemplate({ mp: resolved, senderName, postalAddress });
      setSubject(tpl.subject);
      setBody(tpl.body);
    } catch (err) {
      setMp(null);
      setMpError(err);
    } finally {
      setMpLoading(false);
    }
  }

  function handleResetTemplate() {
    if (!mp) return;
    const tpl = buildMpEmailTemplate({ mp, senderName, postalAddress });
    setSubject(tpl.subject);
    setBody(tpl.body);
    setCustomEdited(false);
  }

  function handleMailtoClick() {
    if (!mp) return;
    void recordMailtoOpened(mp.postcode)
      .then((res) => {
        setSummary((prev) => (prev ? { ...prev, mpLettersOpened: res.mpLettersOpened } : prev));
      })
      .catch(() => {});
  }

  async function handleDirectSend() {
    if (!mp) return;
    setDirectError(null);
    setDirectValidation(null);
    if (senderName.trim().length < 2 || postalAddress.trim().length < 5) {
      setDirectValidation(t(locale, "openLetter.directFillRequired"));
      return;
    }
    if (!verified) {
      setShowDirectVerify(true);
      return;
    }
    setDirectSending(true);
    try {
      const res = await sendDirectMpLetter({
        token: verified.token,
        postcode: mp.postcode,
        senderName: senderName.trim(),
        postalAddress: postalAddress.trim(),
        subject: subject.trim(),
        body: body.trim(),
      });
      setDirectResult(res);
      setVerified((prev) => (prev ? { ...prev, alreadyEmailedMp: true } : prev));
      setSummary((prev) => (prev ? { ...prev, mpLettersSent: res.mpLettersSent } : prev));
    } catch (err) {
      setDirectError(err);
    } finally {
      setDirectSending(false);
    }
  }

  async function handleSign(event: FormEvent) {
    event.preventDefault();
    if (!verified) return;
    setSignError(null);
    setSigning(true);
    try {
      const trimmedPostcode = (mp?.postcode ?? signPostcode).trim();
      const res = await signOpenLetter({
        token: verified.token,
        displayName: displayName.trim(),
        ...(roleOrOrg.trim() !== "" ? { roleOrOrg: roleOrOrg.trim() } : {}),
        ...(trimmedPostcode !== "" ? { postcode: trimmedPostcode } : {}),
        ...(mp ? { constituencyId: mp.constituencyId, constituencyName: mp.constituencyName } : {}),
        ...(mp?.name ? { mpName: mp.name } : {}),
      });
      setSignedName(res.signatory.displayName);
      setVerified((prev) => (prev ? { ...prev, alreadySigned: true } : prev));
      void loadSummary(searchQuery);
    } catch (err) {
      setSignError(err);
    } finally {
      setSigning(false);
    }
  }

  async function handleWallSearch(event: FormEvent) {
    event.preventDefault();
    await loadSummary(searchQuery, 0, false);
  }

  const signatoriesCount = summary?.signatoriesCount ?? 0;
  const constituenciesCount = summary?.constituenciesCount ?? 0;
  const totalConstituencies = summary?.totalConstituencies ?? 650;
  const totalLetters = (summary?.mpLettersSent ?? 0) + (summary?.mpLettersOpened ?? 0);
  const directSendEnabled = summary?.directSendEnabled ?? false;

  const mailtoHref =
    mp && mp.email
      ? buildMailtoHref({ to: mp.email, subject: subject || "DFTO 069/25", body })
      : null;

  return (
    <div>
      {/* Hero & live tally */}
      <section aria-labelledby="open-letter-hero" className="reg-bone border-b border-hairline py-10 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <p className="type-eyebrow text-accent">{t(locale, "openLetter.eyebrow")}</p>
          <h1 id="open-letter-hero" className="mt-2 max-w-[34rem] type-h2 text-ink">
            {t(locale, "openLetter.heading")}
          </h1>
          <p className="mt-3 max-w-copy text-lead text-ink-2">{t(locale, "openLetter.lead")}</p>

          <div className="mt-6 flex flex-wrap gap-3">
            <a href="#write-to-mp" className={buttonVariants()}>
              <Mail aria-hidden="true" className="size-4" />
              {t(locale, "openLetter.jumpMp")}
            </a>
            <a href="#sign-open-letter" className={buttonVariants({ variant: "secondary" })}>
              <PenLine aria-hidden="true" className="size-4" />
              {t(locale, "openLetter.jumpSign")}
            </a>
          </div>

          <MetricStrip
            stack
            className="mt-8 sm:grid-cols-2 lg:grid-cols-4"
            metrics={[
              {
                label: t(locale, "openLetter.metricSignatories"),
                value: signatoriesCount.toLocaleString(locale),
                note: t(locale, "openLetter.metricSignatoriesNote"),
              },
              {
                label: t(locale, "openLetter.metricConstituencies"),
                value: `${constituenciesCount} / ${totalConstituencies}`,
                note: t(locale, "openLetter.metricConstituenciesNote"),
              },
              {
                label: t(locale, "openLetter.metricLetters"),
                value: totalLetters.toLocaleString(locale),
                note: t(locale, "openLetter.metricLettersNote"),
              },
              {
                label: t(locale, "openLetter.metricCeiling"),
                value: "\u00a3804m",
                note: t(locale, "openLetter.metricCeilingNote"),
              },
            ]}
          />
        </div>
      </section>

      {/* The Open Letter */}
      <section aria-labelledby="letter-heading" className="border-b border-hairline py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <SectionHeading
            id="letter-heading"
            eyebrow={t(locale, "openLetter.letterEyebrow")}
            title={t(locale, "openLetter.letterTitle")}
            lead={t(locale, "openLetter.letterAddressed")}
            level={2}
          />
          <Card render={<article />} className="mt-6 max-w-4xl">
            <div className="grid gap-4 text-row leading-relaxed text-ink">
              {OPEN_LETTER_PARAGRAPHS.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
            <ol className="mt-6 grid gap-4 border-t border-hairline pt-6">
              {OPEN_LETTER_ASKS.map((ask) => (
                <li key={ask.id} className="rounded-sm border border-hairline bg-sunken p-4">
                  <h3 className="text-ui font-semibold text-ink">{ask.heading}</h3>
                  <p className="mt-1.5 text-row text-ink-2">{ask.body}</p>
                </li>
              ))}
            </ol>
            <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 border-t border-hairline pt-4 text-ui font-semibold">
              <Link to="/cost-of-ownership" className="inline-flex items-center gap-1.5 text-accent">
                {t(locale, "openLetter.letterSeeTco")}
                <ArrowUpRight aria-hidden="true" className="size-4" />
              </Link>
              <Link to="/proofs" className="inline-flex items-center gap-1.5 text-accent">
                {t(locale, "openLetter.letterSeeProofs")}
                <ArrowUpRight aria-hidden="true" className="size-4" />
              </Link>
              <Link to="/docs" className="inline-flex items-center gap-1.5 text-accent">
                {t(locale, "openLetter.letterSeeDocs")}
                <ArrowUpRight aria-hidden="true" className="size-4" />
              </Link>
            </div>
          </Card>
        </div>
      </section>

      {/* Step 1: Lookup & Email MP */}
      <section id="write-to-mp" aria-labelledby="mp-heading" className="reg-bone border-b border-hairline py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <SectionHeading
            id="mp-heading"
            eyebrow={t(locale, "openLetter.mpEyebrow")}
            title={t(locale, "openLetter.mpTitle")}
            lead={t(locale, "openLetter.mpLead")}
            level={2}
          />

          <Card className="mt-6 max-w-4xl">
            <form onSubmit={handleLookupMp}>
              <FieldRow className="sm:grid-cols-[minmax(0,16rem)_auto]">
                <Field
                  label={t(locale, "openLetter.postcodeLabel")}
                  description={t(locale, "openLetter.postcodeDesc")}
                >
                  <Input
                    type="text"
                    required
                    autoComplete="postal-code"
                    placeholder={t(locale, "openLetter.postcodePlaceholder")}
                    value={postcode}
                    onChange={(event) => setPostcode(event.target.value)}
                  />
                </Field>
                <FieldAction>
                  <Button type="submit" disabled={mpLoading || postcode.trim().length < 5}>
                    <Search aria-hidden="true" className="size-4" />
                    {mpLoading ? t(locale, "openLetter.findingMp") : t(locale, "openLetter.findMp")}
                  </Button>
                </FieldAction>
              </FieldRow>
            </form>

            {mpError !== null && (
              <div className="mt-4">
                <Problem locale={locale} error={mpError} />
              </div>
            )}

            {mp && (
              <div className="mt-6 grid gap-6 border-t border-hairline pt-6">
                {/* Resolved MP card */}
                <div className="flex flex-wrap items-start justify-between gap-4 rounded-sm border border-hairline bg-sunken p-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="type-h3 text-ink">{mp.fullTitle ?? mp.constituencyName}</h3>
                      {mp.party && <Badge tone="accent">{mp.party}</Badge>}
                    </div>
                    <p className="mt-1 flex items-center gap-1.5 text-row text-ink-2">
                      <MapPin aria-hidden="true" className="size-4 shrink-0 text-accent" />
                      <span>
                        {mp.constituencyName} ({mp.postcode})
                      </span>
                    </p>
                    {mp.email && (
                      <p className="mt-1 font-mono text-code text-ink">{mp.email}</p>
                    )}
                    <p className="mt-1 text-micro text-ink-3">{mp.parliamentaryAddress}</p>
                  </div>
                  {mp.parliamentUrl && (
                    <a
                      href={mp.parliamentUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={buttonVariants({ variant: "secondary", size: "sm" })}
                    >
                      {t(locale, "openLetter.mpProfile")}
                      <ArrowUpRight aria-hidden="true" className="size-4" />
                    </a>
                  )}
                </div>

                {mp.vacant ? (
                  <Status live tone="ask">
                    {t(locale, "openLetter.mpVacant", { constituency: mp.constituencyName })}
                  </Status>
                ) : !mp.email ? (
                  <Status live tone="ask">
                    {t(locale, "openLetter.mpNoEmail", { name: mp.fullTitle ?? mp.name ?? mp.constituencyName })}
                  </Status>
                ) : (
                  <div className="grid gap-5">
                    <p className="rounded-sm border border-hairline bg-panel p-3.5 text-micro text-ink-2">
                      {t(locale, "openLetter.mpProtocolNote")}
                    </p>

                    <FieldRow className="sm:grid-cols-2">
                      <Field label={t(locale, "openLetter.senderNameLabel")}>
                        <Input
                          type="text"
                          autoComplete="name"
                          placeholder={t(locale, "openLetter.senderNamePlaceholder")}
                          value={senderName}
                          onChange={(event) => {
                            setSenderName(event.target.value);
                            setDirectValidation(null);
                          }}
                        />
                      </Field>
                      <Field
                        label={t(locale, "openLetter.postalAddressLabel")}
                        description={t(locale, "openLetter.postalAddressDesc")}
                      >
                        <Input
                          type="text"
                          autoComplete="street-address"
                          placeholder={t(locale, "openLetter.postalAddressPlaceholder")}
                          value={postalAddress}
                          onChange={(event) => {
                            setPostalAddress(event.target.value);
                            setDirectValidation(null);
                          }}
                        />
                      </Field>
                    </FieldRow>

                    <Field label={t(locale, "openLetter.subjectLabel")}>
                      <Input
                        type="text"
                        value={subject}
                        onChange={(event) => {
                          setSubject(event.target.value);
                          setCustomEdited(true);
                        }}
                      />
                    </Field>

                    <Field
                      label={t(locale, "openLetter.bodyLabel", { name: mp.fullTitle ?? mp.name ?? "MP" })}
                      description={t(locale, "openLetter.bodyDesc")}
                    >
                      <Textarea
                        rows={14}
                        value={body}
                        onChange={(event) => {
                          setBody(event.target.value);
                          setCustomEdited(true);
                        }}
                      />
                    </Field>

                    <div className="flex flex-wrap items-center gap-3">
                      {mailtoHref && (
                        <a
                          href={mailtoHref}
                          onClick={handleMailtoClick}
                          className={buttonVariants()}
                        >
                          <Mail aria-hidden="true" className="size-4" />
                          {t(locale, "openLetter.openMailApp")}
                        </a>
                      )}
                      <CopyButton
                        text={`To: ${mp.email}\nSubject: ${subject}\n\n${body}`}
                        doneLabel={t(locale, "copy.done")}
                        refusedLabel={t(locale, "copy.refused")}
                      >
                        {t(locale, "openLetter.copyLetter")}
                      </CopyButton>
                      {customEdited && (
                        <Button type="button" variant="ghost" size="sm" onClick={handleResetTemplate}>
                          <RotateCcw aria-hidden="true" className="size-4" />
                          {t(locale, "openLetter.resetTemplate")}
                        </Button>
                      )}
                    </div>

                    {/* Optional direct send from Open GBR */}
                    <div className="grid gap-3 border-t border-hairline pt-5">
                      <p className="text-micro text-ink-2">
                        {directSendEnabled
                          ? t(locale, "openLetter.sendDirectHint", { email: mp.email })
                          : t(locale, "openLetter.directUnavailable")}
                      </p>

                      {directSendEnabled && (
                        <>
                          {(showDirectVerify || verified) && (
                            <VerificationPanel
                              locale={locale}
                              verified={verified}
                              onVerified={(confirmed) => {
                                setVerified(confirmed);
                                setShowDirectVerify(false);
                              }}
                              onReset={() => setVerified(null)}
                            />
                          )}

                          {directValidation && (
                            <Status live tone="ask">
                              {directValidation}
                            </Status>
                          )}

                          {directError !== null && <Problem locale={locale} error={directError} />}

                          {directResult ? (
                            <Status live tone="good" className="font-medium">
                              {t(locale, "openLetter.directSent", {
                                name: directResult.toName,
                                constituency: directResult.constituencyName,
                                email: directResult.ccEmail,
                              })}
                            </Status>
                          ) : (
                            <div>
                              <Button
                                type="button"
                                variant="secondary"
                                disabled={directSending || (verified?.alreadyEmailedMp ?? false)}
                                onClick={handleDirectSend}
                              >
                                <Send aria-hidden="true" className="size-4" />
                                {directSending
                                  ? t(locale, "openLetter.sendingDirect")
                                  : t(locale, "openLetter.sendDirect")}
                              </Button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
      </section>

      {/* Step 2: Sign the Open Letter */}
      <section id="sign-open-letter" aria-labelledby="sign-heading" className="border-b border-hairline py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <SectionHeading
            id="sign-heading"
            eyebrow={t(locale, "openLetter.signEyebrow")}
            title={t(locale, "openLetter.signTitle")}
            lead={t(locale, "openLetter.signLead")}
            level={2}
          />

          <Card className="mt-6 max-w-4xl">
            <div className="grid gap-6">
              <VerificationPanel
                locale={locale}
                verified={verified}
                onVerified={(confirmed) => {
                  setVerified(confirmed);
                  setSignError(null);
                }}
                onReset={() => {
                  setVerified(null);
                  setSignedName(null);
                }}
              />

              {signedName ? (
                <Status live tone="good" className="font-semibold">
                  {t(locale, "openLetter.signedSuccess", { name: signedName })}
                </Status>
              ) : verified?.alreadySigned ? (
                <Status live tone="good">
                  {t(locale, "openLetter.alreadySignedNote")}
                </Status>
              ) : (
                <form onSubmit={handleSign} className="grid gap-4">
                  <FieldRow className="sm:grid-cols-2">
                    <Field label={t(locale, "openLetter.displayNameLabel")}>
                      <Input
                        type="text"
                        required
                        minLength={2}
                        maxLength={80}
                        placeholder={t(locale, "openLetter.displayNamePlaceholder")}
                        value={displayName}
                        onChange={(event) => setDisplayName(event.target.value)}
                      />
                    </Field>
                    <Field
                      label={t(locale, "openLetter.roleLabel")}
                      description={t(locale, "openLetter.roleDesc")}
                    >
                      <Input
                        type="text"
                        maxLength={100}
                        placeholder={t(locale, "openLetter.rolePlaceholder")}
                        value={roleOrOrg}
                        onChange={(event) => setRoleOrOrg(event.target.value)}
                      />
                    </Field>
                  </FieldRow>

                  {mp ? (
                    <p className="flex items-center gap-1.5 text-micro text-ink-2">
                      <MapPin aria-hidden="true" className="size-4 shrink-0 text-accent" />
                      {t(locale, "openLetter.signConstituency", { constituency: mp.constituencyName })}
                    </p>
                  ) : (
                    <Field label={t(locale, "openLetter.signPostcodeOptional")}>
                      <Input
                        type="text"
                        autoComplete="postal-code"
                        placeholder={t(locale, "openLetter.postcodePlaceholder")}
                        value={signPostcode}
                        onChange={(event) => setSignPostcode(event.target.value)}
                        className="max-w-xs"
                      />
                    </Field>
                  )}

                  {signError !== null && <Problem locale={locale} error={signError} />}

                  <div>
                    <Button type="submit" disabled={!verified || signing || displayName.trim().length < 2}>
                      <PenLine aria-hidden="true" className="size-4" />
                      {signing ? t(locale, "openLetter.signing") : t(locale, "openLetter.signSubmit")}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </Card>
        </div>
      </section>

      {/* Public Signatory Wall & GDPR Withdrawal */}
      <section aria-labelledby="wall-heading" className="reg-bone py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <SectionHeading
            id="wall-heading"
            eyebrow={t(locale, "openLetter.wallEyebrow")}
            title={t(locale, "openLetter.wallTitle", { count: signatoriesCount.toLocaleString(locale) })}
            lead={t(locale, "openLetter.metricSignatoriesNote")}
            level={2}
          />

          <Card className="mt-6 max-w-4xl">
            <form onSubmit={handleWallSearch} className="mb-5">
              <FieldRow className="sm:grid-cols-[minmax(0,1fr)_auto]">
                <Field label={t(locale, "openLetter.wallSearchLabel")}>
                  <Input
                    type="search"
                    placeholder={t(locale, "openLetter.wallSearchPlaceholder")}
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                </Field>
                <FieldAction>
                  <Button type="submit" variant="secondary" disabled={wallLoading}>
                    <Search aria-hidden="true" className="size-4" />
                    {t(locale, "openLetter.wallSearchLabel")}
                  </Button>
                </FieldAction>
              </FieldRow>
            </form>

            {summary && summary.signatories.length > 0 ? (
              <>
                <ul className="divide-y divide-hairline border-y border-hairline">
                  {summary.signatories.map((sig) => (
                    <li
                      key={sig.id}
                      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3"
                    >
                      <div className="min-w-0">
                        <span className="text-ui font-semibold text-ink">{sig.displayName}</span>
                        {sig.roleOrOrg && (
                          <span className="ml-2 text-row text-ink-2">&middot; {sig.roleOrOrg}</span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-micro text-ink-3">
                        {sig.constituencyName && (
                          <span className="inline-flex items-center gap-1 text-ink-2">
                            <MapPin aria-hidden="true" className="size-3.5 text-accent" />
                            {sig.constituencyName}
                          </span>
                        )}
                        <time dateTime={sig.signedAt} className="font-mono tabular-nums">
                          {formatSignDate(sig.signedAt, locale)}
                        </time>
                      </div>
                    </li>
                  ))}
                </ul>

                {summary.signatories.length < summary.totalMatching && (
                  <div className="mt-4">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={wallLoading}
                      onClick={() => void loadSummary(searchQuery, summary.signatories.length, true)}
                    >
                      <Users aria-hidden="true" className="size-4" />
                      {t(locale, "openLetter.wallLoadMore")}
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <p className="rounded-sm border border-hairline bg-sunken p-4 text-row text-ink-2">
                {searchQuery.trim() !== ""
                  ? t(locale, "openLetter.wallNoMatch", { query: searchQuery.trim() })
                  : t(locale, "openLetter.wallEmpty")}
              </p>
            )}

            <WithdrawSection
              locale={locale}
              onWithdrawn={() => {
                setSignedName(null);
                setVerified(null);
                void loadSummary(searchQuery, 0, false);
              }}
            />
          </Card>
        </div>
      </section>
    </div>
  );
}
