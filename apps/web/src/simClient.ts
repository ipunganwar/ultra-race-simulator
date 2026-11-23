import * as Comlink from "comlink";
import type { SimApi } from "./sim.worker";

let remote: Comlink.Remote<SimApi> | null = null;

/** Lazily create one module worker and return its Comlink proxy. */
export function getSim(): Comlink.Remote<SimApi> {
  if (!remote) {
    const worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    remote = Comlink.wrap<SimApi>(worker);
  }
  return remote;
}
