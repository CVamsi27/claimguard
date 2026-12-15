import { auditJsonLines, BatchInputError, type PolicyRules } from "../core/index.ts";

self.onmessage = async (event: MessageEvent<{ file: File; policy: PolicyRules }>) => {
  const { file, policy } = event.data;
  try {
    const lines = (await file.text()).split(/\r\n|\n|\r/);
    const report = await auditJsonLines(lines, policy);
    self.postMessage({ report });
  } catch (err) {
    self.postMessage({
      error: err instanceof BatchInputError ? err.message : "Could not read transcripts.",
    });
  }
};
