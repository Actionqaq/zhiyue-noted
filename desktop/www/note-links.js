function isEscapedCharacter(character) {
  return character === '\\' || character === '[' || character === ']';
}

function decodeLabel(value) {
  return value.replace(/\\([\\\[\]])/g, '$1');
}

export function createNoteLink(label, targetId) {
  if (typeof label !== 'string' || !label.trim()) {
    throw new TypeError('链接文字必须是非空字符串。');
  }
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    throw new RangeError('目标笔记编号必须是正安全整数。');
  }
  return `[${label.replace(/[\\\[\]]/g, '\\$&')}](note:${targetId})`;
}

export function parseNoteLinks(value) {
  const source = String(value ?? '');
  const parts = [];
  const links = [];
  let literalStart = 0;
  let visibleLength = 0;
  let opening = -1;
  let position = 0;

  while (position < source.length) {
    const character = source[position];
    if (character === '\\' && isEscapedCharacter(source[position + 1])) {
      position += 2;
      continue;
    }
    if (character === '[') {
      opening = position++;
      continue;
    }
    if (character !== ']' || opening < 0) {
      position++;
      continue;
    }

    const labelStart = opening + 1;
    const linkStart = opening;
    opening = -1;
    if (!source.startsWith('(note:', position + 1)) {
      position++;
      continue;
    }

    const digitsStart = position + 7;
    let ending = digitsStart;
    while (ending < source.length && source.charCodeAt(ending) >= 48 && source.charCodeAt(ending) <= 57) ending++;
    if (ending === digitsStart || source[ending] !== ')') {
      position = ending;
      continue;
    }

    const targetId = Number(source.slice(digitsStart, ending));
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      position = ending + 1;
      continue;
    }
    const label = decodeLabel(source.slice(labelStart, position));
    if (!label.trim()) {
      position = ending + 1;
      continue;
    }

    const literal = source.slice(literalStart, linkStart);
    parts.push(literal, label);
    visibleLength += literal.length;
    links.push({ start: visibleLength, end: visibleLength + label.length, targetId, label });
    visibleLength += label.length;
    literalStart = ending + 1;
    position = literalStart;
  }

  parts.push(source.slice(literalStart));
  return { text: parts.join(''), links };
}
