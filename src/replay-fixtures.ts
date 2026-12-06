import { test as base, expect } from "@playwright/test";
import { extraHeaders, getTarget } from "./config.js";

// Saved specs import { test, expect } from here instead of @playwright/test,
// so target headers (e.g. a staging bypass) reach the app's own origin only.
export const test = base.extend({
  context: async ({ context, baseURL }, use) => {
    const headers = process.env.QA_TARGET ? extraHeaders(getTarget(process.env.QA_TARGET)) : {};
    if (baseURL && Object.keys(headers).length) {
      const origin = new URL(baseURL).origin;
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue({ headers: { ...route.request().headers(), ...headers } })
          : route.continue(),
      );
    }
    await use(context);
  },
});

export { expect };
