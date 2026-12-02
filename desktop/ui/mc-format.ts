type McColorDef = {
  code: string;
  name: string;
  fg: string;
  shadow: string;
  i18nKey: string;
};

type McStyleDef = {
  code: string;
  name: string;
  label: string;
  i18nKey: string;
};

type McSpan = {
  text: string;
  fg: string;
  shadow: string;
  bold: boolean;
  italic: boolean;
  underlined: boolean;
  strikethrough: boolean;
  obfuscated: boolean;
  isPlaceholder?: boolean;
};

type McRenderOptions = {
  translations?: Record<string,string>;
  defaultColor?: string;
  defaultShadow?: string;
  highlightPlaceholders?: boolean;
  allowJson?: boolean;
  animateObfuscated?: boolean;
};

type SyntaxLang = 'json' | 'lang' | 'glsl' | 'properties' | 'plain';

(() => {
  const MC_COLORS: McColorDef[] = [
    { code: '0', name: 'black', fg: '#000000', shadow: '#000000', i18nKey: 'mcFmt.color.black' },
    { code: '1', name: 'dark_blue', fg: '#0000AA', shadow: '#00002A', i18nKey: 'mcFmt.color.darkBlue' },
    { code: '2', name: 'dark_green', fg: '#00AA00', shadow: '#002A00', i18nKey: 'mcFmt.color.darkGreen' },
    { code: '3', name: 'dark_aqua', fg: '#00AAAA', shadow: '#002A2A', i18nKey: 'mcFmt.color.darkAqua' },
    { code: '4', name: 'dark_red', fg: '#AA0000', shadow: '#2A0000', i18nKey: 'mcFmt.color.darkRed' },
    { code: '5', name: 'dark_purple', fg: '#AA00AA', shadow: '#2A002A', i18nKey: 'mcFmt.color.darkPurple' },
    { code: '6', name: 'gold', fg: '#FFAA00', shadow: '#3F2A00', i18nKey: 'mcFmt.color.gold' },
    { code: '7', name: 'gray', fg: '#AAAAAA', shadow: '#2A2A2A', i18nKey: 'mcFmt.color.gray' },
    { code: '8', name: 'dark_gray', fg: '#555555', shadow: '#151515', i18nKey: 'mcFmt.color.darkGray' },
    { code: '9', name: 'blue', fg: '#5555FF', shadow: '#15153F', i18nKey: 'mcFmt.color.blue' },
    { code: 'a', name: 'green', fg: '#55FF55', shadow: '#153F15', i18nKey: 'mcFmt.color.green' },
    { code: 'b', name: 'aqua', fg: '#55FFFF', shadow: '#153F3F', i18nKey: 'mcFmt.color.aqua' },
    { code: 'c', name: 'red', fg: '#FF5555', shadow: '#3F1515', i18nKey: 'mcFmt.color.red' },
    { code: 'd', name: 'light_purple', fg: '#FF55FF', shadow: '#3F153F', i18nKey: 'mcFmt.color.lightPurple' },
    { code: 'e', name: 'yellow', fg: '#FFFF55', shadow: '#3F3F15', i18nKey: 'mcFmt.color.yellow' },
    { code: 'f', name: 'white', fg: '#FFFFFF', shadow: '#3F3F3F', i18nKey: 'mcFmt.color.white' },
  ];

  const MC_STYLES: McStyleDef[] = [
    { code: 'l', name: 'bold', label: 'B', i18nKey: 'mcFmt.style.bold' },
    { code: 'o', name: 'italic', label: 'I', i18nKey: 'mcFmt.style.italic' },
    { code: 'n', name: 'underlined', label: 'U', i18nKey: 'mcFmt.style.underline' },
    { code: 'm', name: 'strikethrough', label: 'S', i18nKey: 'mcFmt.style.strikethrough' },
    { code: 'k', name: 'obfuscated', label: 'K', i18nKey: 'mcFmt.style.obfuscated' },
    { code: 'r', name: 'reset', label: 'R', i18nKey: 'mcFmt.style.reset' },
  ];

  const COLOR_BY_CODE = new Map<string, McColorDef>(MC_COLORS.map(item => [item.code, item]));
  const COLOR_BY_NAME = new Map<string, McColorDef>(MC_COLORS.map(item => [item.name, item]));
  const OBFUSCATED_GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789!@#$%&*?+=';

  function computeShadowHex(fgHex: string): string {
    const clean = fgHex.replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#2A2A2A';
    const r = Math.floor(parseInt(clean.slice(0, 2), 16) / 4);
    const g = Math.floor(parseInt(clean.slice(2, 4), 16) / 4);
    const b = Math.floor(parseInt(clean.slice(4, 6), 16) / 4);
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  }

  function parseShadowColorProp(raw: unknown): string | null {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      const unsigned = raw >>> 0;
      const alpha = (unsigned >>> 24) & 0xff;
      if (alpha === 0) return 'transparent';
      const r = (unsigned >>> 16) & 0xff;
      const g = (unsigned >>> 8) & 0xff;
      const b = unsigned & 0xff;
      return `rgba(${r},${g},${b},${(alpha / 255).toFixed(2)})`;
    }
    if (Array.isArray(raw) && raw.length === 4 && raw.every(item => typeof item === 'number')) {
      const [r, g, b, a] = raw as number[];
      if (a <= 0) return 'transparent';
      const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
      return `rgba(${clamp(r)},${clamp(g)},${clamp(b)},${Math.max(0, Math.min(1, a)).toFixed(2)})`;
    }
    return null;
  }

  type ActiveStyle = {
    fg: string;
    shadow: string;
    customShadow: string | null;
    bold: boolean;
    italic: boolean;
    underlined: boolean;
    strikethrough: boolean;
    obfuscated: boolean;
  };

  function parseLegacySegment(
    text: string,
    inherited: ActiveStyle,
    defaultFg: string,
    defaultShadow: string,
    out: McSpan[]
  ): void {
    let state: ActiveStyle = { ...inherited };
    let buffer = '';
    const flush = () => {
      if (!buffer) return;
      out.push({
        text: buffer,
        fg: state.fg,
        shadow: state.customShadow ?? state.shadow,
        bold: state.bold,
        italic: state.italic,
        underlined: state.underlined,
        strikethrough: state.strikethrough,
        obfuscated: state.obfuscated,
      });
      buffer = '';
    };
    for (let index = 0; index < text.length; index++) {
      const ch = text[index];
      if (ch === '\u00a7' && index + 1 < text.length) {
        const code = text[index + 1].toLowerCase();
        const hex=code==='x'?/^\u00a7x((?:\u00a7[0-9a-f]){6})/i.exec(text.slice(index)):null;
        const fg=hex?`#${hex[1].replaceAll('\u00a7','').toUpperCase()}`:null;
        const color = fg?{fg,shadow:computeShadowHex(fg)}:COLOR_BY_CODE.get(code);
        if (color) {
          flush();
          state = {
            fg: color.fg,
            shadow: color.shadow,
            customShadow: inherited.customShadow,
            bold: false,
            italic: false,
            underlined: false,
            strikethrough: false,
            obfuscated: false,
          };
          index+=hex?hex[0].length-1:1;
          continue;
        }
        if (code === 'k' || code === 'l' || code === 'm' || code === 'n' || code === 'o' || code === 'r') {
          flush();
          if (code === 'k') state.obfuscated = true;
          else if (code === 'l') state.bold = true;
          else if (code === 'm') state.strikethrough = true;
          else if (code === 'n') state.underlined = true;
          else if (code === 'o') state.italic = true;
          else if (code === 'r') {
            state = {
              fg: defaultFg,
              shadow: defaultShadow,
              customShadow: null,
              bold: false,
              italic: false,
              underlined: false,
              strikethrough: false,
              obfuscated: false,
            };
          }
          index++;
          continue;
        }
      }
      buffer += ch;
    }
    flush();
  }

  function resolveComponentColor(colorValue: unknown): { fg: string; shadow: string } | null {
    if (typeof colorValue !== 'string') return null;
    const normalized = colorValue.trim().toLowerCase();
    const named = COLOR_BY_NAME.get(normalized);
    if (named) return { fg: named.fg, shadow: named.shadow };
    if (/^#[0-9a-f]{6}$/i.test(normalized)) {
      const upper = normalized.toUpperCase();
      return { fg: upper, shadow: computeShadowHex(upper) };
    }
    return null;
  }

  function walkComponent(
    node: unknown,
    inherited: ActiveStyle,
    defaultFg: string,
    defaultShadow: string,
    out: McSpan[],
    translations?: Record<string,string>
  ): void {
    if (node == null) return;
    if (typeof node === 'string') {
      parseLegacySegment(node, inherited, defaultFg, defaultShadow, out);
      return;
    }
    if (typeof node === 'number' || typeof node === 'boolean') {
      parseLegacySegment(String(node), inherited, defaultFg, defaultShadow, out);
      return;
    }
    if (Array.isArray(node)) {
      if (!node.length) return;
      let baseStyle = { ...inherited };
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (i === 0 && item && typeof item === 'object' && !Array.isArray(item)) {
          baseStyle = deriveComponentStyle(item as Record<string, unknown>, inherited);
        }
        walkComponent(item, baseStyle, defaultFg, defaultShadow, out, translations);
      }
      return;
    }
    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      const style = deriveComponentStyle(obj, inherited);
      if (typeof obj.text === 'string' || typeof obj.text === 'number' || typeof obj.text === 'boolean') {
        parseLegacySegment(String(obj.text), style, defaultFg, defaultShadow, out);
      } else if (typeof obj.translate === 'string') {
        const fallback = translations && Object.hasOwn(translations,obj.translate) ? translations[obj.translate] :
          typeof obj.fallback === 'string' ? obj.fallback : obj.translate;
        const args: unknown[] = Array.isArray(obj.with) ? obj.with : [];
        const format = /%(?:(\d+)\$)?([A-Za-z%])|%/g;
        const matches = Array.from(fallback.matchAll(format));
        let nextArgument = 0;
        const parts = matches.map(match => ({
          match,
          argument: match[2] === 's' ? (match[1] ? Number(match[1])-1 : nextArgument++) : null,
        }));
        if(parts.some(({match,argument})=>argument===null?match[0]!=='%%':argument<0||argument>=args.length)){
          parseLegacySegment(fallback, style, defaultFg, defaultShadow, out);
        }else{
          let end = 0;
          for(const {match,argument} of parts){
            const index = match.index ?? end;
            parseLegacySegment(fallback.slice(end,index)+(argument===null?'%':''),style,defaultFg,defaultShadow,out);
            if(argument!==null)walkComponent(args[argument],style,defaultFg,defaultShadow,out,translations);
            end = index+match[0].length;
          }
          parseLegacySegment(fallback.slice(end),style,defaultFg,defaultShadow,out);
        }
      } else if (typeof obj.keybind === 'string') {
        parseLegacySegment(`[${obj.keybind}]`, style, defaultFg, defaultShadow, out);
      } else if (typeof obj.selector === 'string' || typeof obj.nbt === 'string') {
        parseLegacySegment(typeof obj.selector === 'string' ? obj.selector : obj.nbt as string, style, defaultFg, defaultShadow, out);
      } else if (obj.score && typeof obj.score === 'object') {
        const score = obj.score as Record<string,unknown>;
        if(typeof score.value==='string')parseLegacySegment(score.value,style,defaultFg,defaultShadow,out);
        else if(typeof score.name==='string'&&typeof score.objective==='string')
          parseLegacySegment(`${score.name}:${score.objective}`,style,defaultFg,defaultShadow,out);
      }
      if (Array.isArray(obj.extra)) {
        for (const child of obj.extra) {
          walkComponent(child, style, defaultFg, defaultShadow, out, translations);
        }
      }
    }
  }

  function deriveComponentStyle(obj: Record<string, unknown>, inherited: ActiveStyle): ActiveStyle {
    const next: ActiveStyle = { ...inherited };
    const resolvedColor = resolveComponentColor(obj.color);
    if (resolvedColor) {
      next.fg = resolvedColor.fg;
      next.shadow = resolvedColor.shadow;
    }
    if (Object.prototype.hasOwnProperty.call(obj, 'shadow_color')) {
      next.customShadow = parseShadowColorProp(obj.shadow_color);
    }
    if (typeof obj.bold === 'boolean') next.bold = obj.bold;
    if (typeof obj.italic === 'boolean') next.italic = obj.italic;
    if (typeof obj.underlined === 'boolean') next.underlined = obj.underlined;
    if (typeof obj.strikethrough === 'boolean') next.strikethrough = obj.strikethrough;
    if (typeof obj.obfuscated === 'boolean') next.obfuscated = obj.obfuscated;
    return next;
  }

  function splitPlaceholders(spans: McSpan[]): McSpan[] {
    const result: McSpan[] = [];
    const pattern = /(%(\d+\$)?[-+# 0,(]*\d*(\.\d+)?[sdfFeEgGxXosc%])/g;
    for (const span of spans) {
      let lastIndex = 0;
      let match: RegExpExecArray | null;
      pattern.lastIndex = 0;
      while ((match = pattern.exec(span.text)) !== null) {
        if (match.index > lastIndex) {
          result.push({ ...span, text: span.text.slice(lastIndex, match.index) });
        }
        result.push({ ...span, text: match[0], isPlaceholder: true });
        lastIndex = match.index + match[0].length;
      }
      if (lastIndex < span.text.length) {
        result.push({ ...span, text: span.text.slice(lastIndex) });
      }
    }
    return result;
  }

  function parseJsonComponent(raw: string): unknown {
    const trimmed = raw.trim();
    if (['{','[','"'].includes(trimmed[0])) {
      try {
        const value: unknown = JSON.parse(trimmed);
        if (isJsonTextComponentValue(value)) return value;
      } catch {}
    }
    return undefined;
  }

  function parseFormatted(input: unknown, options: McRenderOptions = {}): McSpan[] {
    const defaultFg = options.defaultColor || '#AAAAAA';
    const defaultShadow = options.defaultShadow || computeShadowHex(defaultFg);
    const base: ActiveStyle = {
      fg: defaultFg,
      shadow: defaultShadow,
      customShadow: null,
      bold: false,
      italic: false,
      underlined: false,
      strikethrough: false,
      obfuscated: false,
    };
    const normalized = typeof input === 'string' && options.allowJson ? parseJsonComponent(input) ?? input : input;
    const spans: McSpan[] = [];
    walkComponent(normalized, base, defaultFg, defaultShadow, spans, options.translations);
    return options.highlightPlaceholders ? splitPlaceholders(spans) : spans;
  }

  function stripFormatting(input: unknown, allowJson=true): string {
    return parseFormatted(input, { allowJson }).map(item => item.text).join('');
  }

  function isJsonTextComponentValue(val: unknown): boolean {
    if(typeof val==='string'||typeof val==='number'||typeof val==='boolean')return true;
    if (!val || typeof val !== 'object') return false;
    if (Array.isArray(val)) return val.length > 0 && val.every(isJsonTextComponentValue);
    const obj = val as Record<string, unknown>;
    return ['string','number','boolean'].includes(typeof obj.text)||
      ['translate','keybind','selector','nbt'].some(key=>typeof obj[key]==='string')||
      !!obj.score&&typeof obj.score==='object';
  }

  function hasFormatting(text: string, checkPlaceholders = false): boolean {
    if (!text) return false;
    if (/\u00a7(?:[0-9a-fk-or]|x(?:\u00a7[0-9a-f]){6})/i.test(text)) return true;
    if (checkPlaceholders && /%(\d+\$)?[sdf%]/i.test(text)) return true;
    return parseJsonComponent(text)!==undefined;
  }

  const obfuscatedElements = new Set<HTMLElement>();
  let obfuscatedTimer = 0;

  function stepObfuscated(): void {
    const animate=document.documentElement.dataset.motion!=='off';
    for (const el of Array.from(obfuscatedElements)) {
      if (!el.isConnected) {
        obfuscatedElements.delete(el);
        continue;
      }
      const source = el.dataset.mcObfuscated || '';
      if(!animate){
        if(el.textContent!==source)el.textContent=source;
        continue;
      }
      let scrambled = '';
      for (const ch of source) {
        if (/\s/u.test(ch)) scrambled += ch;
        else scrambled += OBFUSCATED_GLYPHS[Math.floor(Math.random() * OBFUSCATED_GLYPHS.length)];
      }
      el.textContent = scrambled;
    }
    if (!obfuscatedElements.size && obfuscatedTimer) {
      window.clearInterval(obfuscatedTimer);
      obfuscatedTimer = 0;
    }
  }

  function trackObfuscated(el: HTMLElement): void {
    obfuscatedElements.add(el);
    if (!obfuscatedTimer) {
      obfuscatedTimer = window.setInterval(stepObfuscated, 95);
    }
  }

  function renderFormatted(container: HTMLElement, input: unknown, options: McRenderOptions = {}): void {
    container.replaceChildren();
    const spans = parseFormatted(input, options);
    if (!spans.length) return;
    const frag = document.createDocumentFragment();
    for (const span of spans) {
      const lines = span.text.split('\n');
      lines.forEach((lineText, idx) => {
        if (idx > 0) frag.append(document.createElement('br'));
        if (!lineText) return;
        const el = document.createElement('span');
        el.className = 'mc-span';
        el.style.color = span.fg;
        if (span.shadow && span.shadow !== 'transparent') {
          el.style.textShadow = `1.5px 1.5px 0 ${span.shadow}`;
        }
        if (span.bold) el.classList.add('mc-bold');
        if (span.italic) el.classList.add('mc-italic');
        if (span.underlined && span.strikethrough) el.classList.add('mc-under-strike');
        else if (span.underlined) el.classList.add('mc-underline');
        else if (span.strikethrough) el.classList.add('mc-strike');
        if (span.isPlaceholder) el.classList.add('mc-placeholder-chip');
        el.textContent = lineText;
        if (span.obfuscated && options.animateObfuscated !== false) {
          el.dataset.mcObfuscated = lineText;
          el.classList.add('mc-obfuscated');
          trackObfuscated(el);
        }
        frag.append(el);
      });
    }
    container.append(frag);
  }

  function insertIntoField(target: HTMLTextAreaElement | HTMLInputElement, snippet: string): void {
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    const before = target.value.slice(0, start);
    const after = target.value.slice(end);
    target.value = before + snippet + after;
    const cursor = start + snippet.length;
    target.focus();
    target.setSelectionRange(cursor, cursor);
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function encodeHexColor(color:string):string{
    if(!/^#[0-9a-f]{6}$/i.test(color))return '';
    return '\u00a7x'+Array.from(color.slice(1).toUpperCase(),digit=>`\u00a7${digit}`).join('');
  }

  function formatGradient(text:string,start:string,end:string):string{
    if(!encodeHexColor(start)||!encodeHexColor(end))return text;
    const plain=parseFormatted(text).map(span=>span.text).join('');
    const chars=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(plain),item=>item.segment);
    const newline=(char:string)=>/[\r\n]/.test(char);
    const intervals=Math.max(1,chars.filter(char=>!newline(char)).length-1);
    const channels=(color:string)=>[1,3,5].map(index=>parseInt(color.slice(index,index+2),16));
    const first=channels(start),last=channels(end);
    let index=0;
    return chars.map(char=>{
      if(newline(char))return char;
      const ratio=index++/intervals;
      const color='#'+first.map((value,channel)=>Math.round(value+(last[channel]-value)*ratio).toString(16).padStart(2,'0')).join('');
      return encodeHexColor(color)+char;
    }).join('');
  }

  function createFormatToolbar(
    targetGetter: () => HTMLTextAreaElement | HTMLInputElement | null,
    options: { allowHex?: boolean; onHexInsert?: (hex: string) => void } = {}
  ): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'mc-fmt-toolbar';
    const colorsWrap = document.createElement('div');
    colorsWrap.className = 'mc-fmt-swatches';
    for (const color of MC_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mc-fmt-swatch';
      btn.style.setProperty('--mc-swatch', color.fg);
      const label = `${window.i18n.t(color.i18nKey)} (\u00a7${color.code})`;
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.onmousedown = e => e.preventDefault();
      btn.onclick = () => {
        const fieldEl = targetGetter();
        if (fieldEl) insertIntoField(fieldEl, `\u00a7${color.code}`);
      };
      colorsWrap.append(btn);
    }
    const stylesWrap = document.createElement('div');
    stylesWrap.className = 'mc-fmt-styles';
    for (const style of MC_STYLES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `mc-fmt-style-btn mc-style-${style.code}`;
      btn.textContent = `\u00a7${style.code}`;
      const label = `${window.i18n.t(style.i18nKey)} (\u00a7${style.code})`;
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.onmousedown = e => e.preventDefault();
      btn.onclick = () => {
        const fieldEl = targetGetter();
        if (fieldEl) insertIntoField(fieldEl, `\u00a7${style.code}`);
      };
      stylesWrap.append(btn);
    }
    bar.append(colorsWrap, stylesWrap);
    if (options.allowHex) {
      const hexWrap = document.createElement('label');
      hexWrap.className = 'mc-fmt-hex-pick';
      hexWrap.title = window.i18n.t('mcFmt.hexColorHint');
      const hexTag = document.createElement('span');
      hexTag.textContent = '#RGB';
      const picker = document.createElement('input');
      picker.type = 'color';
      picker.value = '#55FF55';
      picker.onchange = () => {
        if (options.onHexInsert) {
          options.onHexInsert(picker.value.toUpperCase());
        } else {
          const fieldEl = targetGetter();
          if (fieldEl) insertIntoField(fieldEl, picker.value.toUpperCase());
        }
      };
      hexWrap.append(hexTag, picker);
      bar.append(hexWrap);
    }
    return bar;
  }

  function escapeHtml(raw: string): string {
    return raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function highlightInlineFormatting(escapedStr: string): string {
    return escapedStr
      .replace(/\u00a7[0-9a-fk-or]/gi, match => `<span class="tok-mcfmt">${match}</span>`)
      .replace(/%(\d+\$)?[sdf%]/gi, match => `<span class="tok-placeholder">${match}</span>`);
  }

  function detectSyntaxLang(key: string): SyntaxLang {
    const lower = key.toLowerCase();
    if (/\.(json|mcmeta|jem|jpm)$/.test(lower)) return 'json';
    if (lower.endsWith('.lang')) return 'lang';
    if (/\.(fsh|vsh|glsl)$/.test(lower)) return 'glsl';
    if (/\.(properties|cfg|toml|ini)$/.test(lower)) return 'properties';
    return 'plain';
  }

  function highlightJson(code: string): string {
    const tokenRegex = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\],:]/g;
    let out = '';
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(code)) !== null) {
      if (match.index > last) out += escapeHtml(code.slice(last, match.index));
      const [full, strLit, colonSuffix, boolNull] = match;
      if (strLit !== undefined) {
        if (colonSuffix !== undefined) {
          out += `<span class="tok-key">${escapeHtml(strLit)}</span>${escapeHtml(colonSuffix)}`;
        } else {
          out += `<span class="tok-str">${highlightInlineFormatting(escapeHtml(strLit))}</span>`;
        }
      } else if (boolNull !== undefined) {
        out += `<span class="tok-kw">${full}</span>`;
      } else if (/^[{}\[\],:]$/.test(full)) {
        out += `<span class="tok-punc">${full}</span>`;
      } else {
        out += `<span class="tok-num">${full}</span>`;
      }
      last = match.index + full.length;
    }
    if (last < code.length) out += escapeHtml(code.slice(last));
    return out;
  }

  function highlightLangOrProps(code: string): string {
    return code
      .split('\n')
      .map(line => {
        if (/^\s*[#!]/.test(line)) return `<span class="tok-comment">${escapeHtml(line)}</span>`;
        const eq = line.indexOf('=');
        if (eq < 0) return highlightInlineFormatting(escapeHtml(line));
        const keyPart = escapeHtml(line.slice(0, eq));
        const valPart = highlightInlineFormatting(escapeHtml(line.slice(eq + 1)));
        return `<span class="tok-key">${keyPart}</span><span class="tok-punc">=</span><span class="tok-str">${valPart}</span>`;
      })
      .join('\n');
  }

  function highlightGlsl(code: string): string {
    const glslRegex = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|^\s*#\w+.*$|\b(void|main|uniform|in|out|inout|attribute|varying|const|layout|location|if|else|for|while|return|discard|struct|precision|highp|mediump|lowp)\b|\b(float|int|uint|bool|vec2|vec3|vec4|ivec2|ivec3|ivec4|mat2|mat3|mat4|sampler2D|samplerCube)\b|-?\b\d+(?:\.\d+)?(?:f)?\b/gm;
    let out = '';
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = glslRegex.exec(code)) !== null) {
      if (match.index > last) out += escapeHtml(code.slice(last, match.index));
      const full = match[0];
      if (full.startsWith('//') || full.startsWith('/*')) out += `<span class="tok-comment">${escapeHtml(full)}</span>`;
      else if (full.trimStart().startsWith('#')) out += `<span class="tok-meta">${escapeHtml(full)}</span>`;
      else if (match[1]) out += `<span class="tok-kw">${escapeHtml(full)}</span>`;
      else if (match[2]) out += `<span class="tok-type">${escapeHtml(full)}</span>`;
      else out += `<span class="tok-num">${escapeHtml(full)}</span>`;
      last = match.index + full.length;
    }
    if (last < code.length) out += escapeHtml(code.slice(last));
    return out;
  }

  function highlightCode(code: string, lang: SyntaxLang): string {
    let html: string;
    if (lang === 'json') html = highlightJson(code);
    else if (lang === 'lang' || lang === 'properties') html = highlightLangOrProps(code);
    else if (lang === 'glsl') html = highlightGlsl(code);
    else html = highlightInlineFormatting(escapeHtml(code));
    return code.endsWith('\n') ? html + ' ' : html;
  }

  function locateJsonError(code: string, errorMessage: string): { line: number; column: number } {
    const lineCol = errorMessage.match(/line\s+(\d+)\s+column\s+(\d+)/i);
    if (lineCol) return { line: Math.max(1, Number(lineCol[1])), column: Math.max(1, Number(lineCol[2])) };
    const posMatch = errorMessage.match(/position\s+(\d+)/i);
    if (posMatch) {
      const pos = Math.max(0, Math.min(code.length, Number(posMatch[1])));
      const prefix = code.slice(0, pos);
      const lines = prefix.split('\n');
      return { line: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
    }
    return { line: 1, column: 1 };
  }

  window.mcFormat = {
    colors: MC_COLORS,
    styles: MC_STYLES,
    parseFormatted,
    parseJsonComponent,
    stripFormatting,
    hasFormatting,
    renderFormatted,
    createFormatToolbar,
    insertIntoField,
    encodeHexColor,
    formatGradient,
    detectSyntaxLang,
    highlightCode,
    locateJsonError,
  };
})();

interface Window {
  mcFormat: {
    insertIntoField:(target:HTMLTextAreaElement|HTMLInputElement,snippet:string)=>void;
    encodeHexColor:(color:string)=>string;
    formatGradient:(text:string,start:string,end:string)=>string;
    colors: McColorDef[];
    styles: McStyleDef[];
    parseFormatted: (input: unknown, options?: McRenderOptions) => McSpan[];
    parseJsonComponent: (input: string) => unknown;
    stripFormatting: (input: unknown, allowJson?:boolean) => string;
    hasFormatting: (text: string, checkPlaceholders?: boolean) => boolean;
    renderFormatted: (container: HTMLElement, input: unknown, options?: McRenderOptions) => void;
    createFormatToolbar: (
      targetGetter: () => HTMLTextAreaElement | HTMLInputElement | null,
      options?: { allowHex?: boolean; onHexInsert?: (hex: string) => void }
    ) => HTMLElement;
    detectSyntaxLang: (key: string) => SyntaxLang;
    highlightCode: (code: string, lang: SyntaxLang) => string;
    locateJsonError: (code: string, errorMessage: string) => { line: number; column: number };
  };
}
