// Reading and Quill share UTF-16 offsets. Each rich block ends in one newline
// and each embedded image or formula occupies one offset, regardless of its layout.
const isEmbed = node => node?.tagName === 'IMG' || node?.classList?.contains('ql-formula');

export function indexBody(root) {
  const starts = new WeakMap();
  const contentEnds = new WeakMap();
  const runs = [];
  let length = 0;
  function add(node, size) {
    if (size) runs.push({ node, start: length, end: length + size });
    length += size;
  }
  function visit(node) {
    starts.set(node, length);
    if (node.nodeType === Node.TEXT_NODE) {
      add(node, normalizedLength(node.data));
    } else if (isEmbed(node)) {
      add(node, 1);
    } else if (!node.classList?.contains('ql-ui') && !node.classList?.contains('ql-cursor')) {
      for (const child of node.childNodes) visit(child);
      contentEnds.set(node, length);
      if (/^(P|LI|H[1-3]|BLOCKQUOTE|TD)$/.test(node.tagName) || node.classList?.contains('ql-code-block')) add(node, 1);
    }
  }
  function normalizedLength(text) {
    return text.includes('\r') ? text.replace(/\r\n/g, '\n').length : text.length;
  }
  visit(root);
  function offset(node, position) {
    const start = starts.get(node);
    if (start === undefined) return null;
    if (node.nodeType === Node.TEXT_NODE) return start + normalizedLength(node.substringData(0, position));
    if (position < node.childNodes.length) return starts.get(node.childNodes[position]) ?? start;
    // A DOM boundary at the end of a block precedes its implicit newline.
    return contentEnds.get(node) ?? start;
  }
  function point(index) {
    const run = runs.find(item => item.end > index);
    if (!run) return [root, root.childNodes.length];
    const node = run.node;
    if (node.nodeType === Node.TEXT_NODE) {
      let local = index - run.start;
      if (node.data.includes('\r')) {
        for (const pair of node.data.matchAll(/\r\n/g)) {
          if (pair.index >= local) break;
          local++;
        }
      }
      return [node, local];
    }
    if (isEmbed(node)) return [node.parentNode, Array.prototype.indexOf.call(node.parentNode.childNodes, node)];
    return [node, node.childNodes.length];
  }
  function rect(index) {
    const [node, position] = point(index);
    const range = document.createRange();
    range.setStart(node, position); range.collapse(true);
    const child = node.childNodes[position];
    if (isEmbed(child)) return child.getBoundingClientRect();
    const caret = range.getBoundingClientRect();
    if (caret.height) return caret;
    // Chromium can report an empty rectangle for a caret after the final
    // inline element, even when the paragraph spans many screens.
    let previous = node.childNodes[position - 1];
    while (previous?.lastChild) previous = previous.lastChild;
    if (previous?.nodeType === Node.TEXT_NODE) {
      range.setStart(previous, previous.length); range.collapse(true);
      const end = range.getBoundingClientRect();
      if (end.height) return end;
    }
    const element = previous?.nodeType === Node.ELEMENT_NODE ? previous : node;
    return (element.nodeType === Node.TEXT_NODE ? element.parentElement : element).getBoundingClientRect();
  }
  return { offset, point, rect };
}

export function viewportOffset(root, index, top, bottom) {
  const box = root.getBoundingClientRect();
  const y = Math.min(box.bottom, bottom) - 1;
  if (y <= Math.max(top, box.top) || !box.width) return null;
  const x = box.left + Math.min(12, box.width / 2);
  const range = document.caretRangeFromPoint(x, Math.min(y, Math.max(top, box.top) + 12));
  return range && root.contains(range.startContainer) ? index.offset(range.startContainer, range.startOffset) : null;
}
