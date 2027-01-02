/** Where the campaign film is served from. The page's `media-src` allows this host and no other. */
export const FILM_ORIGIN = "https://media.opengbr.sibylline.group";

/** The name carries the file's hash, so a new cut is a new address and no cache can hold an old one. */
export const FILM_SRC = `${FILM_ORIGIN}/film/open-gbr-9ce5907799.mp4`;

export const FILM_POSTER = "/film/poster.jpg";
export const FILM_CAPTIONS = "/film/captions-en.vtt";

export const FILM_OFFERED_KEY = "open-gbr:film-offered:v1";

export function isFilmOffered(): boolean {
  try {
    return window.localStorage.getItem(FILM_OFFERED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markFilmOffered(): void {
  try {
    window.localStorage.setItem(FILM_OFFERED_KEY, "1");
  } catch {
    // Storage blocked: the film is offered again on the next full page load.
  }
}
