import { QuickJS } from "quickjs-wasi";

export function createVmRegistry() {
  const ready = loadWasm();
  const vms = new Map<string, QuickJS>();
  const creating = new Map<string, Promise<QuickJS>>();
  let closed = false;

  // Loading starts before the first status request. Keep errors available for that request.
  ready.catch(() => {});

  function get(configId: string): QuickJS | undefined {
    return vms.get(configId);
  }

  function configIds(): string[] {
    return [...vms.keys()];
  }

  function create(configId: string): Promise<QuickJS> {
    if (closed) {
      return Promise.reject(new Error("QuickJS VM registry is closed."));
    }
    const existing = get(configId);
    if (existing) return Promise.resolve(existing);

    const pending = creating.get(configId);
    if (pending) return pending;

    const creation = ready.then(async (wasm) => {
      const vm = await QuickJS.create({ wasm });
      if (closed) {
        vm.dispose();
        throw new Error("QuickJS VM registry is closed.");
      }
      vms.set(configId, vm);
      return vm;
    }).finally(() => {
      creating.delete(configId);
    });
    creating.set(configId, creation);
    return creation;
  }

  async function dispose(configId: string): Promise<void> {
    const vm = get(configId) ?? await creating.get(configId);
    if (!vm || get(configId) !== vm) return;

    vms.delete(configId);
    vm.dispose();
  }

  function disposeAll() {
    closed = true;
    creating.clear();
    for (const vm of vms.values()) {
      try {
        vm.dispose();
      } catch (error) {
        console.warn("Could not dispose a QuickJS VM.", error);
      }
    }
    vms.clear();
  }

  return {
    get ready() { return ready; },
    get,
    configIds,
    create,
    dispose,
    disposeAll
  };
}

async function loadWasm(): Promise<WebAssembly.Module> {
  const response = await fetch("./quickjs.wasm");
  if (!response.ok) {
    throw new Error(`Could not load QuickJS Wasm (HTTP ${response.status}).`);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}
