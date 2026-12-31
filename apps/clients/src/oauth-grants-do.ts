/** What one passenger has let apps do in their name. */
import { KeyedDurableObject } from "@sibylline-labs/hera/durable-object";
import { SERVICE } from "./env.ts";
import { grantsKey } from "./namer.ts";

export class OAuthGrantsDO extends KeyedDurableObject.configure({ service: SERVICE, key: grantsKey, migrations: [] }) {}
