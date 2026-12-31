/** How many requests a minute the public door takes, read by the Worker's bindings and by the documents that tell an app about them. */
export const PER_MINUTE = { app: 60, network: 120 } as const;
