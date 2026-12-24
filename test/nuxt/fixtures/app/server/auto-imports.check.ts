import { defineTool as tool } from "#imports/server";

// @ts-expect-error The module only registered the selected names.
withProgress(() => "done");
// @ts-expect-error An explicit server import keeps the handler requirement.
tool({});
// @ts-expect-error The auto-import keeps the handler requirement too.
defineTool({});
