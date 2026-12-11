import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/body-position.js', import.meta.url), 'utf8');
const { indexBody } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
globalThis.Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };

function text(data) {
  return { nodeType: Node.TEXT_NODE, data, childNodes: [], substringData: (start, count) => data.slice(start, start + count) };
}
function element(tagName, ...childNodes) {
  const result = { nodeType: Node.ELEMENT_NODE, tagName, childNodes };
  for (const child of childNodes) child.parentNode = result;
  return result;
}

test('legacy line endings, link labels, search marks and emoji use Quill offsets', () => {
  const hit = text('找🙂');
  const body = element('DIV', text('甲\r\n乙\r\n丙'), element('A', element('MARK', hit)), text('末'));
  const index = indexBody(body);
  assert.equal(index.offset(hit, 1), 6);
  assert.deepEqual(index.point(2), [body.childNodes[0], 3]);
  for (let position = 0; position <= '甲\n乙\n丙找🙂末'.length; position++) {
    assert.equal(index.offset(...index.point(position)), position);
  }
});

test('each image, list line, blank paragraph and heading adds one model offset', () => {
  const image = element('IMG');
  const hit = text('词');
  const item = element('LI', text('清'), element('A', element('STRONG', hit)), image);
  const body = element('DIV', element('DIV', element('H2', text('标题')), element('P', element('BR')),
    element('UL', item, element('LI', text('末')))));
  const index = indexBody(body);
  assert.equal(index.offset(hit, 0), 5);
  assert.deepEqual(index.point(6), [item, 2]);
  assert.equal(index.offset(item, item.childNodes.length), 7);
  assert.equal(index.offset(body, 1), 10);
  for (let position = 0; position <= 10; position++) assert.equal(index.offset(...index.point(position)), position);
});
