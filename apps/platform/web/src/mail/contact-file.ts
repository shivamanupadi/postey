/** Reads people out of the files other mail apps export: CSV and vCard. */

const EMAIL = /[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\.]{2,}/;

/** Rows of a CSV file, with quoted cells, commas and line breaks in them. */
export function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const first = text.slice(0, text.search(/[\r\n]|$/));
  const comma = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const end = (): void => {
    row.push(cell);
    cell = '';
    if (row.some((c) => c.trim())) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === comma) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') end();
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) end();
  return rows;
}

const vcardText = (v: string): string =>
  v
    .replace(/\\n/gi, ' ')
    .replace(/\\([,;\\])/g, '$1')
    .trim();

export function readContactFile(filename: string, text: string): { email: string; name: string }[] {
  const out = new Map<string, string>();
  const add = (raw: string | undefined, name: string): void => {
    const email = EMAIL.exec(raw ?? '')?.[0].toLowerCase();
    if (email && email.length <= 320 && !out.has(email)) {
      out.set(email, name.replace(/\s+/g, ' ').trim().slice(0, 200));
    }
  };
  const body = text.replace(/^\ufeff/, '');
  if (/\.vcf$/i.test(filename) || /^BEGIN:VCARD/im.test(body)) {
    const lines = body.replace(/\r?\n[ \t]/g, ''); // long lines are folded
    for (const card of lines.split(/^BEGIN:VCARD/im).slice(1)) {
      const name = /^(?:[\w-]+\.)?FN[^:\r\n]*:(.*)$/im.exec(card)?.[1] ?? '';
      for (const m of card.matchAll(/^(?:[\w-]+\.)?EMAIL[^:\r\n]*:(.*)$/gim)) {
        add(m[1], vcardText(name));
      }
    }
  } else {
    const [head = [], ...rows] = readCsv(body);
    const titles = head.map((h) => h.trim().toLowerCase());
    const at = (re: RegExp): number => titles.findIndex((h) => re.test(h));
    const emails = titles.flatMap((h, i) =>
      /e-?mail/.test(h) && !/type|label|display/.test(h) ? [i] : []
    );
    if (emails.length === 0) {
      // No titles: any address in a row, with the first other cell as the name.
      for (const r of [head, ...rows]) {
        const i = r.findIndex((c) => EMAIL.test(c));
        if (i >= 0) add(r[i], r.find((c, j) => j !== i && c.trim() && !EMAIL.test(c)) ?? '');
      }
    } else {
      const full = at(/^(full |display )?name$/);
      const given = at(/^(first|given) name$|^first$/);
      const family = at(/^(last|family) name$|^last$|^surname$/);
      for (const r of rows) {
        const name =
          (full >= 0 && r[full]?.trim()) ||
          [r[given] ?? '', r[family] ?? ''].map((s) => s.trim()).join(' ');
        for (const i of emails) for (const one of (r[i] ?? '').split(' ::: ')) add(one, name);
      }
    }
  }
  return [...out].map(([email, name]) => ({ email, name: name === email ? '' : name }));
}
