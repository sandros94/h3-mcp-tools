/* Process entry for `pnpm test:runtimes`. Run directly after `pnpm build` to check one runtime. */
import suite from "./suite.mjs";

const response = await suite.fetch();
console.log(await response.text());
