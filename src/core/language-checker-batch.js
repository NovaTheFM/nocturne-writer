import { checkLanguageText } from './language-checker.js';

export async function checkLanguageFragments(fragments, options) {
  const issues = [];
  let sliceStarted = performance.now();
  for (const { text, offset, sentenceStart } of fragments) {
    options.signal?.throwIfAborted();
    const fragment = await checkLanguageText(text, { ...options, sentenceStart });
    for (const issue of fragment) issues.push({ ...issue, start: offset + issue.start, end: offset + issue.end });
    if (performance.now() - sliceStarted >= 24) {
      await new Promise(resolve => setTimeout(resolve, 0));
      sliceStarted = performance.now();
    }
  }
  options.signal?.throwIfAborted();
  return issues;
}
