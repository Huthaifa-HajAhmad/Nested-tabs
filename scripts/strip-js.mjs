/**
 * Character-by-character JS comment stripper that preserves single-quoted,
 * double-quoted, and template literals so comment-like sequences inside
 * strings (e.g. "/*") never swallow real code.
 */
export function stripJsCommentsPreservingStrings(code) {
  let out = '';
  let i = 0;
  const len = code.length;

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const cur = code[i];
        out += cur;
        if (cur === '\\' && i + 1 < len) {
          out += code[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Strips comments and blanks static string / template literal text while
 * retaining template `${...}` expressions so call-site checks cannot match
 * decoys inside strings or comments.
 */
export function stripJsCommentsAndStringContents(code) {
  let out = '';
  let i = 0;
  const len = code.length;
  const templateBraceStack = [];

  const scanTemplateText = () => {
    while (i < len) {
      const cur = code[i];
      if (cur === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (cur === '`') {
        out += '`';
        i += 1;
        return;
      }
      if (cur === '$' && code[i + 1] === '{') {
        out += '${';
        i += 2;
        templateBraceStack.push(0);
        return;
      }
      i += 1;
    }
  };

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote + quote;
      i += 1;
      while (i < len) {
        const cur = code[i];
        if (cur === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }

    if (ch === '`') {
      out += '`';
      i += 1;
      scanTemplateText();
      continue;
    }

    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1] += 1;
      } else if (ch === '}') {
        const depth = templateBraceStack[templateBraceStack.length - 1];
        if (depth === 0) {
          templateBraceStack.pop();
          out += '}';
          i += 1;
          scanTemplateText();
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}
