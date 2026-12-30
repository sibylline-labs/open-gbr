import { useSyncExternalStore } from "react";

/**
 * The visual skin. `<html data-skin>` is the single source of truth: the stylesheet reads it for
 * tokens and `useSkin` reads it for the switcher, so changing one attribute reskins everything.
 */
export const SKINS = [
  { id: "sibylline", label: "Sibylline" },
  { id: "gbr", label: "GBR" },
  { id: "govuk", label: "GOV.UK" },
] as const;

export type SkinId = (typeof SKINS)[number]["id"];

const DEFAULT_SKIN: SkinId = "sibylline";
const STORAGE_KEY = "open-gbr:skin:v1";
const PARAM = "skin";

function isSkin(value: unknown): value is SkinId {
  return SKINS.some((skin) => skin.id === value);
}

/**
 * Runs in `<head>` before first paint, so a saved or shared skin never flashes the default.
 * A valid `?skin=` wins over the saved choice and becomes it, so it survives navigation.
 */
export const SKIN_BOOT_SCRIPT = `(function(){var a=${JSON.stringify(SKINS.map((skin) => skin.id))},k=${JSON.stringify(STORAGE_KEY)},q=null,s=null;try{q=new URLSearchParams(location.search).get(${JSON.stringify(PARAM)})}catch(e){}try{if(a.indexOf(q)>-1)localStorage.setItem(k,q);s=localStorage.getItem(k)}catch(e){}var v=a.indexOf(q)>-1?q:s;if(a.indexOf(v)>-1)document.documentElement.dataset.skin=v})()`;

/** Applies a skin, saves it, and puts it in the address bar so the page can be shared as seen. */
export function setSkin(skin: SkinId): void {
  document.documentElement.dataset.skin = skin;
  try {
    window.localStorage.setItem(STORAGE_KEY, skin);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
  const url = new URL(window.location.href);
  url.searchParams.set(PARAM, skin);
  window.history.replaceState(window.history.state, "", url);
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["data-skin"] });
  return () => observer.disconnect();
}

function currentSkin(): SkinId {
  const skin = document.documentElement.dataset.skin;
  return isSkin(skin) ? skin : DEFAULT_SKIN;
}

export function useSkin(): SkinId {
  return useSyncExternalStore(subscribe, currentSkin, () => DEFAULT_SKIN);
}
