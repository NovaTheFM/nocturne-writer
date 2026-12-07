import { checkLanguageText } from './language-checker.js';
import { checkLanguageFragments } from './language-checker-batch.js';

const controllers = new Map();
self.onmessage = async ({ data }) => {
  if (data.cancel) { controllers.get(data.cancel)?.abort(); return; }
  const controller = new AbortController(); controllers.set(data.id, controller);
  try {
    const options = { ...data.options, signal: controller.signal };
    const issues = await (data.fragments ? checkLanguageFragments(data.fragments, options) : checkLanguageText(data.text, options));
    controller.signal.throwIfAborted();
    self.postMessage({ id: data.id, issues });
  } catch (error) {
    if (!controller.signal.aborted) self.postMessage({ id: data.id, error: error.message });
  } finally { controllers.delete(data.id); }
};
