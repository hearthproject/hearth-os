import { EvidenceStore } from "./store/evidence-store.ts";

/**
 * Wave 8 / OS-802–804: `HearthStore` is now an inheritance chain of focused
 * repositories. The public class name and every method signature stay the
 * same, so callers keep using `new HearthStore(path)`.
 */
export class HearthStore extends EvidenceStore {
  constructor(path: string) {
    super(path);
  }
}

export * from "./store/types.ts";
export { CURRENT_SCHEMA_VERSION } from "./schema.ts";
