import { Link } from "@tanstack/react-router";
import { Play } from "lucide-react";
import { useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FILM_CAPTIONS, FILM_POSTER, FILM_SRC } from "../lib/film.ts";
import { t } from "../lib/i18n.ts";
import { useApp } from "./AppState.tsx";

/** `offered` waits to be played. `asked` is the visitor's own press, so it starts at once. */
export type FilmOpening = "offered" | "asked";

/** The campaign film, over whatever page the visitor is on. */
export function FilmDialog({ opening, onClose }: { readonly opening: FilmOpening | null; readonly onClose: () => void }) {
  const { locale } = useApp();
  return (
    <Dialog
      open={opening !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(locale, "film.title")}
      description={t(locale, "film.body")}
      closeLabel={t(locale, "film.close")}
      className="max-w-4xl rounded-sm"
      actions={
        <>
          <Button onClick={onClose}>{t(locale, "film.dismiss")}</Button>
          <Link to="/open-letter" onClick={onClose} className={buttonVariants({ variant: "ghost" })}>
            {t(locale, "film.openLetter")}
          </Link>
        </>
      }
    >
      {/* A player for each opening: one kept through the closing fade would not start when asked again. */}
      <Film key={opening} autoPlay={opening === "asked"} />
    </Dialog>
  );
}

function Film({ autoPlay }: { readonly autoPlay: boolean }) {
  const { locale } = useApp();
  const video = useRef<HTMLVideoElement>(null);
  // Set by the video and not by the press, so a browser that refuses to start it leaves the button there.
  const [started, setStarted] = useState(false);
  return (
    <div className="relative aspect-video overflow-hidden rounded-sm bg-sunken">
      <video
        ref={video}
        src={FILM_SRC}
        poster={FILM_POSTER}
        aria-label={t(locale, "film.title")}
        controls={started}
        autoPlay={autoPlay}
        preload="none"
        playsInline
        onPlay={() => setStarted(true)}
        className="block size-full"
      >
        <track kind="captions" src={FILM_CAPTIONS} srcLang="en" label={t(locale, "film.captions")} />
      </video>
      {!started && (
        <button
          type="button"
          aria-label={t(locale, "film.play")}
          onClick={() => {
            video.current?.focus();
            void video.current?.play().catch(() => undefined);
          }}
          className="group absolute inset-0 grid cursor-pointer touch-manipulation place-items-center"
        >
          {/* Sized to sit in the poster's own gap, clear of its words, at every width. */}
          <span className="grid size-10 place-items-center rounded-sm bg-action text-action-ink shadow-action group-hover:bg-action-hover group-hover:text-action-ink-hover sm:size-16">
            <Play aria-hidden="true" className="size-5 sm:size-8" />
          </span>
        </button>
      )}
    </div>
  );
}
