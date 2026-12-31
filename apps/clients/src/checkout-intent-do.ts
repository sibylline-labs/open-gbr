/** One checkout an app asked for, priced here and spent once. */
import { KeyedDurableObject } from "@sibylline-labs/hera/durable-object";
import { SERVICE } from "./env.ts";
import { intentKey } from "./namer.ts";

export class CheckoutIntentDO extends KeyedDurableObject.configure({ service: SERVICE, key: intentKey, migrations: [] }) {}
