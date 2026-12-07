import { EditorState } from '../vendor/tiptap/nocturne-tiptap.bundle.js';

const standardApply = EditorState.prototype.applyTransaction;

export function configureWritingState(kernel) {
  EditorState.prototype.applyTransaction = kernel?.apply ?? standardApply;
}

export function createWritingState(getWasm) {
  const hooksByConfig = new WeakMap();
  let currentHost, applied = 0;
  return {
    imports: { nocturne_state: { host: (action, index, seen) => currentHost(action, index, seen) } },
    status: () => applied,
    apply(root) {
      const initial = this;
      const config = initial.config;
      let hooks = hooksByConfig.get(config);
      if (!hooks) {
        hooks = config.plugins.flatMap((plugin, index) => plugin.spec.appendTransaction ? [{ plugin, index }] : []);
        hooksByConfig.set(config, hooks);
      }
      const transactions = [];
      const snapshots = [initial];
      const previous = currentHost;
      currentHost = (action, index, seen) => {
        if (action === 0) return Number(initial.filterTransaction(root));
        const state = snapshots.at(-1);
        let tr;
        if (action === 1) {
          tr = root;
        } else {
          const hook = hooks[index], plugin = hook.plugin;
          tr = plugin.spec.appendTransaction.call(plugin, seen ? transactions.slice(seen) : transactions, snapshots[seen], state);
          if (!tr || !state.filterTransaction(tr, hook.index)) return 0;
          tr.setMeta('appendedTransaction', root);
        }
        transactions.push(tr);
        snapshots.push(state.applyInner(tr));
        return 1;
      };
      try {
        applied += getWasm().apply_editor_transaction(hooks.length);
        return { state: snapshots.at(-1), transactions };
      } finally {
        currentHost = previous;
      }
    },
  };
}
