type Locale = string;
type MessageVars=Record<string,string|number|boolean>;
type MessageRef={key:string;vars?:MessageVars};
type I18nSnapshot={activeCode:string;hasPreference:boolean;messages:Record<string,Record<string,string>>;fallbackMessages:Record<string,string>};
declare const workbenchMessageFormat:{resolveMessage:(messages:Record<string,string>|undefined,fallback:Record<string,string>,key:string,vars?:MessageVars)=>string};

let DICT: Record<string, Record<string, string>> = {};
let fallbackMessages:Record<string,string>={};
const ICONS: Record<string, string> = {};

function shortPath(key: string): string {
  return key.startsWith('assets/') ? key.slice(7) : key;
}

let currentLocale: Locale = (() => {
  const saved = localStorage.getItem('locale');
  if (saved) return saved;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
})();

function t(key: string,vars?:MessageVars): string {
  return workbenchMessageFormat.resolveMessage(DICT[currentLocale],fallbackMessages,key,vars);
}

function loadLocales(snapshot:I18nSnapshot) {
  DICT = Object.fromEntries(Object.entries(snapshot.messages).map(([code,entries])=>[code,{...entries}]));
  fallbackMessages={...snapshot.fallbackMessages};
  currentLocale=Object.hasOwn(DICT,snapshot.activeCode)?snapshot.activeCode:'zh-CN';
  if(snapshot.hasPreference)localStorage.setItem('locale',currentLocale);
  document.documentElement.lang=currentLocale;document.title=t('appTitle');applyI18n();
  window.dispatchEvent(new CustomEvent('localechange',{detail:currentLocale}));
}

function loadIcons(icons: Record<string, string>) {
  for (const [name, svg] of Object.entries(icons || {})) {
    if (typeof svg === 'string' && svg.trim().startsWith('<svg')) {
      ICONS[name] = svg.trim();
    }
  }
  applyI18n();
}

async function setLocale(next:Locale,migration=false) {
  const result=await window.studio['locale:set-active'](next,migration);
  if(!result.ok)throw new Error(result.error);
  loadLocales(result.value as I18nSnapshot);
}

function applyI18n(root: ParentNode = document) {
  const select=(selector:string)=>[...(root instanceof HTMLElement&&root.matches(selector)?[root]:[]),...Array.from(root.querySelectorAll<HTMLElement>(selector))];
  for (const el of select('[data-i18n]')) {
    const key = el.dataset.i18n!;
    const val = t(key);
    if (val === key && !DICT[currentLocale]?.[key] && !DICT['zh-CN']?.[key]) continue;
    if (el.dataset.icon && ICONS[el.dataset.icon]) {
      el.innerHTML = ICONS[el.dataset.icon];
      if(!el.classList.contains('icon-btn')){const label=document.createElement('span');label.textContent=val;el.append(label);}
    } else {
      el.textContent = val;
    }
  }
  for (const el of select('[data-icon]')) {
    const svg = ICONS[el.dataset.icon!];
    if (!svg) continue;
    if (el.dataset.i18n) continue;
    if (el.querySelector(':scope > [data-i18n]')) {
      if (!el.querySelector(':scope > svg')) el.insertAdjacentHTML('afterbegin',svg);
      continue;
    }
    const label = el.textContent?.trim() || '';
    if (el.classList.contains('icon-btn') || !label) {
      el.innerHTML = svg;
    } else if (!el.querySelector('svg')) {
      el.innerHTML = svg;
      const text=document.createElement('span');text.textContent=label;el.append(text);
    }
  }
  for (const el of select('[data-i18n-placeholder]')) {
    const key = el.dataset.i18nPlaceholder!;
    const val = t(key);
    if (val !== key) (el as HTMLInputElement).placeholder = val;
  }
  for (const el of select('[data-i18n-title]')) {
    const key = el.dataset.i18nTitle!;
    const val = t(key);
    if (val !== key) {
      el.title = val;
      el.setAttribute('aria-label', val);
    }
  }
  for(const attribute of ['aria-label','alt'])for(const el of select(`[data-i18n-${attribute}]`)){
    const key=el.getAttribute(`data-i18n-${attribute}`)!;const value=t(key);if(value!==key)el.setAttribute(attribute,value);
  }
}

interface Window {
  i18n: {
    t: (key: string,vars?:MessageVars) => string;
    tRef: (ref:MessageRef)=>string;
    locale: () => Locale;
    setLocale: (next: Locale,migration?:boolean) => Promise<void>;
    load: (snapshot:I18nSnapshot) => void;
    loadIcons: (icons: Record<string, string>) => void;
    apply: (root?: ParentNode) => void;
    shortPath: (key: string) => string;
    icon: (name: string) => string;
  };
}

window.i18n = {
  t,
  tRef:({key,vars})=>t(key,vars),
  locale: () => currentLocale,
  setLocale,
  load: loadLocales,
  loadIcons,
  apply: applyI18n,
  shortPath,
  icon: (name: string) => ICONS[name] || '',
};
