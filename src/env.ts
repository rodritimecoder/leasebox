import type { Meter } from "./meter";
import type { Workspace } from "./index";

export interface Env {
  WORKSPACE: DurableObjectNamespace<Workspace>;
  METER: DurableObjectNamespace<Meter>;
  CONTENT: R2Bucket;
  GUARDRAILS: string | undefined;
  LEASEBOX_TOKEN?: string;
}
